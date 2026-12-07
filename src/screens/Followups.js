import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  useOrders, useChannels, useFollowups, useUsersOnce,
} from '../hooks/useCollections';
import {
  decorateFollowup, ensureAjkoFollowups, unopenedAjkoCount, addManualItem,
  FU_OPEN_STAGES, FU_BOX_STAGES, FU_STAGES, FU_CHANNELS, fuStage, jewelCamId,
  FU_CONFIG_ID, planRange, autoOpenMissing,
  openSeriesNumber, numOf, DEFAULT_ASSIGNEE_NAME, todayReason,
  criticalDueKind, isToday,
  FU_ALL_STAGES, bulkChangeStage, RANGE_FROM, logLastJewelCam, taskDueSoon,
} from '../utils/followups';
import { relDateTime, avatarColor, avatarInitial } from '../utils/historyFormat';
import { STAGE_COLORS } from '../utils/stageColors';
import { MetalBar, MetalFilter } from '../components/MetalControls';
import FollowupCard, { FuChip } from '../components/FollowupCard';
import TaskCard from '../components/TaskCard';
import { NoteBlockFull } from '../components/NoteBlock';
import BottomNav from '../components/BottomNav';
import CriticalReport from '../components/CriticalReport';
import CallScreen from '../components/CallScreen';
import { usePhoneBridge } from '../hooks/usePhoneBridge';
import { IcSearch, IcPlus, IcPhoneOutgoing } from '../components/Icons';

const VIEWS = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Pending' },
  { key: 'checked', label: 'Checked' },
];
const GRID_CAP = 3000; // max tiles rendered (keeps the grid snappy)
// Combined "In vendor's hands" filter — the three stages where the order is with
// the vendor (for calling). Selected via the special stageKey 'in_vendor'.
const IN_VENDOR_STAGES = ['team_processed', 'vendor_processed', 'vendor_ready'];
// Daily/critical item cards use the SAME stage set as the STCH PDF: the piece is
// still with the vendor (New → Vendor ready). Shop ready / Ready NPD / fulfilled
// and the tracker-only statuses never appear as a critical card.
const DAILY_ITEM_STAGES = ['new_order', 'team_processed', 'vendor_processed', 'vendor_ready'];
const DAY_PRIO = { overdue: 0, due_today: 1, due_soon: 2, urgent: 3 };

// Clone a followup down to ONE item so the normal FollowupCard renders it as a
// single-item card (same dashboard UI, just scoped): stage/due/last-update/
// check-status/tasks all become that item's. Order number + urgent stay shared.
// No data is written — this is a display-only shallow clone.
function scopeToItem(f, item) {
  const letter = item.letter;
  const hist = f.history || [];
  const forLetter = hist.filter((h) => h.itemLetter === letter);
  const lastEntry = forLetter.reduce((b, h) => (!b || (h.timestamp || 0) > (b.timestamp || 0) ? h : b), null);
  const checkedToday = hist.some((h) => isToday(h.timestamp)
    && (h.source === 'action' || (!h.source && h.action)) && h.itemLetter === letter);
  const openTasks = (f.openTasks || []).filter((t) => t.itemLetter === letter);
  const notesByLetter = (f.notesByLetter && f.notesByLetter[letter])
    ? { [letter]: f.notesByLetter[letter] } : {};
  return {
    ...f,
    items: [item],
    activeItems: [item],
    repStage: item.stage,
    dueMs: typeof item.dueDate === 'number' ? item.dueDate : null,
    lastEntry,
    checkedToday,
    status: 'open',
    closed: false,
    removed: false,
    openTasks,
    notesByLetter,
    attention: openTasks.some((t) => taskDueSoon(t.dueDate)),
    handledToday: checkedToday,
    atRisk: !checkedToday && openTasks.length === 0,
  };
}

export default function Followups() {
  const { profile, isAdmin, isTeam } = useAuth();
  const enabled = isAdmin || isTeam;
  const nav = useNavigate();
  const { data: rawOrders } = useOrders(profile);
  const { data: channels } = useChannels(profile);
  const { data: rawFollowupsAll } = useFollowups(enabled);
  const { data: users } = useUsersOnce();

  // Default owner (Harpreet), resolved to a real user id where possible.
  const defaultAssignee = useMemo(() => {
    const h = users.find((u) => (u.role === 'team' || u.role === 'admin') && /harpreet/i.test(u.name || ''));
    return h ? { id: h.id, name: h.name } : { id: '', name: DEFAULT_ASSIGNEE_NAME };
  }, [users]);

  // The reserved config doc is NOT a real order.
  const rawFollowups = useMemo(() => rawFollowupsAll.filter((f) => f.id !== FU_CONFIG_ID), [rawFollowupsAll]);
  // The reserved config doc itself (holds latestJewelCam + the entry log).
  const configDoc = useMemo(() => rawFollowupsAll.find((f) => f.id === FU_CONFIG_ID) || null, [rawFollowupsAll]);

  const supplierCodeOf = useMemo(() => {
    const map = {};
    channels.forEach((c) => { map[c.id] = c.code; });
    return (cid) => map[cid] || '';
  }, [channels]);

  // Tombstones = auto-deleted fulfilled orders, kept as a bare
  // { jewelCamNumber, tombstone:true } stub ONLY so the grid shows the number
  // (black "done & cleared" tile, never grey) and search can report it. They
  // must NEVER enter the active list / counts / sync, so decorate only live
  // cards and track tombstoned numbers separately.
  const tombstoneNums = useMemo(() => {
    const s = new Set();
    rawFollowups.forEach((f) => {
      if (f.tombstone) { const n = numOf(f.jewelCamNumber); if (Number.isFinite(n)) s.add(n); }
    });
    return s;
  }, [rawFollowups]);
  const followups = useMemo(() => rawFollowups.filter((f) => !f.tombstone).map(decorateFollowup), [rawFollowups]);
  // Removed orders (their AJKO order was deleted) drop out of every active view.
  const activeFollowups = useMemo(() => followups.filter((f) => !f.removed), [followups]);
  const followupMap = useMemo(() => {
    const m = {};
    rawFollowups.forEach((f) => { m[f.id] = f; });
    return m;
  }, [rawFollowups]);

  // Count of orders in each stage (by representative stage) — for the boxes.
  const stageCounts = useMemo(() => {
    const c = {};
    activeFollowups.forEach((f) => { c[f.repStage] = (c[f.repStage] || 0) + 1; });
    return c;
  }, [activeFollowups]);

  // Auto-open / sync AJKO orders (idempotent). Default owner = Harpreet.
  const syncingRef = useRef(false);
  const syncedIdsRef = useRef(new Set());
  useEffect(() => {
    if (!enabled || syncingRef.current || !rawOrders.length) return;
    syncingRef.current = true;
    ensureAjkoFollowups(rawOrders, followupMap, supplierCodeOf, syncedIdsRef.current, defaultAssignee, isAdmin)
      .catch((e) => console.error('Follow-up auto-open failed', e))
      .finally(() => { syncingRef.current = false; });
  }, [enabled, rawOrders, followupMap, supplierCodeOf, defaultAssignee, isAdmin]);

  // Filters persist across navigation (open an order → Back keeps the same
  // filters/sort/search/view; ScrollManager restores the scroll position).
  const savedRef = useRef(null);
  if (savedRef.current === null) {
    try { savedRef.current = JSON.parse(sessionStorage.getItem('ajko_tracker_filters') || '{}'); } catch (e) { savedRef.current = {}; }
  }
  const s0 = savedRef.current;
  const [mode, setMode] = useState(s0.mode || 'list'); // 'list' | 'map' | 'notes'
  const [view, setView] = useState(s0.view || 'all');
  const [stageKey, setStageKey] = useState(s0.stageKey || '');
  const [search, setSearch] = useState(s0.search || '');
  const [showNew, setShowNew] = useState(false);
  const [sort, setSort] = useState(s0.sort || 'latest');
  const [urgentOnly, setUrgentOnly] = useState(!!s0.urgentOnly);
  const [vendorFilter, setVendorFilter] = useState(s0.vendorFilter || '');
  const [metalFilter, setMetalFilter] = useState(s0.metalFilter || '');
  const [showRange, setShowRange] = useState(false);
  const [showBulk, setShowBulk] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [showStch, setShowStch] = useState(false); // vendor-safe STCH report
  const [reportsMenu, setReportsMenu] = useState(false); // "Reports" dropdown
  // Daily-check work-mode toggle (work the day's critical + urgent list). Doesn't
  // auto-lock filters. `daySegment` drills into one segment within that list.
  const [todayMode, setTodayMode] = useState(!!s0.todayMode);
  const [dailyScope, setDailyScope] = useState(s0.dailyScope === 'stch' ? 'stch' : 'daily'); // which list: non-STCH daily | STCH only
  const [daySegment, setDaySegment] = useState(s0.daySegment || 'all'); // all|overdue|due_today|due_soon|urgent
  const [dayVendor, setDayVendor] = useState(s0.dayVendor || ''); // vendor layer inside the daily list ('' = all)
  const [hasNote, setHasNote] = useState(!!s0.hasNote); // only orders with a diary note

  useEffect(() => {
    try {
      sessionStorage.setItem('ajko_tracker_filters', JSON.stringify({
        mode, view, stageKey, search, sort, urgentOnly, vendorFilter, metalFilter, todayMode, dailyScope, daySegment, dayVendor, hasNote,
      }));
    } catch (e) { /* storage unavailable — ignore */ }
  }, [mode, view, stageKey, search, sort, urgentOnly, vendorFilter, metalFilter, todayMode, dailyScope, daySegment, dayVendor, hasNote]);

  // Reset EVERY active tracker filter to its default in one tap (Clear filters).
  // Leaves the Daily work-mode toggle and List/Map/Notes/Tasks mode as they are.
  const filtersActive = view !== 'all' || !!stageKey || !!search.trim() || sort !== 'latest'
    || urgentOnly || !!vendorFilter || !!metalFilter || hasNote || daySegment !== 'all' || !!dayVendor;
  const clearFilters = () => {
    setView('all'); setStageKey(''); setSearch(''); setSort('latest');
    setUrgentOnly(false); setVendorFilter(''); setMetalFilter(''); setHasNote(false);
    setDaySegment('all'); setDayVendor('');
  };

  // Vendor filter list = ONLY official certified vendors (channel codes from
  // Members — the same source the Home channel search uses), limited to those
  // that actually appear in the tracker. Free-typed manual supplier text (e.g.
  // "Arjun") is NEVER a selectable vendor here — it still displays on the order,
  // just can't pollute this filter.
  const vendors = useMemo(() => {
    const official = new Set(channels.map((c) => c.code).filter(Boolean));
    const present = new Set(
      activeFollowups.flatMap((f) => f.activeItems.map((it) => it.supplierCode).filter(Boolean)),
    );
    return [...official].filter((code) => present.has(code)).sort((a, b) => a.localeCompare(b));
  }, [channels, activeFollowups]);

  // Vendor-call shortcut — REUSES the Do Calls phone-bridge (no new call system).
  // The vendor filter value is a supplier/channel code; resolve it to that
  // channel's DEFAULT vendor contact (same as Do Calls) so the user can call.
  const {
    call, duration, note: callNote, setNote: setCallNote, placing, minimized,
    placeCall, hangup, minimize, expand,
  } = usePhoneBridge();
  const callVendor = useMemo(() => {
    if (!vendorFilter) return null;
    const ch = channels.find((c) => (c.code || '') === vendorFilter);
    if (!ch) return null;
    let v = ch.defaultVendorId ? users.find((u) => u.id === ch.defaultVendorId) : null;
    if (!v) v = users.find((u) => u.role === 'vendor' && u.channelId === ch.id && u.isActive !== false);
    return v || null;
  }, [vendorFilter, channels, users]);
  const onCallVendor = () => {
    if (!callVendor || call || placing) return;
    if (!callVendor.phone) { setCallNote(`${callVendor.code || callVendor.name} has no phone number on file (set it in Do Calls).`); return; }
    setCallNote('');
    placeCall(callVendor);
  };

  // Daily-check list (DERIVED, never stored): OPEN orders in the critical window
  // (overdue ≤10 days / due today / due in next 3 days) OR urgent-flagged. Rebuilt
  // live from due dates + flags. `reasons` = id → display pill; `segsById` = id →
  // which segments it belongs to (for the drill-in chips). Computed ALWAYS so the
  // progress bar works even when the mode is off.
  // Daily/critical list is now ITEM-LEVEL (one card per qualifying AO item),
  // identical to the STCH PDF logic generalised to every vendor: an item shows if
  // its OWN due date is in the critical window (overdue ≤10d / due today / due in
  // 3d) or its order is urgent, and its stage is New → Vendor ready. On-hold / PK
  // / future-scheduled (atRest), removed and closed orders rest OFF the list.
  const dailyItems = useMemo(() => {
    const now = new Date();
    const rows = [];
    activeFollowups.forEach((f) => {
      if (f.atRest || f.removed || f.closed) return;
      (f.activeItems || []).forEach((it) => {
        if (!DAILY_ITEM_STAGES.includes(it.stage)) return;
        const dueMs = typeof it.dueDate === 'number' ? it.dueDate : null;
        const seg = criticalDueKind({ dueMs }, now) || (f.urgent ? 'urgent' : null);
        if (!seg) return;
        const handled = (f.history || []).some((h) => isToday(h.timestamp)
          && (h.source === 'action' || (!h.source && h.action)) && h.itemLetter === it.letter);
        rows.push({
          f, item: it, seg, dueMs, handled, key: `${f.id}_${it.letter}`,
        });
      });
    });
    return rows;
  }, [activeFollowups]);

  // Split the daily pool into the two modes that mirror the PDFs: DAILY = every
  // non-STCH item (= daily PDF), STCH = STCH items only (= STCH PDF).
  const dailyItemsDaily = useMemo(() => dailyItems.filter((r) => r.item.supplierCode !== 'STCH'), [dailyItems]);
  const dailyItemsStch = useMemo(() => dailyItems.filter((r) => r.item.supplierCode === 'STCH'), [dailyItems]);
  // The items the active mode works on.
  const scopeItems = dailyScope === 'stch' ? dailyItemsStch : dailyItemsDaily;

  // Two bars: X of Y items checked today, each counting only its own mode.
  const mkStats = (rows) => ({ total: rows.length, done: rows.filter((r) => r.handled).length });
  const dailyStats = useMemo(() => mkStats(dailyItemsDaily), [dailyItemsDaily]);
  const stchStats = useMemo(() => mkStats(dailyItemsStch), [dailyItemsStch]);

  // Per-segment ITEM counts for the drill-in chips — for the ACTIVE mode.
  const segmentCounts = useMemo(() => {
    const c = {
      all: scopeItems.length, overdue: 0, due_today: 0, due_soon: 0, urgent: 0,
    };
    scopeItems.forEach((r) => { if (c[r.seg] != null) c[r.seg] += 1; });
    return c;
  }, [scopeItems]);

  // Vendor layer — DAILY mode only (STCH mode has one vendor, so no chips).
  // Official vendor codes (never STCH) that have an item in the daily pool.
  const dayVendors = useMemo(() => {
    const official = new Set(channels.map((c) => c.code).filter(Boolean));
    const counts = {};
    dailyItemsDaily.forEach((r) => {
      const code = r.item.supplierCode;
      if (code && official.has(code)) counts[code] = (counts[code] || 0) + 1;
    });
    return Object.keys(counts).sort((a, b) => a.localeCompare(b)).map((code) => ({ code, n: counts[code] }));
  }, [channels, dailyItemsDaily]);

  // AJKO order id → its first image URL (for small item thumbnails on cards).
  // Derived from the orders snapshot; never stored on the tracker item.
  const imagesByOrderId = useMemo(() => {
    const m = {};
    (rawOrders || []).forEach((o) => {
      const im = (o.images || [])[0];
      const u = typeof im === 'string' ? im : (im && im.url);
      if (u) m[o.id] = u;
    });
    return m;
  }, [rawOrders]);

  // AJKO order id → its spec fields (metal/colour/purity/weight/size…) for the
  // printable reports' metal+colour and vendor spec chips. Read-only snapshot.
  const orderDetailsById = useMemo(() => {
    const m = {};
    (rawOrders || []).forEach((o) => {
      m[o.id] = {
        metal: o.metal || '', diamondColor: o.diamondColor || '', purity: o.purity || '',
        weight: o.weight || '', size: o.size || '', width: o.width || '', pieces: o.pieces || '',
        pointerWeight: o.pointerWeight || '', diamondCarat: o.diamondCarat || '', look: o.look || '',
      };
    });
    return m;
  }, [rawOrders]);

  // Every item-note across orders (for the Notes list view), newest order first.
  // Notes list = EXISTING per-item notes (preserved) + every Log-action RESULT
  // (the result IS the note now). Newest first.
  const notesList = useMemo(() => {
    const rows = [];
    activeFollowups.forEach((f) => {
      // Existing saved per-item notes.
      Object.entries(f.notesByLetter || {}).forEach(([letter, note]) => {
        const it = (f.items || []).find((x) => x.letter === letter);
        rows.push({
          key: `${f.id}_note_${letter}`, orderId: f.id, jewelCamNumber: f.jewelCamNumber,
          nickname: f.nickname, repStage: f.repStage, letter, itemName: (it && it.name) || '',
          note, action: '', at: (note && (note.editedAt || note.at)) || 0,
        });
      });
      // Log-action results — each non-empty result from a real action entry.
      (f.history || []).forEach((h, idx) => {
        const isAction = h.source === 'action' || (!h.source && h.action);
        const text = (h.result || '').trim();
        if (!isAction || !text) return;
        const it = (f.items || []).find((x) => x.letter === h.itemLetter);
        rows.push({
          key: `${f.id}_res_${h.timestamp || 0}_${idx}`, orderId: f.id, jewelCamNumber: f.jewelCamNumber,
          nickname: f.nickname, repStage: f.repStage, letter: h.itemLetter || '',
          itemName: (it && it.name) || h.itemName || '', action: h.action || '',
          note: { text, byName: h.byName || h.by || '', at: h.timestamp || 0 }, at: h.timestamp || 0,
        });
      });
    });
    rows.sort((a, b) => (b.at || 0) - (a.at || 0));
    return rows;
  }, [activeFollowups]);

  // Every task across all orders, with its order context (for the Tasks view).
  // Open tasks: dated soonest/overdue first, then undated (newest). Done: recent.
  const taskList = useMemo(() => {
    const open = []; const done = [];
    activeFollowups.forEach((f) => {
      (f.tasks || []).forEach((t) => {
        const row = { ...t, orderId: f.id, jewelCamNumber: f.jewelCamNumber, nickname: f.nickname || '', repStage: f.repStage };
        if (t.done) done.push(row); else open.push(row);
      });
    });
    open.sort((a, b) => {
      const ad = typeof a.dueDate === 'number'; const bd = typeof b.dueDate === 'number';
      if (ad && bd) return a.dueDate - b.dueDate;
      if (ad) return -1; if (bd) return 1;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    done.sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    return { open, done };
  }, [activeFollowups]);

  // TASK COMPLETION bar: X of Y tasks done — Y = all tasks (open + done), X = done.
  // Shows how many next-steps are actually getting finished across the board.
  const taskStats = useMemo(() => {
    const total = taskList.open.length + taskList.done.length;
    return { total, done: taskList.done.length };
  }, [taskList]);

  // Order-level list for the regular (non-daily) browse view. The daily toggle
  // renders item-cards from `dailyItemList` instead (see below).
  const list = useMemo(() => {
    let out = activeFollowups;
    if (hasNote) out = out.filter((f) => Object.keys(f.notesByLetter || {}).length > 0);
    if (urgentOnly) out = out.filter((f) => f.urgent);
    if (vendorFilter) out = out.filter((f) => f.activeItems.some((it) => it.supplierCode === vendorFilter));
    if (metalFilter) out = out.filter((f) => f.activeItems.some((it) => it.metal === metalFilter));
    if (stageKey === 'in_vendor') out = out.filter((f) => IN_VENDOR_STAGES.includes(f.repStage));
    else if (stageKey) out = out.filter((f) => f.repStage === stageKey);
    // Check status uses the SAME "handled today" rule as the Daily check bar
    // (forward stage move OR a task created/completed/updated today). A bare
    // check/call no longer counts as "Checked", so the Checked count matches the
    // bar's handled number and Pending = every other open order.
    if (view === 'pending') out = out.filter((f) => f.status === 'open' && !f.handledToday);
    if (view === 'checked') out = out.filter((f) => f.status === 'open' && f.handledToday);
    const q = search.trim().toLowerCase();
    if (q) {
      // Match the Jewel Cam number, nickname, OR any active item's AO number,
      // item name, or supplier code — typing any of these finds the order.
      const hit = (v) => String(v || '').toLowerCase().includes(q);
      out = out.filter((f) => hit(f.jewelCamNumber)
        || hit(f.nickname)
        || (f.activeItems || []).some((it) => hit(it.appOrderNo) || hit(it.name) || hit(it.supplierCode)));
    }
    // ONE correct numeric sequence, latest first, in EVERY view. Word-named
    // entries (e.g. "Harpal") have no number → grouped at the very end, never
    // above the latest numeric order. No status tiering (which previously hid
    // high-numbered complete/checked orders below the open ones).
    const isNum = (f) => !Number.isNaN(numOf(f.jewelCamNumber));
    const byNumberDesc = (a, b) => {
      const aNum = isNum(a); const bNum = isNum(b);
      if (aNum && bNum) return numOf(b.jewelCamNumber) - numOf(a.jewelCamNumber);
      if (aNum !== bNum) return aNum ? -1 : 1; // numbers before words
      return String(a.jewelCamNumber).localeCompare(String(b.jewelCamNumber));
    };
    const dueAsc = (a, b) => {
      // Closed orders (fulfilled / Ready NPD / cancelled) are pushed below all
      // OPEN ones, so the nearest-due sort surfaces orders still being worked —
      // a past-due completed order never floats to the top as "most overdue".
      if (!!a.closed !== !!b.closed) return a.closed ? 1 : -1;
      const aNum = isNum(a); const bNum = isNum(b);
      if (aNum !== bNum) return aNum ? -1 : 1; // keep words at the end here too
      const ad = a.dueMs == null ? Infinity : a.dueMs;
      const bd = b.dueMs == null ? Infinity : b.dueMs;
      return ad - bd || byNumberDesc(a, b);
    };
    const base = (urgentOnly || sort === 'due') ? dueAsc : byNumberDesc;
    return out.slice().sort(base);
  }, [activeFollowups, view, stageKey, search, sort, urgentOnly, vendorFilter, metalFilter, hasNote]);

  // Daily toggle = ITEM-LEVEL cards. Same pool as `dailyItems`, narrowed by the
  // segment chip, vendor chip, metal, stage, urgent, check-status and search —
  // then sorted by segment priority, then each item's own due date.
  const dailyItemList = useMemo(() => {
    let rows = scopeItems; // active mode: non-STCH daily OR STCH only
    if (daySegment !== 'all') rows = rows.filter((r) => r.seg === daySegment);
    // Vendor layer applies in DAILY mode only (STCH mode has the single vendor).
    if (dailyScope === 'daily' && dayVendor) rows = rows.filter((r) => r.item.supplierCode === dayVendor);
    if (urgentOnly) rows = rows.filter((r) => r.f.urgent);
    if (metalFilter) rows = rows.filter((r) => r.item.metal === metalFilter);
    if (stageKey === 'in_vendor') rows = rows.filter((r) => IN_VENDOR_STAGES.includes(r.item.stage));
    else if (stageKey) rows = rows.filter((r) => r.item.stage === stageKey);
    if (view === 'pending') rows = rows.filter((r) => !r.handled);
    if (view === 'checked') rows = rows.filter((r) => r.handled);
    const q = search.trim().toLowerCase();
    if (q) {
      const hit = (v) => String(v || '').toLowerCase().includes(q);
      rows = rows.filter((r) => hit(r.f.jewelCamNumber) || hit(r.f.nickname)
        || hit(r.item.appOrderNo) || hit(r.item.name) || hit(r.item.supplierCode));
    }
    return rows.slice().sort((a, b) => (DAY_PRIO[a.seg] - DAY_PRIO[b.seg])
      || ((a.dueMs == null ? Infinity : a.dueMs) - (b.dueMs == null ? Infinity : b.dueMs)));
  }, [scopeItems, dailyScope, daySegment, dayVendor, urgentOnly, metalFilter, stageKey, view, search]);

  const unopened = unopenedAjkoCount(rawOrders, rawFollowups);

  // ---- order map grid ----
  const byNum = useMemo(() => {
    const m = {};
    activeFollowups.forEach((f) => { const n = numOf(f.jewelCamNumber); if (Number.isFinite(n)) m[n] = f; });
    return m;
  }, [activeFollowups]);
  const grid = useMemo(() => {
    // Tombstoned numbers count toward the range so a deleted order NEVER leaves
    // a gap in the sequence (it stays as a black tile, not a missing cell).
    const nums = [...Object.keys(byNum).map(Number), ...tombstoneNums];
    const trueMax = nums.length ? Math.max(...nums) : 0;
    const trueMin = nums.length ? Math.min(...nums) : 0;
    let min = trueMin;
    if (trueMax - min + 1 > GRID_CAP) min = trueMax - GRID_CAP + 1; // cap render count
    const range = [];
    for (let n = trueMax; n >= min && n > 0; n -= 1) range.push(n); // newest first
    return { min, max: trueMax, range, capped: trueMax - trueMin + 1 > GRID_CAP };
  }, [byNum, tombstoneNums]);

  const openTile = async (n) => {
    // A tombstoned (deleted/done) number must never be re-opened or resurface
    // an order — just report it.
    if (tombstoneNums.has(n)) { alert(`Order ${n} — completed / deleted.`); return; }
    const f = byNum[n];
    const id = jewelCamId(String(n));
    if (!f) { try { await openSeriesNumber(n, defaultAssignee, { ...profile, isAdmin }); } catch (e) { /* non-fatal */ } }
    nav(`/followups/${encodeURIComponent(id)}`);
  };

  return (
    <div className="app-shell">
      <div className="topbar">
        <h1 style={{ flex: 1 }}>Order Tracker</h1>
        <div className="fu-seg fu-mode-seg" style={{ padding: 2 }}>
          <button type="button" className={mode === 'list' ? 'on' : ''} onClick={() => setMode('list')}>List</button>
          <button type="button" className={mode === 'map' ? 'on' : ''} onClick={() => setMode('map')}>Map</button>
          <button type="button" className={mode === 'notes' ? 'on' : ''} onClick={() => setMode('notes')}>Notes</button>
          <button type="button" className={mode === 'tasks' ? 'on' : ''} onClick={() => setMode('tasks')}>
            Tasks{taskList.open.length > 0 && <span className="fu-tab-badge">{taskList.open.length}</span>}
          </button>
        </div>
      </div>

      <div className="screen screen-pad-bottom">
        {/* Daily actions — "Last Jewel Cam order" is open to all staff; Bulk is admin. */}
        <div className="fu-actions-row">
          <button type="button" className="btn btn-ghost fu-action-btn" onClick={() => setShowRange(true)} title="Enter the latest Jewel Cam order number">
            <IcPlus size={14} /> Last Jewel Cam order
          </button>
          {isAdmin && (
            <button type="button" className="btn btn-ghost fu-action-btn fu-action-btn--bulk" onClick={() => setShowBulk(true)} title="Bulk status change">
              ⇅ Bulk
            </button>
          )}
          <div className="fu-reports-wrap">
            <button type="button" className="btn btn-ghost fu-action-btn" aria-haspopup="menu" aria-expanded={reportsMenu} onClick={() => setReportsMenu((v) => !v)} title="Printable reports">
              🖨️ Reports ▾
            </button>
            {reportsMenu && (
              <>
                <div className="fu-reports-backdrop" onClick={() => setReportsMenu(false)} />
                <div className="fu-reports-menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => { setReportsMenu(false); setShowReport(true); }}>
                    🖨️ Daily Report
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setReportsMenu(false); setShowStch(true); }}>
                    💎 STCH Report
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Stage-count boxes — every possible stage, at a glance */}
        <div className="fu-stat-grid">
          {FU_BOX_STAGES.map((s) => {
            const active = stageKey === s.key && mode === 'list';
            return (
              <button key={s.key} type="button" className={`fu-stat ${active ? 'on' : ''}`}
                style={{ '--c': s.color }} onClick={() => { setMode('list'); setStageKey(active ? '' : s.key); }}>
                <span className="fu-stat-n">{stageCounts[s.key] || 0}</span>
                <span className="fu-stat-l">{s.label}</span>
              </button>
            );
          })}
        </div>

        {/* Task completion: how many next-steps are actually getting finished. */}
        <div className="fu-progress-wrap task-bar">
          <div className="fu-progress-head">
            <span className="task-bar-label">✅ Tasks done</span>
            <span className="task-bar-count"><b>{taskStats.done}</b> of {taskStats.total} tasks</span>
          </div>
          <div className="fu-progress task-prog">
            <div className="fu-progress-fill task-fill" style={{ width: `${taskStats.total ? (taskStats.done / taskStats.total) * 100 : 0}%` }} />
          </div>
        </div>

        {/* Daily check — split into two modes (one active at a time), mirroring the
            two PDFs: DAILY (left, ~70%) = non-STCH critical items; STCH (right,
            ~30%) = STCH critical items. Each has its own X-of-Y bar + toggle. */}
        <div className="today-row today-row--split">
          {/* DAILY (left) */}
          <div className="today-half today-half--daily">
            <div className="fu-progress-wrap today-bar">
              <div className="fu-progress-head">
                <span className="today-bar-label">🎯 Daily check</span>
                <span className="today-bar-count"><b>{dailyStats.done}</b> of {dailyStats.total} handled</span>
              </div>
              <div className="fu-progress today-prog">
                <div className="fu-progress-fill today-fill" style={{ width: `${dailyStats.total ? (dailyStats.done / dailyStats.total) * 100 : 0}%` }} />
              </div>
            </div>
            <button
              type="button"
              className={`today-toggle ${todayMode && dailyScope === 'daily' ? 'on' : ''}`}
              title="Work the day's non-STCH critical list"
              onClick={() => {
                const active = todayMode && dailyScope === 'daily';
                if (active) { setTodayMode(false); return; }
                setTodayMode(true); setDailyScope('daily'); setMode('list'); setDaySegment('all'); setDayVendor('');
              }}
            >
              {todayMode && dailyScope === 'daily' ? '✓ Daily on' : `🎯 Daily${dailyStats.total ? ` · ${dailyStats.total}` : ''}`}
            </button>
          </div>
          {/* STCH (right) */}
          <div className="today-half today-half--stch">
            <div className="fu-progress-wrap today-bar stch-bar">
              <div className="fu-progress-head">
                <span className="today-bar-label">💎 STCH</span>
                <span className="today-bar-count"><b>{stchStats.done}</b>/{stchStats.total}</span>
              </div>
              <div className="fu-progress today-prog">
                <div className="fu-progress-fill stch-fill" style={{ width: `${stchStats.total ? (stchStats.done / stchStats.total) * 100 : 0}%` }} />
              </div>
            </div>
            <button
              type="button"
              className={`today-toggle stch-toggle ${todayMode && dailyScope === 'stch' ? 'on' : ''}`}
              title="Work the STCH critical list"
              onClick={() => {
                const active = todayMode && dailyScope === 'stch';
                if (active) { setTodayMode(false); return; }
                setTodayMode(true); setDailyScope('stch'); setMode('list'); setDaySegment('all'); setDayVendor('');
              }}
            >
              {todayMode && dailyScope === 'stch' ? '✓ on' : 'STCH'}
            </button>
          </div>
        </div>

        {/* Daily filters (segment + vendor) — grouped in a thin bordered box so
            they read as one "narrow the list" control set. */}
        {todayMode && (
          <div className="day-filter-group">
            <div className="day-seg-row">
              {[
                ['all', 'All', segmentCounts.all],
                ['overdue', '⚠️ Overdue ≤10d', segmentCounts.overdue],
                ['due_today', '📅 Due today', segmentCounts.due_today],
                ['due_soon', '🔜 Due in 3d', segmentCounts.due_soon],
                ['urgent', '⭐ Urgent', segmentCounts.urgent],
              ].map(([key, label, n]) => (
                <button
                  key={key}
                  type="button"
                  className={`day-seg ${daySegment === key ? 'on' : ''}`}
                  onClick={() => setDaySegment(key)}
                >
                  {label}{typeof n === 'number' ? ` · ${n}` : ''}
                </button>
              ))}
            </div>
            {dailyScope === 'daily' && dayVendors.length > 0 && (
              <div className="day-seg-row day-vendor-row">
                <button type="button" className={`day-seg ${!dayVendor ? 'on' : ''}`} onClick={() => setDayVendor('')}>
                  👥 All vendors · {segmentCounts.all}
                </button>
                {dayVendors.map(({ code, n }) => (
                  <button key={code} type="button" className={`day-seg ${dayVendor === code ? 'on' : ''}`} onClick={() => setDayVendor(dayVendor === code ? '' : code)}>
                    {code} · {n}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {mode === 'map' ? (
          <MapGrid grid={grid} byNum={byNum} tombstones={tombstoneNums} onTile={openTile} />
        ) : mode === 'notes' ? (
          <NotesView rows={notesList} onOpen={(num) => nav(`/followups/${encodeURIComponent(jewelCamId(num))}`)} />
        ) : mode === 'tasks' ? (
          <TasksView tasks={taskList} actor={{ ...profile, isAdmin }} users={users} onOpen={(num) => nav(`/followups/${encodeURIComponent(jewelCamId(num))}`)} />
        ) : (
          <>
            {/* Filter area */}
            <div className="fu-filters">
              {/* One-tap reset of every active filter back to default. */}
              <div className="fu-clear-row">
                <button
                  type="button"
                  className="fu-clear-btn"
                  onClick={clearFilters}
                  disabled={!filtersActive}
                  title="Reset every filter to default"
                >
                  ✕ Clear filters
                </button>
              </div>
              {/* Check status */}
              <div className="fu-filter-block">
                <div className="fu-filter-label">Check status</div>
                <div className="fu-seg fu-seg--full">
                  {VIEWS.map((v) => (
                    <button key={v.key} type="button" className={view === v.key ? 'on' : ''} onClick={() => setView(v.key)}>{v.label}</button>
                  ))}
                </div>
              </div>

              {/* Due-date sort + Has notes + Urgency — one tidy line */}
              <div className="fu-filter-inline">
                <div className="fu-seg fu-seg-sort">
                  <button type="button" className={sort === 'latest' ? 'on' : ''} onClick={() => setSort('latest')}>Latest</button>
                  <button type="button" className={sort === 'due' ? 'on' : ''} onClick={() => setSort('due')}>Due date</button>
                </div>
                <button type="button" className="fu-tog" aria-pressed={hasNote}
                  style={hasNote ? { background: '#4f46e5', borderColor: '#4f46e5', color: '#fff' } : {}}
                  onClick={() => setHasNote((v) => !v)}>📝 Notes</button>
                <button type="button" className="fu-tog" aria-pressed={urgentOnly}
                  style={urgentOnly ? { background: '#ef4444', borderColor: '#ef4444', color: '#fff' } : {}}
                  onClick={() => setUrgentOnly((u) => !u)}>★ Urgent</button>
              </div>

              {/* Stage-wise filter */}
              <div className="pill-row fu-stage-chips">
                <button className={`chip ${!stageKey ? 'chip-active' : ''}`} onClick={() => setStageKey('')}>All stages</button>
                {/* Combined: the three "with the vendor" stages, for calling */}
                <button className={`chip ${stageKey === 'in_vendor' ? 'chip-active' : ''}`}
                  style={stageKey === 'in_vendor' ? { background: '#6366f1', borderColor: '#6366f1', color: '#fff' } : {}}
                  onClick={() => setStageKey(stageKey === 'in_vendor' ? '' : 'in_vendor')}>🤝 In vendor’s hands</button>
                {[...FU_OPEN_STAGES, fuStage('ready_npd'), fuStage('order_fulfilled')].map((s) => (
                  <button key={s.key} className={`chip ${stageKey === s.key ? 'chip-active' : ''}`}
                    style={stageKey === s.key ? { background: s.color, borderColor: s.color, color: '#fff' } : {}}
                    onClick={() => setStageKey(stageKey === s.key ? '' : s.key)}>{s.label}</button>
                ))}
              </div>

              {/* Metal filter */}
              <div className="fu-filter-block">
                <div className="fu-filter-label">Metal</div>
                <MetalFilter value={metalFilter} onChange={setMetalFilter} />
              </div>

              {/* Vendor-wise filter + one-tap Call (reuses Do Calls) */}
              <div className="fu-filter-block">
                <div className="fu-filter-label">Vendor / supplier</div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <select className="select" style={{ flex: 1 }} value={vendorFilter} onChange={(e) => setVendorFilter(e.target.value)}>
                    <option value="">All vendors</option>
                    {vendors.map((v) => <option key={v} value={v}>{v}</option>)}
                  </select>
                  {vendorFilter && callVendor && (
                    <button type="button" className="btn btn-primary" style={{ flex: '0 0 auto', gap: 6 }} disabled={!!call || placing} onClick={onCallVendor}>
                      <IcPhoneOutgoing size={16} /> Call {callVendor.code || callVendor.name}
                    </button>
                  )}
                </div>
                {vendorFilter && !callVendor && (
                  <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>No vendor contact found for “{vendorFilter}” — add it in Do Calls.</div>
                )}
                {callNote && (
                  <div className="faint" style={{ fontSize: 11.5, marginTop: 4, color: '#b45309' }}>{callNote}</div>
                )}
              </div>
            </div>

            {/* Search + Open order */}
            <div style={{ display: 'flex', gap: 8, margin: '6px 0 2px' }}>
              <div className="fu-searchbox">
                <IcSearch size={16} />
                <input className="input" style={{ border: 'none', padding: '8px 4px', background: 'transparent' }}
                  autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search order number…" />
              </div>
              <button className="btn btn-primary" style={{ flex: '0 0 auto', gap: 6 }} onClick={() => setShowNew(true)}>
                <IcPlus size={16} /> Open order{unopened > 0 && <span className="fu-badge-count">{unopened}</span>}
              </button>
            </div>

            {/* Live count of orders currently visible (updates with filters) */}
            <div className="fu-count">
              {todayMode
                ? <><b>{dailyItemList.length}</b> item{dailyItemList.length === 1 ? '' : 's'} showing</>
                : <><b>{list.length}</b> order{list.length === 1 ? '' : 's'} showing</>}
            </div>

            {(() => {
              // Searching a tombstoned (deleted/done) number → report it, not
              // "nothing here" (there are no details left — just the flag).
              const sn = numOf(search.trim());
              const isTomb = Number.isFinite(sn) && tombstoneNums.has(sn);
              if (isTomb) {
                return (
                  <div className="card card-tight" style={{ textAlign: 'center', padding: 18 }}>
                    <div style={{ fontSize: 24 }}>🏁</div>
                    <div style={{ fontWeight: 800, marginTop: 4 }}>Order {sn}</div>
                    <div className="faint" style={{ fontSize: 13, marginTop: 2 }}>Completed / deleted</div>
                  </div>
                );
              }
              if (todayMode) {
                return dailyItemList.length === 0 ? (
                  <div className="empty">
                    <div className="big">✅</div>
                    All clear — nothing critical or urgent left for today.
                  </div>
                ) : (
                  dailyItemList.map((r) => {
                    const sf = scopeToItem(r.f, r.item);
                    return (
                      <FollowupCard
                        key={r.key}
                        followup={sf}
                        todayReason={todayReason(sf)}
                        dailyFlag={sf.handledToday ? 'done' : (sf.openTasks.length ? 'open' : 'risk')}
                        images={imagesByOrderId}
                      />
                    );
                  })
                );
              }
              return list.length === 0 ? (
                <div className="empty">
                  <div className="big">📋</div>
                  {`Nothing here${search || stageKey || view !== 'all' ? ' for this filter' : ' yet'}`}
                </div>
              ) : (
                list.map((f) => (
                  <FollowupCard key={f.id} followup={f} images={imagesByOrderId} />
                ))
              );
            })()}
          </>
        )}
      </div>

      {showNew && <NewOrderModal onClose={() => setShowNew(false)} assignee={defaultAssignee} />}
      {/* Plan source = rawFollowups (ALL docs incl. tombstones + removed), so a
          deleted/tombstoned number counts as "already handled", never to-open. */}
      {showRange && <RangePopup allDocs={rawFollowups} assignee={defaultAssignee} actor={{ ...profile, isAdmin }} log={(configDoc && configDoc.lastJewelCamLog) || []} onClose={() => setShowRange(false)} />}
      {showBulk && <BulkStageModal followups={activeFollowups} actor={{ ...profile, isAdmin }} onClose={() => setShowBulk(false)} />}
      {showReport && <CriticalReport followups={activeFollowups} images={imagesByOrderId} orders={orderDetailsById} variant="daily" onClose={() => setShowReport(false)} />}
      {showStch && <CriticalReport followups={activeFollowups} images={imagesByOrderId} orders={orderDetailsById} variant="stch" vendor="STCH" onClose={() => setShowStch(false)} />}
      <CallScreen call={call} duration={duration} minimized={minimized} onEnd={hangup} onMinimize={minimize} onExpand={expand} />
      <BottomNav />
    </div>
  );
}

// "Last Jewel Cam order" — the daily ritual (open to all staff). The lower bound
// is FIXED in code at RANGE_FROM (not editable in the UI); the user only enters
// the latest ("to") number. Each submission is recorded (who/number/when) and the
// log is shown here for review.
function RangePopup({ allDocs, assignee, actor, log, onClose }) {
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  // planRange counts a number as "already exists" if ANY orderFollowups doc has
  // it — live card, removed order, OR tombstone — so tombstoned numbers are never
  // offered to open. (The write layer, autoOpenMissing, also skips existing docs.)
  const plan = useMemo(() => (to ? planRange(allDocs, RANGE_FROM, to) : { toOpen: [], skipped: 0 }), [allDocs, to]);
  // Newest entries first.
  const entries = useMemo(() => [...(log || [])].sort((a, b) => (b.at || 0) - (a.at || 0)), [log]);

  const open = async () => {
    if (plan.error) { alert(plan.error); return; }
    const n = numOf(to);
    if (!Number.isFinite(n)) { alert('Enter a valid Jewel Cam number.'); return; }
    if (n < RANGE_FROM) { alert(`Enter a number of ${RANGE_FROM} or higher.`); return; }
    if (!plan.toOpen.length) {
      // Nothing new to open, but still record the entry (daily ritual log).
      if (!window.confirm(`No new orders to open (all up to ${n} already exist). Record this entry anyway?`)) return;
      setBusy(true);
      try { await logLastJewelCam(n, actor); onClose(); } catch (e) { alert(`Could not record: ${e.message || e}`); setBusy(false); }
      return;
    }
    if (!window.confirm(`Open ${plan.toOpen.length} new order${plan.toOpen.length > 1 ? 's' : ''} (${plan.lo}–${plan.hi}, New order, assigned ${assignee.name})?\n${plan.skipped} already exist and will be skipped.`)) return;
    setBusy(true);
    try {
      const res = await autoOpenMissing(plan.toOpen, assignee, actor);
      await logLastJewelCam(n, actor); // record who entered which number, and when
      alert(`Opened ${res.opened} order${res.opened === 1 ? '' : 's'}. Skipped ${res.skipped} already-existing.`);
      onClose();
    } catch (e) { alert(`Could not open: ${e.message || e}`); setBusy(false); }
  };

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>Last Jewel Cam order</h3>
        <p className="faint" style={{ marginTop: -4, fontSize: 12.5 }}>Enter the latest Jewel Cam order number. Every new number from <b>{RANGE_FROM}</b> that doesn’t already exist is opened as a “New order”. Existing ones (manual, AJKO, or already opened) are skipped — never duplicated.</p>
        <div className="row-2">
          <div className="field"><label>From (fixed)</label>
            <input className="input" value={RANGE_FROM} readOnly disabled style={{ opacity: .7 }} /></div>
          <div className="field"><label>Latest Jewel Cam no. <span className="req">*</span></label>
            <input className="input" inputMode="numeric" autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} placeholder="e.g. 3586" autoFocus /></div>
        </div>
        {to && (plan.error
          ? <div style={{ color: 'var(--red)', fontSize: 12.5, fontWeight: 600 }}>{plan.error}</div>
          : <div className="faint" style={{ fontSize: 12.5 }}><b>{plan.toOpen.length}</b> to open · {plan.skipped} already exist</div>)}
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ flex: 1 }} disabled={busy || !to || !!plan.error} onClick={open}>
            {busy ? 'Saving…' : (plan.toOpen.length ? `Open ${plan.toOpen.length} order${plan.toOpen.length === 1 ? '' : 's'}` : 'Record entry')}
          </button>
        </div>

        {/* Record log — who entered which number, and when (newest first) */}
        <div className="ljc-log">
          <div className="ljc-log-title">Entry log</div>
          {entries.length === 0 ? (
            <div className="faint" style={{ fontSize: 12 }}>No entries yet.</div>
          ) : (
            <div className="ljc-log-list">
              {entries.slice(0, 30).map((e, i) => {
                const who = e.byName || e.by || 'System';
                return (
                  <div key={`${e.at}-${i}`} className="ljc-log-row">
                    <span className="ljc-av" style={{ background: avatarColor(who) }}>{avatarInitial(who)}</span>
                    <span className="ljc-who">{who}</span>
                    <span className="ljc-num">#{e.number}</span>
                    <span className="ljc-time">{relDateTime(e.at)}</span>
                  </div>
                );
              })}
              {entries.length > 30 && <div className="faint" style={{ fontSize: 11, marginTop: 4 }}>Showing latest 30 of {entries.length}.</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MapGrid({ grid, byNum, tombstones, onTile }) {
  if (!grid.range.length) {
    return <div className="empty"><div className="big">🗺️</div>Open some orders to see the map.</div>;
  }
  return (
    <div style={{ marginTop: 14 }}>
      <div className="fu-grid-head">
        <span>Orders <b>{grid.min}</b>–<b>{grid.max}</b></span>
        {grid.capped && <span className="faint" style={{ fontSize: 11.5 }}>showing latest {grid.range.length}</span>}
      </div>
      <div className="fu-grid">
        {grid.range.map((n) => {
          // A tombstoned (deleted/done) number: BLACK tile, number centred, a big
          // red ✕ in the middle of the upper half and one in the lower half.
          const dead = tombstones.has(n);
          if (dead) {
            return (
              <button key={n} type="button" className="fu-tile fu-tile-dead" style={{ background: '#111111', color: '#fff' }} title={`${n} — completed / deleted`} onClick={() => onTile(n)}>
                <span className="fu-tile-x fu-tile-x-top" aria-hidden="true">✕</span>
                {n}
                <span className="fu-tile-x fu-tile-x-bot" aria-hidden="true">✕</span>
              </button>
            );
          }
          const f = byNum[n];
          const color = f ? fuStage(f.repStage).color : STAGE_COLORS.not_opened;
          return (
            <button key={n} type="button" className="fu-tile" style={{ background: color, color: f ? '#fff' : '#57534e' }} title={String(n)} onClick={() => onTile(n)}>
              {n}
            </button>
          );
        })}
      </div>
      <div className="fu-legend">
        <span className="fu-leg"><span className="fu-leg-dot" style={{ background: STAGE_COLORS.not_opened }} />Unopened</span>
        {[...FU_OPEN_STAGES, fuStage('ready_npd'), fuStage('order_fulfilled')].map((s) => <span key={s.key} className="fu-leg"><span className="fu-leg-dot" style={{ background: s.color }} />{s.label}</span>)}
        <span className="fu-leg"><span className="fu-leg-dot" style={{ background: '#111111' }} />Done &amp; cleared</span>
      </div>
    </div>
  );
}

// Notes list view — every order that has a diary note, scannable in one place.
function NotesView({ rows, onOpen }) {
  if (!rows.length) {
    return <div className="empty"><div className="big">📝</div>No notes yet. Log an action with a result (or the “Added note” action) to create one.</div>;
  }
  return (
    <div style={{ marginTop: 12 }}>
      <div className="fu-count"><b>{rows.length}</b> note{rows.length === 1 ? '' : 's'}</div>
      {rows.map((r) => (
        <div key={r.key} className="card card-tight note-list-card" style={{ marginBottom: 8, cursor: 'pointer' }} onClick={() => onOpen(r.jewelCamNumber)}>
          <div className="note-list-head">
            <span className="note-list-num">Jewelkam · {r.jewelCamNumber}{r.letter ? ` · Item ${r.letter}` : ''}{r.itemName ? ` (${r.itemName})` : ''}</span>
            {r.action && <span className="chip" style={{ fontSize: 11, padding: '2px 8px' }}>{r.action}</span>}
            <FuChip stageKey={r.repStage} small />
          </div>
          {r.nickname && <div className="faint" style={{ fontSize: 12.5, marginTop: 2 }}>{r.nickname}</div>}
          <NoteBlockFull note={r.note} />
        </div>
      ))}
    </div>
  );
}

// Tasks view — every task across all orders, styled like the Notes view. Open
// tasks primary (dated/overdue first, undated last); done tasks collapse below.
// Filters (display only): Assigned-to + Created-by (person) and a date view
// (By due date / Today). They combine. Default = my assigned open tasks.
function TasksView({ tasks, actor, users, onOpen }) {
  const [showDone, setShowDone] = useState(false);
  const [assignedTo, setAssignedTo] = useState('me'); // 'me' | '' (anyone) | userId
  const [createdBy, setCreatedBy] = useState('');     // '' (anyone) | 'me' | userId
  const [dateMode, setDateMode] = useState('due');    // 'due' (all, due-sorted) | 'today'
  const staff = (users || []).filter((u) => u.role === 'admin' || u.role === 'team');
  const myId = actor?.id || '';

  if (!tasks.open.length && !tasks.done.length) {
    return <div className="empty"><div className="big">✅</div>No tasks yet. Add one from an item’s Tasks on an order.</div>;
  }

  const match = (t) => {
    if (assignedTo === 'me') { if (t.assigneeId !== myId) return false; }
    else if (assignedTo) { if (t.assigneeId !== assignedTo) return false; }
    if (createdBy === 'me') { if (t.byId !== myId) return false; }
    else if (createdBy) { if (t.byId !== createdBy) return false; }
    if (dateMode === 'today' && !taskDueSoon(t.dueDate)) return false;
    return true;
  };
  const open = tasks.open.filter(match);
  const done = tasks.done.filter(match);

  const card = (t) => (
    <TaskCard
      key={t.id} task={t} followupId={t.orderId} actor={actor} users={users}
      showOrder orderNo={t.jewelCamNumber} nickname={t.nickname} repStage={t.repStage}
      onOpenOrder={onOpen}
    />
  );
  // Insert a "no due date" divider before the first undated task (By-due-date view).
  const openList = [];
  let dividerDone = false;
  open.forEach((t) => {
    if (dateMode === 'due' && !dividerDone && typeof t.dueDate !== 'number') {
      dividerDone = true;
      openList.push(<div key="nodate" className="task-nodate-div">— No due date —</div>);
    }
    openList.push(card(t));
  });

  return (
    <div style={{ marginTop: 12 }}>
      {/* Filters */}
      <div className="task-filters">
        <select className="select" value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)} title="Assigned to">
          <option value="me">Assigned to me</option>
          <option value="">Assigned · anyone</option>
          {staff.map((u) => <option key={u.id} value={u.id}>Assigned · {u.name}</option>)}
        </select>
        <select className="select" value={createdBy} onChange={(e) => setCreatedBy(e.target.value)} title="Created by">
          <option value="">Created · anyone</option>
          <option value="me">Created by me</option>
          {staff.map((u) => <option key={u.id} value={u.id}>Created · {u.name}</option>)}
        </select>
        <div className="fu-seg task-date-seg">
          <button type="button" className={dateMode === 'due' ? 'on' : ''} onClick={() => setDateMode('due')}>By due date</button>
          <button type="button" className={dateMode === 'today' ? 'on' : ''} onClick={() => setDateMode('today')}>Today</button>
        </div>
      </div>

      <div className="fu-count"><b>{open.length}</b> open task{open.length === 1 ? '' : 's'}{dateMode === 'today' ? ' · due today / overdue' : ''}</div>
      {openList}
      {open.length === 0 && <p className="faint" style={{ fontSize: 13 }}>No open tasks match these filters.</p>}

      {done.length > 0 && (
        <>
          <button className="fu-task-donehead" onClick={() => setShowDone((v) => !v)} style={{ marginTop: 14 }}>
            {showDone ? '▾' : '▸'} Done ({done.length})
          </button>
          {showDone && done.map(card)}
        </>
      )}
    </div>
  );
}

// Bulk stage change — enter many Jewel Cam numbers, pick a stage, preview the
// matches (and flag not-found), then apply. Each change goes through logAction's
// safe transactional write + history. Admin only.
function BulkStageModal({ followups, actor, onClose }) {
  const [input, setInput] = useState('');
  const [targetStage, setTargetStage] = useState('');
  const [step, setStep] = useState('enter'); // enter | preview | done
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const parsed = useMemo(() => {
    const nums = [...new Set(String(input).split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
    const byNum = new Map();
    followups.forEach((f) => { const n = String(f.jewelCamNumber || '').trim(); if (n) byNum.set(n, f); });
    const matched = []; const notFound = [];
    nums.forEach((n) => { const f = byNum.get(n); if (f) matched.push(f); else notFound.push(n); });
    return { nums, matched, notFound };
  }, [input, followups]);

  const target = targetStage ? fuStage(targetStage) : null;
  const willChange = parsed.matched.filter((f) => (f.activeItems || []).some((it) => it.stage !== targetStage));

  const apply = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await bulkChangeStage(parsed.matched, targetStage, actor);
      setResult({ ...r, notFound: parsed.notFound });
      setStep('done');
    } catch (e) { alert(`Bulk change failed: ${e.message || e}`); setBusy(false); }
  };

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        {step === 'enter' && (
          <>
            <h3 style={{ marginTop: 0 }}>⇅ Bulk status change</h3>
            <div className="field">
              <label>Jewel Cam order numbers</label>
              <textarea className="textarea" style={{ minHeight: 84 }} autoFocus value={input}
                onChange={(e) => setInput(e.target.value)} placeholder="e.g. 3357, 3360 3362&#10;3365" />
              <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>Separate by comma, space, or new line.</div>
            </div>
            <div className="field">
              <label>Change all to stage</label>
              <select className="select" value={targetStage} onChange={(e) => setTargetStage(e.target.value)}>
                <option value="">Choose a stage…</option>
                {FU_ALL_STAGES.map((s) => <option key={s.key} value={s.key} style={{ color: s.color }}>{s.label}</option>)}
              </select>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={onClose}>Cancel</button>
              <button className="btn btn-primary" style={{ flex: 1 }} disabled={!targetStage || !parsed.nums.length} onClick={() => setStep('preview')}>
                Preview ({parsed.nums.length})
              </button>
            </div>
          </>
        )}

        {step === 'preview' && target && (
          <>
            <h3 style={{ marginTop: 0 }}>Confirm bulk change</h3>
            <p className="faint" style={{ marginTop: -6, fontSize: 13 }}>
              {willChange.length} order{willChange.length === 1 ? '' : 's'} → <b style={{ color: target.color }}>{target.label}</b>
              {parsed.matched.length - willChange.length > 0 ? ` · ${parsed.matched.length - willChange.length} already there` : ''}
            </p>
            <div style={{ maxHeight: '44vh', overflowY: 'auto', margin: '8px 0' }}>
              {parsed.matched.map((f) => {
                const cur = fuStage(f.repStage);
                const same = (f.activeItems || []).every((it) => it.stage === targetStage);
                return (
                  <div key={f.id} className="card card-tight" style={{ marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8, opacity: same ? 0.5 : 1 }}>
                    <span style={{ fontWeight: 800 }}>{f.jewelCamNumber}</span>
                    {f.nickname && <span className="faint" style={{ fontSize: 12 }}>{f.nickname}</span>}
                    <span style={{ marginLeft: 'auto', fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ color: cur.color, fontWeight: 700 }}>{cur.label}</span>
                      <span className="faint">→</span>
                      <span style={{ color: target.color, fontWeight: 700 }}>{same ? '—' : target.label}</span>
                    </span>
                  </div>
                );
              })}
              {parsed.notFound.length > 0 && (
                <div className="card card-tight" style={{ marginTop: 4, background: 'rgba(239,68,68,.08)' }}>
                  <div style={{ fontWeight: 800, color: '#dc2626', fontSize: 13 }}>⚠️ Not found ({parsed.notFound.length}) — will NOT change:</div>
                  <div style={{ fontSize: 13, marginTop: 3 }}>{parsed.notFound.join(', ')}</div>
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} disabled={busy} onClick={() => setStep('enter')}>Back</button>
              <button className="btn btn-primary" style={{ flex: 1 }} disabled={busy || !willChange.length} onClick={apply}>
                {busy ? 'Applying…' : `Confirm — change ${willChange.length}`}
              </button>
            </div>
          </>
        )}

        {step === 'done' && result && (
          <>
            <h3 style={{ marginTop: 0 }}>✓ Done</h3>
            <p style={{ fontSize: 14 }}>Changed <b>{result.ordersChanged}</b> order{result.ordersChanged === 1 ? '' : 's'} to <b style={{ color: target.color }}>{target.label}</b>.</p>
            {result.notFound.length > 0 && (
              <p className="faint" style={{ fontSize: 13 }}>Not found (unchanged): {result.notFound.join(', ')}</p>
            )}
            <button className="btn btn-primary btn-block" style={{ marginTop: 8 }} onClick={onClose}>Close</button>
          </>
        )}
      </div>
    </div>
  );
}

function NewOrderModal({ onClose, assignee }) {
  const { profile } = useAuth();
  const [form, setForm] = useState({
    jewelCamNumber: '', itemName: '', dueDate: '', stage: 'new_order',
    nickname: '', channel: 'WhatsApp', supplierCode: '', metal: '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const needsProc = form.stage !== 'new_order';
  // Order number, due date, and METAL are required; supplier/where-processed
  // only when past New order.
  const valid = form.jewelCamNumber.trim() && form.dueDate && form.metal
    && (!needsProc || (form.supplierCode.trim() && form.channel.trim()));

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await addManualItem({ ...form, assignee, actor: profile });
      onClose();
    } catch (e) {
      alert(`Could not open order: ${e.message || e}`);
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>Open a new order</h3>

        <div className="field"><label>Nickname (optional)</label>
          <input className="input" autoComplete="off" value={form.nickname} onChange={(e) => set('nickname', e.target.value)} placeholder="e.g. Sharma ji wedding" /></div>
        <div className="field"><label>Jewel Cam order number <span className="req">*</span></label>
          <input className="input" autoComplete="off" value={form.jewelCamNumber} onChange={(e) => set('jewelCamNumber', e.target.value)} placeholder="e.g. 1900" /></div>
        <div className="field"><label>Item name (optional)</label>
          <input className="input" autoComplete="off" value={form.itemName} onChange={(e) => set('itemName', e.target.value)} placeholder="Tikka, Passa, Set…" /></div>
        <div className="field"><label>Due date <span className="req">*</span></label>
          <input className="input" autoComplete="off" type="date" value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} /></div>

        <div className="field"><label>Stage</label>
          <select className="select" value={form.stage} onChange={(e) => set('stage', e.target.value)}>
            {FU_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select></div>
        <div className="field"><label>Metal <span className="req">*</span></label>
          <MetalBar value={form.metal} onChange={(v) => set('metal', v)} />
        </div>

        {needsProc && (
          <div className="row-2">
            <div className="field"><label>Where processed <span className="req">*</span></label>
              <select className="select" value={form.channel} onChange={(e) => set('channel', e.target.value)}>
                {FU_CHANNELS.map((c) => <option key={c} value={c}>{c}</option>)}
              </select></div>
            <div className="field"><label>Supplier code <span className="req">*</span></label>
              <input className="input" autoComplete="off" value={form.supplierCode} onChange={(e) => set('supplierCode', e.target.value)} placeholder="e.g. THG" /></div>
          </div>
        )}

        <p className="faint" style={{ fontSize: 12, marginTop: -2 }}>Assigned to {assignee.name} by default — change it inside the order.</p>

        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ flex: 1 }} disabled={!valid || busy} onClick={save}>
            {busy ? 'Opening…' : 'Open order'}
          </button>
        </div>
      </div>
    </div>
  );
}
