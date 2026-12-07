// Order Follow-up — pure helpers + Firestore writers for the `orderFollowups`
// collection. This is an ADDITIVE feature: it reads `orders` (never writes to
// them) and keeps all its own state in `orderFollowups`. The follow-up stage
// list below is INDEPENDENT of the order pipeline (src/utils/format.js STAGES).
import {
  doc, getDoc, getDocs, collection, addDoc, setDoc, updateDoc, serverTimestamp, writeBatch, arrayUnion, runTransaction, deleteField,
} from 'firebase/firestore';
import { db } from '../firebase';
import { toDate, STAGE_ORDER } from './format';
import { STAGE_COLORS } from './stageColors';

// Default owner for every newly-opened follow-up order (resolved to a user id
// where possible by the screen; name is the stable fallback).
export const DEFAULT_ASSIGNEE_NAME = 'Harpreet';
// Reserved doc id in orderFollowups that holds the latest-Jewel-Cam config
// (not a real order — filtered out of every list/grid).
export const FU_CONFIG_ID = '__config';

// Parse the numeric part of a Jewel Cam number (NaN when it has no digits).
export function numOf(jc) {
  const n = parseInt(String(jc || '').replace(/\D/g, ''), 10);
  return Number.isFinite(n) ? n : NaN;
}

// ---- Fixed follow-up stages (with colors) --------------------------------
// Everything except the final "Ready NPD" counts as "open".
export const FU_STAGES = [
  { key: 'new_order', label: 'New order', color: STAGE_COLORS.new_order },
  { key: 'team_processed', label: 'Team processed', color: STAGE_COLORS.team_processed },
  { key: 'vendor_processed', label: 'Vendor processed', color: STAGE_COLORS.vendor_processed },
  { key: 'vendor_ready', label: 'Vendor ready', color: STAGE_COLORS.vendor_ready },
  { key: 'shop_ready', label: 'Shop ready', color: STAGE_COLORS.shop_ready },
  { key: 'ready_npd', label: 'Ready NPD', color: STAGE_COLORS.ready_npd },
  { key: 'order_fulfilled', label: 'Order fulfilled', color: STAGE_COLORS.order_fulfilled }, // delivered
];
export const FU_STAGE_KEYS = FU_STAGES.map((s) => s.key);
export const FU_DONE = 'ready_npd';
// Terminal "done" stages — out of the active/open counts (delivered orders).
export const FU_TERMINAL = ['ready_npd', 'order_fulfilled'];
// Open stage boxes (everything that isn't a terminal/done state).
export const FU_OPEN_STAGES = FU_STAGES.filter((s) => !FU_TERMINAL.includes(s.key));
// Tracker-only stages that have no AJKO pipeline equivalent — once a human sets
// one on an AJKO item, the AJKO sync must NOT revert it.
export const FU_TRACKER_ONLY = ['pk_order', 'on_hold', 'customer_cancelled'];

// EVERY stage (the 7 pipeline + 3 tracker-only), in display order — used wherever
// all stages must be selectable (e.g. the Take-action "Update stage" selector).
export const FU_ALL_STAGES = [
  ...FU_STAGES,
  { key: 'pk_order', label: 'PK order', color: STAGE_COLORS.pk_order },
  { key: 'on_hold', label: 'On hold', color: STAGE_COLORS.on_hold },
  { key: 'customer_cancelled', label: 'Customer cancelled', color: STAGE_COLORS.customer_cancelled },
];
// Every possible stage shown as a count box at the top.
export const FU_BOX_STAGES = FU_ALL_STAGES;

export function fuStage(key) {
  // Resolve against ALL 10 stages (incl. PK order / On hold / Customer cancelled)
  // so a tracker-only stage renders with its own label + colour, not a default.
  return FU_ALL_STAGES.find((s) => s.key === key) || FU_STAGES[0];
}

// Where a non-AJKO order was processed.
export const FU_CHANNELS = ['WhatsApp', 'Direct', 'Owner', 'Other'];
// The only actions that can be logged. "Added note" is the pure-note action
// (replaces the old separate add-note button); its result IS the note. "Visited"
// was removed.
export const FU_ACTIONS = ['Called', 'Messaged', 'Checked Jewelkam', 'Asked Jaskirat', 'Asked Gurlal Singh', 'Added note'];

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function letterAt(i) { return LETTERS[i] || `#${i + 1}`; }

// Firestore doc ids can't contain "/". The raw number is kept in a field.
export function jewelCamId(num) {
  return String(num || '').trim().replace(/\//g, '-');
}

// Millis from a Firestore Timestamp / Date / number / date-string (null-safe).
function ms(t) {
  const d = toDate(t);
  return d ? d.getTime() : null;
}

// The business day boundary is Asia/Kolkata (IST), NOT the device timezone and
// NOT UTC — so "today's calls" / "checked today" reset at local midnight IST and
// agree with the WhatsApp report (functions/report.js uses the same IST day).
// istYMD → "YYYY-MM-DD" for the IST calendar day of an instant.
export function istYMD(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}
// IST calendar-day index (days since epoch) — for day-difference math (due date).
export function istDayIndex(ms) {
  return Math.floor(Date.parse(`${istYMD(new Date(ms))}T00:00:00Z`) / 86400000);
}

export function isToday(value) {
  const d = toDate(value);
  if (!d) return false;
  return istYMD(d) === istYMD(new Date());
}

// YYYY-MM-DD for the IST calendar day — used to stamp/expire "added to today"
// so a manual add only counts for its own IST day.
export function localYMD(d = new Date()) {
  return istYMD(d);
}

// ---- Derivations ---------------------------------------------------------
// An order is complete only when EVERY item is terminal (Ready NPD / Order
// fulfilled). Those drop out of the active/open views.
export function deriveStatus(items) {
  const list = items || [];
  return list.length && list.every((it) => FU_TERMINAL.includes(it.stage)) ? 'complete' : 'open';
}

function earliestDue(items) {
  const ds = (items || []).map((it) => it.dueDate).filter((x) => typeof x === 'number');
  return ds.length ? Math.min(...ds) : null;
}

// Representative stage → drives the card colour, strip and stage boxes. The
// least-advanced OPEN stage; if the order is fully done, the least-advanced of
// its terminal stages (so a delivered order reads "Order fulfilled" / NPD).
export function repStageOf(items) {
  const list = items || [];
  const open = list.filter((it) => !FU_TERMINAL.includes(it.stage));
  const pool = open.length ? open : list;
  if (!pool.length) return 'new_order';
  return pool.reduce((lo, it) => (
    FU_STAGE_KEYS.indexOf(it.stage) < FU_STAGE_KEYS.indexOf(lo) ? it.stage : lo
  ), pool[0].stage);
}

// True when a task's due date is today (IST) or already past — same IST day
// boundary as the today's-calls / checked-today counts.
export function taskDueSoon(dueMs) {
  if (typeof dueMs !== 'number') return false;
  return istDayIndex(dueMs) <= istDayIndex(Date.now());
}

// A history entry is a real TAKE ACTION (source 'action', or a legacy untagged
// action). AJKO/karigar stage syncs and deletes carry a source and never count.
function isActionEntry(h) {
  return h.source === 'action' || (!h.source && h.action);
}

// "Checked today" for an order. Based purely on whether an action was LOGGED
// TODAY — independent of the stage the action moved the order to (Ready NPD /
// fulfilled actions still count). Single-item: any action today. Multi-item:
// every active item must have been actioned today (rule 5).
function checkedTodayFor(f, activeItems) {
  const items = activeItems || [];
  if (!items.length) return false;
  const todays = (f.history || []).filter((h) => isToday(h.timestamp) && isActionEntry(h));
  if (!todays.length) return false;
  if (items.length === 1) return true; // one item → any action today is enough
  const actionedLetters = new Set(todays.map((h) => h.itemLetter).filter(Boolean));
  return items.every((it) => actionedLetters.has(it.letter));
}

// "Handled today" (Part A — the foolproof daily-list rule). Dated today, ONE of:
//  (a) the stage ADVANCED FORWARD (a later stage in FU_STAGE_KEYS), OR
//  (b) a task was CREATED, COMPLETED, or UPDATED today.
// A bare check/call, a backward move alone, or an untouched OLD task do NOT count.
function handledTodayFor(f) {
  const forward = (f.history || []).some((h) => {
    if (!isToday(h.timestamp)) return false;
    const fi = FU_STAGE_KEYS.indexOf(h.fromStage);
    const ti = FU_STAGE_KEYS.indexOf(h.toStage);
    return fi >= 0 && ti >= 0 && ti > fi; // moved later in the pipeline
  });
  if (forward) return true;
  return (f.tasks || []).some((t) => isToday(t.createdAt)
    || (t.done && isToday(t.doneAt))
    || (t.taskHistory || []).some((e) => isToday(e.at)));
}

// Decorate a raw followup doc for display. New fields (tasks/nickname/urgent)
// are read defensively so existing docs that predate them still render.
export function decorateFollowup(f) {
  const items = f.items || [];
  // A deleted/removed item is kept for history but excluded from all active
  // counts/derivations. An order with NO active items drops out of the board.
  const activeItems = items.filter((it) => !it.removed && !it.deleted);
  const removed = items.length > 0 && activeItems.length === 0;
  const status = deriveStatus(activeItems);
  // "Closed" = every active item is done or cancelled (fulfilled / Ready NPD /
  // customer cancelled). Such orders aren't being worked, so they must not show
  // "overdue" or dominate the nearest-due sort. (Cancelled is tracker-only, so
  // status stays 'open' for it — hence the explicit stage check.)
  const closed = activeItems.length > 0
    && activeItems.every((it) => FU_TERMINAL.includes(it.stage) || it.stage === 'customer_cancelled');
  // Most-recent history entry (for the card's "last action" summary).
  const lastEntry = (f.history || []).reduce(
    (best, h) => (!best || (h.timestamp || 0) > (best.timestamp || 0) ? h : best), null,
  );
  // Per-item notes. New per-item notes live in f.itemNotes (keyed by letter).
  // A legacy ORDER-level note (f.note) is surfaced under the FIRST active item so
  // nothing is lost; an explicit per-item note for that letter overrides it.
  const firstActiveLetter = (activeItems[0] || items[0] || {}).letter || 'A';
  const notesByLetter = {};
  if (f.note) {
    notesByLetter[firstActiveLetter] = {
      text: f.note, byName: f.noteBy || '', at: f.noteAt || null,
      editedBy: f.noteEditedBy || '', editedAt: f.noteEditedAt || null, legacy: true,
    };
  }
  Object.entries(f.itemNotes || {}).forEach(([letter, n]) => {
    if (n && String(n.text || '').trim()) notesByLetter[letter] = { ...n, legacy: false };
  });
  // Tasks resolve their item: a legacy task with no itemLetter → the first item.
  const itemNameByLetter = {};
  items.forEach((it) => { itemNameByLetter[it.letter] = it.name || ''; });
  const tasksDecorated = (f.tasks || []).map((t) => {
    const letter = t.itemLetter || firstActiveLetter;
    return { ...t, itemLetter: letter, itemName: itemNameByLetter[letter] || '' };
  });
  const repStage = repStageOf(activeItems);
  const openTasks = tasksDecorated.filter((t) => !t.done);
  // Part A rollups (daily-list "foolproof" logic):
  const parked = repStage === 'on_hold' || repStage === 'pk_order'; // on hold / PK
  const handledToday = handledTodayFor(f);
  const todayIdx = istDayIndex(Date.now());
  // Every open next-step scheduled for a FUTURE day → genuinely scheduled, rest it.
  const allTasksFuture = openTasks.length > 0
    && openTasks.every((t) => typeof t.dueDate === 'number' && istDayIndex(t.dueDate) > todayIdx);
  const atRest = parked || allTasksFuture; // drops OFF the daily list while true
  // At risk of slipping = no forward move / task action today AND no active task.
  const atRisk = !handledToday && openTasks.length === 0 && !parked;
  return {
    ...f,
    items,
    activeItems,
    removed,
    status,
    closed,
    note: f.note || '',
    firstActiveLetter,
    notesByLetter,
    lastEntry,
    repStage,
    parked,
    handledToday,
    atRest,
    atRisk,
    dueMs: earliestDue(activeItems),
    // "Checked today" = a real TAKE ACTION was logged today (via the button),
    // derived from the PERSISTED history so it survives restarts. An action that
    // moved an item to Ready NPD / fulfilled is STILL an action and still counts
    // — the ending stage never suppresses the check. AJKO/karigar stage syncs and
    // deletes carry a source and never count. Single-item: any action today.
    // Multi-item: every active item must have been actioned today (rule 5).
    checkedToday: checkedTodayFor(f, activeItems),
    tasks: tasksDecorated,
    openTasks,
    attention: status !== 'complete' && !removed && openTasks.some((t) => taskDueSoon(t.dueDate)),
    nickname: f.nickname || '',
    urgent: !!f.urgent,
  };
}

// DERIVED (never stored): why an OPEN order belongs in "Today", or null if it
// doesn't. Qualifies when URGENT (the manual mechanism — marking urgent puts it
// on today's list), overdue, due today, or due within the next 3 days.
// Completed/cancelled/removed orders never qualify. Returns { reason, tone } for
// the pill tag.
// The critical due window, in IST calendar days (so each boundary flips at IST
// midnight, consistent with the checked-today boundary): overdue by UP TO 10
// days, due today, or due within the next 3 days. Returns null outside it.
export const OVERDUE_WINDOW_DAYS = 10; // show overdue orders up to this many days late
export const DUE_SOON_WINDOW_DAYS = 3; // show orders due within this many days ahead
const CRIT_RANK = { overdue: 0, due_today: 1, due_soon: 2 }; // most-urgent first

// Classify ONE due date against the critical window.
function dueKindOf(dueMs, now = new Date()) {
  if (typeof dueMs !== 'number') return null;
  const diff = istDayIndex(dueMs) - istDayIndex((now instanceof Date ? now : new Date(now)).getTime());
  if (diff < 0) return diff >= -OVERDUE_WINDOW_DAYS ? 'overdue' : null; // overdue capped at 10 days
  if (diff === 0) return 'due_today';
  if (diff <= DUE_SOON_WINDOW_DAYS) return 'due_soon';
  return null;
}

// Order-level critical kind. An order qualifies if ANY active item falls in the
// window, and it is segmented by its MOST-URGENT in-window item — so one
// far-overdue piece can no longer veto the order's newer, in-window pieces.
// Fallback: an object with just { dueMs } (e.g. the STCH PDF's per-item call) is
// classified on that single value, so item-level callers are unchanged.
export function criticalDueKind(f, now = new Date()) {
  if (!f || f.closed || f.removed) return null;
  const items = f.activeItems;
  if (Array.isArray(items) && items.length) {
    let best = null;
    items.forEach((it) => {
      const k = dueKindOf(it.dueDate, now);
      if (k && (best === null || CRIT_RANK[k] < CRIT_RANK[best])) best = k;
    });
    return best;
  }
  return dueKindOf(f.dueMs, now);
}

// The due date that PLACES the order in its segment = the earliest (most urgent)
// in-window item's due. Used only for the "Due in Nd" pill. Display + sort keep
// using f.dueMs (earliest overall), so the shown due date is unchanged.
export function criticalDueMs(f, now = new Date()) {
  const items = f && f.activeItems;
  const pool = (Array.isArray(items) && items.length) ? items.map((it) => it.dueDate) : [f && f.dueMs];
  const inWin = pool.filter((d) => dueKindOf(d, now));
  return inWin.length ? Math.min(...inWin) : null;
}

// Which daily-list segments an OPEN order belongs to: any of overdue / due_today
// / due_soon (the critical window) PLUS urgent. [] = not in the daily list.
export function criticalSegments(f, now = new Date()) {
  const segs = [];
  const dk = criticalDueKind(f, now);
  if (dk) segs.push(dk);
  if (f && f.urgent && !f.closed && !f.removed) segs.push('urgent');
  return segs;
}

// Single display pill for a daily-list card — most-critical reason first.
export function todayReason(f, now = new Date()) {
  const segs = criticalSegments(f, now);
  if (!segs.length) return null;
  if (segs.includes('overdue')) return { reason: 'Overdue', tone: 'overdue' };
  if (segs.includes('due_today')) return { reason: 'Due today', tone: 'today' };
  if (segs.includes('due_soon')) {
    const cd = criticalDueMs(f, now); // the in-window item's due, not the oldest
    const diff = istDayIndex(typeof cd === 'number' ? cd : f.dueMs) - istDayIndex((now instanceof Date ? now : new Date(now)).getTime());
    return { reason: `Due in ${diff}d`, tone: 'soon' };
  }
  return { reason: '⭐ Urgent', tone: 'urgent' };
}

// ---- Mapping an AJKO order → a follow-up item ----------------------------
// An order that exists in AJKO has at least been team-processed, so AJKO "New"
// maps to Team processed; only MANUAL (non-AJKO) items start at "New order".
const AJKO_TO_FU = {
  new: 'team_processed',
  newedited: 'team_processed',
  inprogress: 'vendor_processed',
  ready: 'vendor_ready',
  handedover: 'shop_ready',
  ready_npd: 'ready_npd',
  order_fulfilled: 'order_fulfilled',
};
// Returns the follow-up stage for an AJKO order stage, or null if unknown — so
// the sync NEVER silently rewrites an item to a default (e.g. Team processed).
export function mapOrderStage(orderStage) {
  return AJKO_TO_FU[orderStage] || null;
}

// Reverse: follow-up stage → AJKO order pipeline stage (for two-way sync).
const FU_TO_AJKO = {
  new_order: 'new',
  team_processed: 'new',
  vendor_processed: 'inprogress',
  vendor_ready: 'ready',
  shop_ready: 'handedover',
  ready_npd: 'ready_npd',
  order_fulfilled: 'order_fulfilled',
};

// Push a follow-up stage change back onto the real AJKO order (full two-way
// sync), recording a proper stageHistory entry just like the Orders screen
// does. Best-effort; a failure never blocks the follow-up log.
export async function pushStageToOrder(orderId, fuStageKey, actor) {
  if (!orderId) return;
  const oref = doc(db, 'orders', orderId);
  const snap = await getDoc(oref);
  if (!snap.exists()) return;
  const data = snap.data();
  const who = {
    by: actor?.code || actor?.name || 'system',
    byName: actor?.name || '',
    byId: actor?.id || '',
  };

  // Tracker-only status (On hold / PK order / Customer cancelled). These are NOT
  // on the linear pipeline, so we never move order.stage — the order keeps its
  // real pipeline position so work resumes where it left off. Instead we mirror
  // the status into a separate `trackerStatus` field that the vendor view reads
  // (On hold / Customer cancelled shown; PK hidden). Admin/team keep full view.
  if (FU_TRACKER_ONLY.includes(fuStageKey)) {
    if (data.trackerStatus === fuStageKey) return; // already flagged
    await updateDoc(oref, {
      trackerStatus: fuStageKey,
      stageHistory: arrayUnion({
        stage: data.stage, // pipeline stage is unchanged
        fromStage: data.stage,
        direction: 'status',
        trackerStatus: fuStageKey,
        ...who,
        at: Date.now(),
        trackerLogged: true,
      }),
    });
    return;
  }

  // Normal pipeline move. Lifting any prior tracker-only status (On hold / PK /
  // Cancelled) clears the flag so the vendor view returns to the live stage.
  const toStage = FU_TO_AJKO[fuStageKey];
  if (!toStage) return;
  const fromStage = data.stage;
  const hadStatus = !!data.trackerStatus;
  if (fromStage === toStage) {
    if (hadStatus) await updateDoc(oref, { trackerStatus: deleteField() });
    return; // already there — just drop any stale status
  }
  const fi = STAGE_ORDER.indexOf(fromStage);
  const ti = STAGE_ORDER.indexOf(toStage);
  const direction = ti < fi ? 'back' : 'forward';
  await updateDoc(oref, {
    stage: toStage,
    ...(hadStatus ? { trackerStatus: deleteField() } : {}),
    stageHistory: arrayUnion({
      stage: toStage,
      fromStage,
      direction,
      by: who.by,
      byName: who.byName,
      byId: who.byId,
      at: Date.now(),
      // This move is ALREADY recorded in the tracker's own history (a Take-action
      // logged it here). The AJKO→tracker reconcile skips logging a mirror entry
      // for trackerLogged moves, so the action is never duplicated.
      trackerLogged: true,
    }),
  });
}

function orderToItem(order, letter, supplierCode) {
  return {
    letter,
    name: order.itemName || '—',
    stage: mapOrderStage(order.stage) || 'team_processed', // REAL stage mapped from the AJKO order
    channel: 'AJKO',
    supplierCode: supplierCode || '',
    metal: order.metal || '',
    source: 'ajko',
    orderId: order.id,
    appOrderNo: order.appOrderNo || '',
    dueDate: ms(order.dueDate),
    lastCheckedDate: null,
  };
}

// ---- Auto-open AJKO orders (Decision: auto-write all on load) -------------
// Mirrors every OPEN AJKO order (non-draft, not yet handed over) into
// `orderFollowups`, grouped by Jewel Cam number (= storeOrderNo). It NEVER
// touches the source orders, and NEVER overwrites an existing follow-up item's
// stage or history — it only creates missing docs and appends missing items.
// Idempotent: returns the number of docs written (0 when nothing to do).
// `syncedIds` is a Set of order ids already mirrored THIS session — it guards
// the window between a successful write and the snapshot catching up, so a
// re-run never double-creates a doc or double-appends an item.
// Reconcile ONE group's items against the live AJKO orders. Pure given its
// inputs — returns { items, histEntries, changed, addedOrderIds }. Used both to
// PROBE (on the snapshot, to decide if a write is needed) and INSIDE the
// transaction (on the FRESH items, so nothing is reverted from a stale base).
function reconcileGroupItems(baseItems, g, ctx) {
  const {
    ordersById, allOrderIds, supplierCodeOf, canMarkRemoved, seen,
  } = ctx;
  const base = baseItems || [];
  const have = new Set(base.filter((it) => it.source === 'ajko' && it.orderId).map((it) => it.orderId));
  let changed = false;
  const histEntries = []; // record karigar-driven stage moves (item 8)
  const addedOrderIds = [];
  // (a) Keep each AJKO item's stage in sync with its order's REAL (mapped) stage.
  //     A change here means the karigar moved it in the pipeline — log it.
  let items = base.map((it) => {
    if (it.source === 'ajko' && it.orderId) {
      // Orphaned — the AJKO order was DELETED. Mark removed (keep history),
      // never hard-delete. Admin-only (full order visibility required).
      if (canMarkRemoved && !it.removed && !it.deleted && !allOrderIds.has(it.orderId)) {
        changed = true;
        histEntries.push({
          by: 'System', byName: '', byId: '',
          action: 'Removed', result: `${it.appOrderNo || `item ${it.letter}`} was deleted in AJKO — card kept, history preserved.`,
          stageChange: null, itemLetter: it.letter, source: 'ajko-delete', timestamp: Date.now(),
        });
        return { ...it, removed: true, removedAt: Date.now() };
      }
      const o = ordersById[it.orderId];
      // Orphaned by a NUMBER CHANGE — the order still exists but its Jewel Cam
      // number changed, so it now belongs to a DIFFERENT card. Remove the stale
      // item from THIS (old) card so the order lives in exactly one card.
      if (canMarkRemoved && o && !it.removed && !it.deleted) {
        const curId = jewelCamId(String(o.storeOrderNo || '').trim());
        if (curId && curId !== g.id) {
          changed = true;
          histEntries.push({
            by: 'System', byName: '', byId: '',
            action: 'Removed', result: `${it.appOrderNo || `item ${it.letter}`} moved to Jewel Cam ${o.storeOrderNo} — removed from this (old) card.`,
            stageChange: null, itemLetter: it.letter, source: 'ajko-delete', timestamp: Date.now(),
          });
          return { ...it, removed: true, removedAt: Date.now() };
        }
      }
      if (o && !it.removed && !it.deleted) {
        // Item 2: mirror EVERY AJKO change into the tracker item — stage, item
        // name, supplier/channel code, due date, AO number. EXCEPT a tracker-only
        // stage (e.g. Order fulfilled) a human set — keep it.
        const mapped = mapOrderStage(o.stage);
        // Keep the item's stage if it's tracker-only, TERMINAL (a human marked it
        // Ready NPD / Order fulfilled — the sync must never drag it backwards),
        // or the order stage is unknown. This stops the fulfilled↔vendor-ready
        // ping-pong where the AJKO order and the tracker fight each other.
        const nextStage = (!mapped || FU_TRACKER_ONLY.includes(it.stage) || FU_TERMINAL.includes(it.stage))
          ? it.stage : mapped;
        const nm = o.itemName || '—';
        const sc = supplierCodeOf(o.channelId);
        const due = ms(o.dueDate);
        const ao = o.appOrderNo || '';
        const mt = o.metal || '';
        if (it.stage !== nextStage || it.name !== nm || it.supplierCode !== sc || it.dueDate !== due || it.appOrderNo !== ao || (it.metal || '') !== mt) {
          changed = true;
          if (it.stage !== nextStage) { // a stage move — mirror it; log ONLY genuine order-side moves
            const last = (o.stageHistory || []).slice(-1)[0] || {};
            // A move already recorded in the tracker history — a Take-action
            // (pushStageToOrder) OR an Orders-screen Ready-NPD/Fulfilled that
            // markItem* logged — carries trackerLogged on its AJKO stageHistory
            // entry, so we skip the mirror here (no duplicate). Only a genuine,
            // not-yet-logged Orders-screen move gets a sync history line.
            // Idempotent: the entry's timestamp = the source move's `at`, so a
            // repeat reconcile of the same move can't append a second copy.
            if (!last.trackerLogged) {
              histEntries.push({
                by: last.by || 'Karigar', byName: last.byName || '', byId: last.byId || '',
                action: 'Stage updated', result: `${fuStage(it.stage).label} → ${fuStage(nextStage).label}`,
                stageChange: `${it.letter} → ${fuStage(nextStage).label}`, itemLetter: it.letter,
                fromStage: it.stage, toStage: nextStage,
                source: 'ajko-sync', timestamp: ms(last.at) || Date.now(),
              });
            }
          }
          return { ...it, stage: nextStage, name: nm, supplierCode: sc, dueDate: due, appOrderNo: ao, metal: mt };
        }
      }
    }
    return it;
  });
  // (b) Add each AJKO order not yet represented. It only COMPLETES an empty
  //     auto-opened SERIES placeholder (a bare range-opened number). It never
  //     merges into a manual/WhatsApp item — per item 3 the system makes NO
  //     automatic decision about duplicates: the AJKO item is appended and
  //     coexists under the same Jewel Cam number; the user deletes the duplicate.
  const byCreated = (a, b) => (ms(a.createdAt) || 0) - (ms(b.createdAt) || 0);
  const missing = g.orders.filter((o) => !have.has(o.id) && !seen.has(o.id)).sort(byCreated);
  for (const o of missing) {
    const stubIdx = items.findIndex((it) => it.source === 'series' && !it.orderId);
    if (stubIdx >= 0) {
      const odue = ms(o.dueDate);
      items = items.map((it, i) => (i === stubIdx ? {
        ...it,
        name: o.itemName || '—',
        stage: mapOrderStage(o.stage) || 'team_processed',
        channel: 'AJKO',
        supplierCode: supplierCodeOf(o.channelId) || '',
        metal: o.metal || '',
        source: 'ajko',
        orderId: o.id,
        appOrderNo: o.appOrderNo || '',
        dueDate: odue != null ? odue : it.dueDate,
      } : it));
    } else {
      items = [...items, orderToItem(o, letterAt(items.length), supplierCodeOf(o.channelId))];
    }
    changed = true;
    addedOrderIds.push(o.id);
  }
  return {
    items, histEntries, changed, addedOrderIds,
  };
}

export async function ensureAjkoFollowups(orders, existingMap, supplierCodeOf, syncedIds, defaultAssignee, canMarkRemoved) {
  const seen = syncedIds || new Set();
  const da = defaultAssignee || {};
  const ordersById = {};
  // EVERY order id (incl. drafts) — an AJKO item whose orderId is missing here
  // means the order was truly DELETED (not just a draft or out of this view).
  const allOrderIds = new Set((orders || []).map((o) => o.id));
  const groups = {};
  for (const o of orders || []) {
    if (o.isDraft) continue; // drafts aren't real orders yet
    ordersById[o.id] = o;
    const num = String(o.storeOrderNo || '').trim();
    if (!num) continue; // can't group without a Jewel Cam number
    const id = jewelCamId(num);
    (groups[id] = groups[id] || { id, num, orders: [] }).orders.push(o);
  }
  const ctx = {
    ordersById, allOrderIds, supplierCodeOf, canMarkRemoved, seen,
  };

  // Also VISIT existing cards that hold active AJKO items but have no CURRENT
  // order grouped under them — e.g. the order's Jewel Cam number changed (or it
  // was deleted), leaving a stale item on the OLD card. Without this, that card
  // is never reconciled and the orphan lingers (the order appears in two cards).
  // Add a synthetic empty group so the loop cleans it. Admin sessions only
  // (canMarkRemoved) do structural removals.
  if (canMarkRemoved) {
    Object.keys(existingMap || {}).forEach((id) => {
      if (id === FU_CONFIG_ID || groups[id]) return;
      const ex = existingMap[id];
      if (!ex || ex.tombstone) return;
      const hasActiveAjko = (ex.items || []).some((it) => it.source === 'ajko' && it.orderId && !it.removed && !it.deleted);
      if (hasActiveAjko) groups[id] = { id, num: ex.jewelCamNumber || id, orders: [] };
    });
  }

  const createCandidates = []; // groups that look NEW in the (possibly stale) snapshot
  const changedGroups = []; // existing docs that need a reconciling transaction
  const willMark = []; // order ids to record as synced, only after commit succeeds
  for (const g of Object.values(groups)) {
    const byCreated = (a, b) => (ms(a.createdAt) || 0) - (ms(b.createdAt) || 0);
    const existing = existingMap[g.id];
    if (!existing) {
      const pending = g.orders.filter((o) => !seen.has(o.id)).sort(byCreated);
      if (pending.length) createCandidates.push({ g, pending });
    } else if (reconcileGroupItems(existing.items || [], g, ctx).changed) {
      // Probe on the snapshot only decides WHETHER to write; the real reconcile
      // runs on fresh data inside the transaction below.
      changedGroups.push(g);
    }
  }

  let writes = 0;
  // 1) "New" docs — but VERIFY absence INSIDE a transaction before writing. The
  //    client snapshot (existingMap) can be empty/stale on load (the followups
  //    subscription may not have arrived yet), and a blind b.set() here would
  //    OVERWRITE an existing doc — wiping its urgent flag, history and items.
  //    So we only create when the doc is truly absent server-side; if it already
  //    exists we leave it untouched (the reconcile path handles it on the next
  //    run, once the snapshot is correct).
  for (const { g, pending } of createCandidates) {
    // eslint-disable-next-line no-await-in-loop
    const created = await runTransaction(db, async (tx) => {
      const ref = doc(db, 'orderFollowups', g.id);
      const snap = await tx.get(ref);
      if (snap.exists()) return []; // already exists — NEVER overwrite
      const items = pending.map((o, i) => orderToItem(o, letterAt(i), supplierCodeOf(o.channelId)));
      tx.set(ref, {
        jewelCamNumber: g.num,
        items,
        dueDate: earliestDue(items),
        assignee: da.name || DEFAULT_ASSIGNEE_NAME,
        assigneeId: da.id || '',
        history: [],
        createdBy: 'System', createdByName: 'System (auto-opened from AJKO)',
        lastCheckedDate: null,
        status: deriveStatus(items),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return pending.map((o) => o.id);
    });
    created.forEach((oid) => willMark.push(oid));
    if (created.length) writes += 1;
  }
  // 2) Reconcile each changed existing doc in a TRANSACTION: re-read fresh so we
  //    never revert items/lastCheckedDate from a stale base, and append sync
  //    history with arrayUnion so we never clobber a concurrent Take-action entry.
  for (const g of changedGroups) {
    // eslint-disable-next-line no-await-in-loop
    const added = await runTransaction(db, async (tx) => {
      const ref = doc(db, 'orderFollowups', g.id);
      const snap = await tx.get(ref);
      if (!snap.exists()) return [];
      const r = reconcileGroupItems(snap.data().items || [], g, ctx);
      if (!r.changed) return []; // another writer already reconciled it
      const update = {
        items: r.items,
        dueDate: earliestDue(r.items),
        status: deriveStatus(r.items),
        updatedAt: serverTimestamp(),
      };
      if (r.histEntries.length) update.history = arrayUnion(...r.histEntries);
      tx.update(ref, update);
      return r.addedOrderIds;
    });
    added.forEach((oid) => willMark.push(oid));
    writes += 1;
  }

  willMark.forEach((oid) => seen.add(oid));
  return writes;
}

// Count of OPEN AJKO orders not yet represented in any follow-up doc. With
// auto-open this is normally 0; it only shows a backlog mid-sync or on error.
export function unopenedAjkoCount(orders, followups) {
  const have = new Set();
  (followups || []).forEach((f) => (f.items || []).forEach((it) => {
    if (it.source === 'ajko' && it.orderId) have.add(it.orderId);
  }));
  return (orders || []).filter((o) => !o.isDraft
    && String(o.storeOrderNo || '').trim() && !have.has(o.id)).length;
}

// ---- Manual (non-AJKO) order ---------------------------------------------
// Adds an item to the Jewel Cam order's follow-up doc (creating it if the
// number is new). Every order open in Jewel Cam can live here.
export async function addManualItem({
  jewelCamNumber, itemName, dueDate, stage, channel, supplierCode, metal, nickname, assignee, actor,
}) {
  const num = String(jewelCamNumber || '').trim();
  if (!num) throw new Error('Jewel Cam order number is required.');
  if (!dueDate) throw new Error('Due date is required.');
  // Item name is OPTIONAL — only the number + due date are required.
  const st = stage || 'new_order';
  // Supplier + where-processed are only meaningful (and required) once the order
  // is past New order — a New order hasn't been processed anywhere yet.
  if (st !== 'new_order') {
    if (!supplierCode || !supplierCode.trim()) throw new Error('Supplier code is required for this stage.');
    if (!channel || !channel.trim()) throw new Error('Where processed is required for this stage.');
  }
  const id = jewelCamId(num);
  const ref = doc(db, 'orderFollowups', id);
  const dueMs = new Date(dueDate).getTime();
  const da = assignee || {};
  const newItem = (letter) => ({
    letter,
    name: (itemName || '').trim(),
    stage: st,
    channel: st === 'new_order' ? '' : (channel || 'Other'),
    supplierCode: st === 'new_order' ? '' : (supplierCode || ''),
    metal: metal || '',
    source: 'manual',
    orderId: null,
    appOrderNo: '',
    dueDate: dueMs,
    lastCheckedDate: null,
  });

  const snap = await getDoc(ref);
  if (snap.exists()) {
    const base = snap.data().items || [];
    const items = [...base, newItem(letterAt(base.length))];
    const ds = items.map((it) => it.dueDate).filter((x) => typeof x === 'number');
    const patch = {
      items,
      dueDate: ds.length ? Math.min(...ds) : null,
      status: deriveStatus(items),
      updatedAt: serverTimestamp(),
    };
    if (nickname && nickname.trim() && !snap.data().nickname) patch.nickname = nickname.trim();
    await updateDoc(ref, patch);
  } else {
    const items = [newItem('A')];
    await setDoc(ref, {
      jewelCamNumber: num,
      items,
      dueDate: dueMs,
      nickname: (nickname || '').trim(),
      assignee: da.name || DEFAULT_ASSIGNEE_NAME,
      assigneeId: da.id || '',
      history: [],
      createdBy: actor?.code || actor?.name || 'System',
      createdByName: actor?.name || 'System',
      lastCheckedDate: null,
      status: deriveStatus(items),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  return id;
}

// ---- Log an action -------------------------------------------------------
// Appends a history entry, optionally updates one item's stage, and refreshes
// lastCheckedDate (order-level + every item). Read-modify-write for safety.
export async function logAction(followupId, {
  action, result, itemLetter, newStage, task, itemPatch,
}, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  let orderSync = null; // AJKO order to move in lock-step (two-way sync)

  // Write items + history INSIDE a transaction that re-reads the doc, so the
  // item array is rebuilt from the CURRENT (never a stale) base and the history
  // is appended with arrayUnion — the concurrent AJKO→tracker sync can no longer
  // overwrite this entry, and we never revert items/lastCheckedDate.
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Follow-up not found.');
    const data = snap.data();
    orderSync = null;
    let stageChange = null;
    let fromStage = null; let toStage = null; // captured before→after (keys)
    const itemName = ((data.items || []).find((it) => it.letter === itemLetter) || {}).name || '';
    // Per-item: only the acted item's last-checked is refreshed, so an order is
    // "checked today" only once EVERY item has had an action logged today.
    const items = (data.items || []).map((it) => {
      if (it.letter !== itemLetter) return it;
      const patch = { ...it, lastCheckedDate: now };
      if (newStage && it.stage !== newStage) {
        patch.stage = newStage;
        fromStage = it.stage; toStage = newStage; // BEFORE → AFTER
        stageChange = `${it.letter} → ${fuStage(newStage).label}`;
        if (it.source === 'ajko' && it.orderId) orderSync = { orderId: it.orderId, stage: newStage };
      }
      // Details supplied when moving a New-order item into a processed stage
      // (due date, where processed, supplier code) — fills the item.
      if (itemPatch) {
        if (typeof itemPatch.dueDate === 'number') patch.dueDate = itemPatch.dueDate;
        if (itemPatch.channel) patch.channel = itemPatch.channel;
        if (itemPatch.supplierCode) patch.supplierCode = itemPatch.supplierCode;
      }
      return patch;
    });

    // Optional follow-up task raised from this action (short note + resurface date).
    let taskNote = null;
    let newTask = null;
    if (task && task.note && task.note.trim()) {
      taskNote = task.note.trim();
      // Same shape as addTask so a task raised here is a first-class assigned
      // task: tied to the acted item, assignee defaults to the creator, carries
      // its own taskHistory. (Previously these were unassigned.)
      const asgId = task.assigneeId || actor?.id || '';
      const asgName = task.assigneeName || actor?.name || '';
      const selfAssigned = asgId === (actor?.id || '');
      newTask = {
        id: `${now}_${Math.random().toString(36).slice(2, 7)}`,
        note: taskNote,
        itemLetter: itemLetter || null,
        dueDate: task.dueDate ? new Date(task.dueDate).getTime() : null,
        done: false,
        doneAt: null,
        doneBy: '',
        doneById: '',
        createdAt: now,
        by: actor?.code || actor?.name || 'system',
        byName: actor?.name || '',
        byId: actor?.id || '',
        assigneeId: asgId,
        assigneeName: asgName,
        taskHistory: [
          taskHistEntry('created', actor, taskNote),
          ...(selfAssigned ? [] : [taskHistEntry('assigned', actor, `to ${asgName}`)]),
        ],
      };
    }

    const entry = {
      by: actor?.code || actor?.name || 'system',
      byName: actor?.name || '',
      byId: actor?.id || '',
      action: action || '',
      result: result || '',
      stageChange,
      fromStage,
      toStage,
      itemName,
      task: taskNote,
      itemLetter: itemLetter || null,
      source: 'action', // a real Take action — this is what marks "checked today"
      timestamp: now,
    };

    const update = {
      items,
      history: arrayUnion(entry), // atomic append — never clobbered by the sync
      dueDate: earliestDue(items),
      lastCheckedDate: now,
      status: deriveStatus(items),
      updatedAt: serverTimestamp(),
    };
    if (newTask) update.tasks = arrayUnion(newTask);
    tx.update(ref, update);
  });

  // Two-way sync: move the real AJKO order AFTER the action is durably logged.
  // The auto-sync it may trigger now only appends (arrayUnion) and re-reads
  // fresh, so it can never drop this action entry.
  if (orderSync) {
    try { await pushStageToOrder(orderSync.orderId, orderSync.stage, actor); }
    catch (e) { console.error('Follow-up → order stage sync failed', e); }
  }
}

// Bulk stage change — move several orders to one stage at once. Reuses logAction
// per active item, so each change is the SAME safe transactional write (arrayUnion
// history, no stale-overwrite, AJKO order pushed for non-tracker-only stages) and
// is logged with the actor + before→after. Items already at the target are
// skipped. Returns { ordersChanged, itemsChanged }.
export async function bulkChangeStage(followups, targetStage, actor) {
  let ordersChanged = 0;
  let itemsChanged = 0;
  for (const f of followups || []) {
    let any = false;
    for (const it of (f.activeItems || [])) {
      if (it.stage === targetStage) continue;
      // eslint-disable-next-line no-await-in-loop
      await logAction(f.id, {
        action: 'Bulk stage change', result: '', itemLetter: it.letter, newStage: targetStage,
      }, actor);
      itemsChanged += 1;
      any = true;
    }
    if (any) ordersChanged += 1;
  }
  return { ordersChanged, itemsChanged };
}

// ---- Assigned task system -------------------------------------------------
// Each task has a CREATOR (by*) and an ASSIGNEE (assignee*), plus an embedded
// per-task history (taskHistory[]). Permissions:
//   • only the ASSIGNEE (or an admin) can complete/reopen a task;
//   • the CREATOR (or an admin) can edit / reassign / delete it.
// Tasks live in the `tasks` array, which the AJKO sync never touches, so the
// transactional read-modify-write below is safe. Every change also appends an
// order-history entry (source:'edit' → never counts as "checked today").

// Who may VIEW + ACCESS the Tasks feature: admins + Harpreet ONLY. Harpreet's
// account name is "HRPT" (code TM-03), so match that too — not just "Harpreet".
const HARPREET_USER_ID = 'ui1e6eUzIl3vjFwRR0yS';
export function canAccessTasks(actor) {
  if (!actor) return false;
  if (actor.isAdmin || actor.role === 'admin') return true;
  if (actor.id && actor.id === HARPREET_USER_ID) return true;
  return /harpreet|hrpt/i.test(`${actor.name || ''} ${actor.code || ''}`);
}

// No lock: anyone who can access the Tasks area (admins + Harpreet) may complete
// or reopen ANY task, not only its original assignee.
export function canCompleteTask() {
  return true;
}
export function canManageTask(task, actor) {
  if (!task || !actor) return false;
  return isAdminActor(actor) || (!!actor.id && actor.id === task.byId);
}

const taskHistEntry = (action, actor, detail) => ({
  action, detail: detail || '', at: Date.now(),
  by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '',
});
const orderHistEntry = (action, result, actor, now) => ({
  by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '',
  action, result: result || '', stageChange: null, itemLetter: null, source: 'edit', timestamp: now,
});

// Create a task. Creator = actor; assignee defaults to the creator but may be any
// team/admin member. Any user can create a task for anyone.
export async function addTask(followupId, { note, dueDate, assigneeId, assigneeName, itemLetter }, actor) {
  const text = String(note || '').trim();
  if (!text) throw new Error('Enter a task.');
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  const due = dueDate ? new Date(dueDate).getTime() : null;
  const asgId = assigneeId || actor?.id || '';
  const asgName = assigneeName || actor?.name || '';
  const selfAssigned = asgId === (actor?.id || '');
  const task = {
    id: `${now}_${Math.random().toString(36).slice(2, 7)}`,
    note: text,
    itemLetter: itemLetter || null, // which item this task belongs to
    dueDate: Number.isFinite(due) ? due : null,
    done: false, doneAt: null, doneBy: '', doneById: '',
    createdAt: now,
    by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '',
    assigneeId: asgId, assigneeName: asgName,
    taskHistory: [
      taskHistEntry('created', actor, text),
      ...(selfAssigned ? [] : [taskHistEntry('assigned', actor, `to ${asgName}`)]),
    ],
  };
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Order not found.');
    tx.update(ref, {
      tasks: arrayUnion(task),
      updatedAt: serverTimestamp(),
      history: arrayUnion(orderHistEntry('Task added',
        `“${text}”${task.dueDate ? ` · due ${new Date(task.dueDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}${selfAssigned ? '' : ` · for ${asgName}`}`,
        actor, now)),
    });
  });
  return task;
}

// Complete / reopen — ONLY the assignee or an admin. Records who + when.
export async function toggleTask(followupId, taskId, done, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    let changed = null;
    const tasks = (snap.data().tasks || []).map((t) => {
      if (t.id !== taskId) return t;
      if (!canCompleteTask(t, actor)) throw new Error(`Only ${t.assigneeName || 'the assignee'} can complete this task.`);
      changed = t;
      return {
        ...t,
        done,
        doneAt: done ? now : null,
        doneBy: done ? (actor?.name || actor?.code || '') : '',
        doneById: done ? (actor?.id || '') : '',
        taskHistory: [...(t.taskHistory || []), taskHistEntry(done ? 'done' : 'reopened', actor)],
      };
    });
    if (!changed) return;
    tx.update(ref, {
      tasks,
      updatedAt: serverTimestamp(),
      history: arrayUnion(orderHistEntry(done ? 'Task done' : 'Task reopened', `“${changed.note}”`, actor, now)),
    });
  });
}

// Edit text / due date — ONLY the creator or an admin.
export async function editTask(followupId, taskId, { note, dueDate }, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    let detail = null;
    const tasks = (snap.data().tasks || []).map((t) => {
      if (t.id !== taskId) return t;
      if (!canManageTask(t, actor)) throw new Error('Only the task’s creator or an admin can edit it.');
      const changes = [];
      const patch = { ...t };
      const nextNote = note === undefined ? t.note : String(note).trim();
      if (note !== undefined && nextNote && nextNote !== t.note) { changes.push(`text → “${nextNote}”`); patch.note = nextNote; }
      if (dueDate !== undefined) {
        const nd = dueDate ? new Date(dueDate).getTime() : null;
        if (nd !== (typeof t.dueDate === 'number' ? t.dueDate : null)) {
          changes.push(`due → ${nd ? new Date(nd).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : 'none'}`);
          patch.dueDate = nd;
        }
      }
      if (!changes.length) return t; // nothing changed
      detail = changes.join('; ');
      patch.taskHistory = [...(t.taskHistory || []), taskHistEntry('edited', actor, detail)];
      return patch;
    });
    if (!detail) return;
    tx.update(ref, {
      tasks,
      updatedAt: serverTimestamp(),
      history: arrayUnion(orderHistEntry('Task edited', detail, actor, now)),
    });
  });
}

// Reassign — ONLY the creator or an admin.
export async function reassignTask(followupId, taskId, { assigneeId, assigneeName }, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    let detail = null;
    const tasks = (snap.data().tasks || []).map((t) => {
      if (t.id !== taskId) return t;
      if (!canManageTask(t, actor)) throw new Error('Only the task’s creator or an admin can reassign it.');
      if ((assigneeId || '') === (t.assigneeId || '')) return t;
      detail = `${t.assigneeName || '—'} → ${assigneeName || '—'}`;
      return {
        ...t,
        assigneeId: assigneeId || '', assigneeName: assigneeName || '',
        taskHistory: [...(t.taskHistory || []), taskHistEntry('reassigned', actor, detail)],
      };
    });
    if (!detail) return;
    tx.update(ref, {
      tasks,
      updatedAt: serverTimestamp(),
      history: arrayUnion(orderHistEntry('Task reassigned', detail, actor, now)),
    });
  });
}

// Delete — ONLY the creator or an admin. Removed from the tasks array; the order
// history keeps the record that it existed and was deleted.
export async function deleteTask(followupId, taskId, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const all = snap.data().tasks || [];
    const target = all.find((t) => t.id === taskId);
    if (!target) return;
    if (!canManageTask(target, actor)) throw new Error('Only the task’s creator or an admin can delete it.');
    tx.update(ref, {
      tasks: all.filter((t) => t.id !== taskId),
      updatedAt: serverTimestamp(),
      history: arrayUnion(orderHistEntry('Task deleted', `“${target.note}”`, actor, now)),
    });
  });
}

// Helper: is this actor an admin? (used for admin-only guards).
function isAdminActor(actor) {
  return !!(actor && (actor.isAdmin || actor.role === 'admin'));
}

// Optional manual nickname for an order — logs the actor (multi-user audit).
export async function setFollowupNickname(followupId, nickname, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Order not found.');
    const next = String(nickname || '').trim();
    const prev = String(snap.data().nickname || '').trim();
    const update = { nickname: next, updatedAt: serverTimestamp() };
    if (next !== prev) {
      update.history = arrayUnion({
        by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '',
        action: 'Nickname set',
        result: next ? `Nickname: “${next}”` : 'Nickname cleared',
        field: 'nickname', fromValue: prev, toValue: next,
        stageChange: null, itemLetter: null, source: 'edit', timestamp: now,
      });
    }
    tx.update(ref, update);
  });
}

// Urgent flag — MARKING is open to any member (optional reason captured);
// UN-MARKING is admin-only. Both write a history entry with the actor, and the
// marker name + reason are stored for display ("⭐ marked urgent by [name]").
export async function setFollowupUrgent(followupId, urgent, actor, reason) {
  if (!urgent && !isAdminActor(actor)) throw new Error('Only an admin can remove urgent.');
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  const note = String(reason || '').trim();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Order not found.');
    const update = {
      urgent: !!urgent,
      updatedAt: serverTimestamp(),
      history: arrayUnion({
        by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '',
        action: urgent ? 'Marked urgent' : 'Removed urgent',
        result: urgent && note ? note : '',
        stageChange: null, itemLetter: null, source: 'urgent', timestamp: now,
      }),
    };
    if (urgent) {
      update.urgentNote = note;
      update.urgentBy = actor?.name || actor?.code || '';
      update.urgentById = actor?.id || '';
      update.urgentAt = now;
    } else {
      update.urgentNote = null; update.urgentBy = null; update.urgentById = null; update.urgentAt = null;
    }
    tx.update(ref, update);
  });
}


// Per-order free-text "diary" note (one per order, editable). Targeted field
// update + logged. Separate from action history.
export async function setFollowupNote(followupId, note, actor) {
  const next = String(note || '').trim();
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Order not found.');
    const data = snap.data();
    const prev = String(data.note || '').trim();
    if (next === prev) return; // no change
    const whoName = actor?.name || actor?.code || '';
    const whoId = actor?.id || '';
    const isFirst = !prev; // creating a note where none existed
    const update = {
      note: next,
      updatedAt: serverTimestamp(),
      history: arrayUnion({
        by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: whoId,
        action: isFirst ? 'Note added' : (next ? 'Note edited' : 'Note cleared'),
        result: next ? `Note: “${next}”` : 'Note cleared',
        field: 'note', fromValue: prev, toValue: next,
        stageChange: null, itemLetter: null, source: 'edit', timestamp: now,
      }),
    };
    if (!next) {
      // Note cleared — drop the note metadata too.
      update.note = '';
      update.noteBy = null; update.noteById = null; update.noteAt = null;
      update.noteEditedBy = null; update.noteEditedById = null; update.noteEditedAt = null;
    } else if (isFirst || !data.noteBy) {
      // First author (or back-filling an old note that had no author recorded).
      update.noteBy = whoName; update.noteById = whoId; update.noteAt = now;
      update.noteEditedBy = null; update.noteEditedById = null; update.noteEditedAt = null;
    } else {
      // Edit of an existing authored note — keep the original author, stamp the editor.
      update.noteEditedBy = whoName; update.noteEditedById = whoId; update.noteEditedAt = now;
    }
    tx.update(ref, update);
  });
}

// Per-ITEM note — each item (A, B, C…) has its own note, stored in the itemNotes
// map (keyed by letter). Transactional + logged. On the first per-item write to
// the letter that carries the legacy ORDER-level note (f.note), the legacy note
// is migrated away (cleared) so it isn't shown twice. Existing order notes are
// never lost — they surface under the first item until edited.
export async function setItemNote(followupId, itemLetter, text, actor) {
  const next = String(text || '').trim();
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  const whoName = actor?.name || actor?.code || '';
  const whoId = actor?.id || '';
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Order not found.');
    const data = snap.data();
    const map = data.itemNotes || {};
    const existing = map[itemLetter] || null;
    // First active item letter (carries the legacy order-level note).
    const act = (data.items || []).filter((it) => !it.removed && !it.deleted);
    const firstLetter = (act[0] || (data.items || [])[0] || {}).letter || 'A';
    const legacyHere = !existing && !!data.note && itemLetter === firstLetter;
    const prevText = existing ? String(existing.text || '').trim() : (legacyHere ? String(data.note || '').trim() : '');
    if (next === prevText) return; // no change

    const itemName = (act.find((it) => it.letter === itemLetter) || {}).name || '';
    const update = { updatedAt: serverTimestamp() };
    if (!next) {
      update[`itemNotes.${itemLetter}`] = deleteField();
    } else {
      const base = existing || (legacyHere ? { byName: data.noteBy || '', byId: data.noteById || '', at: data.noteAt || now } : null);
      update[`itemNotes.${itemLetter}`] = base
        ? { text: next, byName: base.byName || '', byId: base.byId || '', at: base.at || now, editedBy: whoName, editedById: whoId, editedAt: now }
        : { text: next, byName: whoName, byId: whoId, at: now, editedBy: '', editedById: '', editedAt: null };
    }
    // Migrate the legacy order-level note off this letter so it isn't duplicated.
    if (legacyHere) {
      update.note = ''; update.noteBy = null; update.noteById = null; update.noteAt = null;
      update.noteEditedBy = null; update.noteEditedById = null; update.noteEditedAt = null;
    }
    update.history = arrayUnion({
      by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: whoId,
      action: next ? (prevText ? 'Note edited' : 'Note added') : 'Note cleared',
      result: next ? `Item ${itemLetter}${itemName ? ` (${itemName})` : ''}: “${next}”` : `Item ${itemLetter} note cleared`,
      field: 'note', fromValue: prevText, toValue: next,
      stageChange: null, itemLetter, source: 'edit', timestamp: now,
    });
    tx.update(ref, update);
  });
}

// Coupling: when an AJKO order is moved to the Ready NPD pipeline stage, mark
// that order's follow-up item complete (Ready NPD) too, so the two screens stay
// in sync. Best-effort and forward-only — never blocks the order's stage change.
// Only admin/team reach this (per the stage's transition roles), who can write.
export async function markItemReadyNpdForOrder(order, actor) {
  const num = String(order?.storeOrderNo || '').trim();
  if (!num || !order?.id) return;
  const ref = doc(db, 'orderFollowups', jewelCamId(num));
  const now = Date.now();
  const mkEntry = (letter, fromStage, itemName) => ({
    by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '',
    action: 'Ready NPD', result: '',
    stageChange: `${letter} → ${fuStage(FU_DONE).label}`, fromStage: fromStage || null, toStage: FU_DONE,
    itemName: itemName || '', itemLetter: letter,
    source: 'action', timestamp: now,
  });
  const snap = await getDoc(ref);

  if (snap.exists()) {
    const data = snap.data();
    const base = data.items || [];
    let found = false;
    let letter = null;
    let fromStage = null;
    let itemName = '';
    let items = base.map((it) => {
      if (it.orderId === order.id) { found = true; letter = it.letter; fromStage = it.stage; itemName = it.name; return { ...it, stage: FU_DONE, lastCheckedDate: now }; }
      return it;
    });
    if (!found) {
      letter = letterAt(base.length);
      itemName = order.itemName || '—';
      items = [...base, {
        letter, name: order.itemName || '—', stage: FU_DONE, channel: 'AJKO', supplierCode: '',
        source: 'ajko', orderId: order.id, appOrderNo: order.appOrderNo || '', dueDate: null, lastCheckedDate: now,
      }];
    }
    await updateDoc(ref, {
      items, history: arrayUnion(mkEntry(letter, fromStage, itemName)), status: deriveStatus(items), lastCheckedDate: now, updatedAt: serverTimestamp(),
    });
  } else {
    const items = [{
      letter: 'A', name: order.itemName || '—', stage: FU_DONE, channel: 'AJKO', supplierCode: '',
      source: 'ajko', orderId: order.id, appOrderNo: order.appOrderNo || '', dueDate: null, lastCheckedDate: now,
    }];
    await setDoc(ref, {
      jewelCamNumber: num,
      items,
      dueDate: null,
      assignee: DEFAULT_ASSIGNEE_NAME,
      assigneeId: '',
      history: [mkEntry('A', null, order.itemName || '—')],
      createdBy: actor?.code || actor?.name || 'System',
      createdByName: actor?.name || 'System',
      lastCheckedDate: now,
      status: deriveStatus(items),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
}

// Coupling: fulfilling an AJKO order from the Orders screen records a REAL
// tracker history entry (and marks the item fulfilled) right away, instead of
// leaving it to the lossy periodic sync. Transaction + arrayUnion so it can't be
// clobbered; the entry is a genuine action (source 'action' → counts toward
// "checked today"), attributed to the actor. Best-effort — never blocks the
// order's stage change.
export async function markItemFulfilledForOrder(order, actor) {
  const num = String(order?.storeOrderNo || '').trim();
  if (!num || !order?.id) return;
  const ref = doc(db, 'orderFollowups', jewelCamId(num));
  const now = Date.now();
  const mkEntry = (letter, fromStage, itemName) => ({
    by: actor?.code || actor?.name || 'system',
    byName: actor?.name || '',
    byId: actor?.id || '',
    action: 'Order fulfilled',
    result: 'Order marked fulfilled.',
    stageChange: `${letter} → ${fuStage('order_fulfilled').label}`,
    fromStage: fromStage || null, toStage: 'order_fulfilled', itemName: itemName || '',
    task: null,
    itemLetter: letter,
    source: 'action',
    timestamp: now,
  });
  const newItem = (letter) => ({
    letter,
    name: order.itemName || '—',
    stage: 'order_fulfilled',
    channel: 'AJKO',
    supplierCode: '',
    metal: order.metal || '',
    source: 'ajko',
    orderId: order.id,
    appOrderNo: order.appOrderNo || '',
    dueDate: null,
    lastCheckedDate: now,
  });
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists()) {
      const base = snap.data().items || [];
      let found = false;
      let letter = null;
      let fromStage = null;
      let itemName = '';
      let items = base.map((it) => {
        if (it.orderId === order.id) {
          found = true; letter = it.letter; fromStage = it.stage; itemName = it.name;
          return { ...it, stage: 'order_fulfilled', lastCheckedDate: now };
        }
        return it;
      });
      if (!found) { letter = letterAt(base.length); itemName = order.itemName || '—'; items = [...base, newItem(letter)]; }
      tx.update(ref, {
        items,
        history: arrayUnion(mkEntry(letter, fromStage, itemName)),
        status: deriveStatus(items),
        lastCheckedDate: now,
        updatedAt: serverTimestamp(),
      });
    } else {
      const items = [newItem('A')];
      tx.set(ref, {
        jewelCamNumber: num,
        items,
        dueDate: null,
        assignee: DEFAULT_ASSIGNEE_NAME,
        assigneeId: '',
        history: [mkEntry('A', null, order.itemName || '—')],
        lastCheckedDate: now,
        status: deriveStatus(items),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  });
}

// Edit a NON-AJKO item's details after opening (item 1): where processed
// (channel) and supplier/SP code. AJKO items are driven by the AJKO order, so
// they are not editable here.
export async function updateManualItem(followupId, itemLetter, {
  name, channel, supplierCode, dueDate, metal,
}, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Order not found.');
    // Capture field-level before→after for every field actually changed.
    const changes = [];
    const dueLabel = (ms) => (typeof ms === 'number' && ms ? new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
    const items = (snap.data().items || []).map((it) => {
      if (it.letter !== itemLetter || it.source === 'ajko') return it;
      const patch = { ...it };
      if (name !== undefined && name.trim() !== (it.name || '')) { changes.push({ field: 'Name', from: it.name || '—', to: name.trim() || '—' }); patch.name = name.trim(); }
      if (channel !== undefined && channel !== (it.channel || '')) { changes.push({ field: 'Where', from: it.channel || '—', to: channel || '—' }); patch.channel = channel; }
      if (supplierCode !== undefined && supplierCode !== (it.supplierCode || '')) { changes.push({ field: 'SP code', from: it.supplierCode || '—', to: supplierCode || '—' }); patch.supplierCode = supplierCode; }
      if (metal !== undefined && metal !== (it.metal || '')) { changes.push({ field: 'Metal', from: it.metal || '—', to: metal || '—' }); patch.metal = metal; }
      if (dueDate !== undefined) {
        const nextDue = dueDate ? new Date(dueDate).getTime() : null;
        if (nextDue !== (typeof it.dueDate === 'number' ? it.dueDate : null)) { changes.push({ field: 'Due date', from: dueLabel(it.dueDate), to: dueLabel(nextDue) }); }
        patch.dueDate = nextDue;
      }
      return patch;
    });
    const ds = items.map((it) => it.dueDate).filter((x) => typeof x === 'number');
    tx.update(ref, {
      items,
      dueDate: ds.length ? Math.min(...ds) : null,
      updatedAt: serverTimestamp(),
      history: arrayUnion({
        by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '',
        action: 'Details edited',
        result: changes.length
          ? `Item ${itemLetter}: ${changes.map((c) => `${c.field} ${c.from} → ${c.to}`).join('; ')}`
          : `Item ${itemLetter} details updated`,
        changes, stageChange: null, itemLetter, source: 'edit', timestamp: now,
      }),
    });
  });
}

// Item-wise delete (soft, two-way). Marks THIS tracker item deleted — kept for
// audit, never hard-erased — and, if it's AJKO-linked, soft-deletes the linked
// AJKO order too so it disappears everywhere. Manual/WhatsApp items with no AJKO
// link just delete their own tracker item. History preserved on both sides.
export async function deleteFollowupItem(followupId, itemLetter, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  let item = null;

  // Transaction + arrayUnion: rebuild items from the CURRENT base and append the
  // delete entry atomically, so a concurrent sync can neither revert the delete
  // nor drop this history entry.
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Order not found.');
    const data = snap.data();
    item = (data.items || []).find((it) => it.letter === itemLetter);
    if (!item) throw new Error('Item not found.');
    const items = (data.items || []).map((it) => (it.letter === itemLetter
      ? { ...it, deleted: true, deletedAt: now, deletedBy: actor?.code || actor?.name || '' }
      : it));
    tx.update(ref, {
      items,
      history: arrayUnion({
        by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '',
        action: 'Deleted',
        result: `Item ${itemLetter}${item.appOrderNo ? ` (${item.appOrderNo})` : ''} deleted${item.source === 'ajko' ? ' — linked AJKO order also deleted' : ''}.`,
        stageChange: null, itemLetter, source: 'delete', timestamp: now,
      }),
      status: deriveStatus(items.filter((it) => !it.removed && !it.deleted)),
      updatedAt: serverTimestamp(),
    });
  });

  // Two-way: soft-delete the linked AJKO order (kept/recoverable).
  if (item && item.source === 'ajko' && item.orderId) {
    try {
      await updateDoc(doc(db, 'orders', item.orderId), {
        deleted: true,
        deletedAt: serverTimestamp(),
        stageHistory: arrayUnion({
          stage: 'deleted', fromStage: null, direction: 'deleted',
          by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '', at: now,
        }),
      });
    } catch (e) { console.error('AJKO order delete sync failed', e); }
  }
}

// ---- Deletion approvals (staff request → admin approves/rejects) ----------
// Staff (team) cannot delete directly — they raise a request that an admin
// reviews in the Approvals tab. One pending request per item.
export async function createDeleteRequest(followup, item, actor) {
  await addDoc(collection(db, 'deleteRequests'), {
    followupId: followup.id,
    jewelCamNumber: followup.jewelCamNumber || '',
    itemLetter: item.letter,
    itemName: item.name || '',
    source: item.source || '',
    orderId: item.orderId || null,
    appOrderNo: item.appOrderNo || '',
    requestedById: actor?.id || '',
    requestedBy: actor?.name || actor?.code || 'Staff',
    requestedAt: serverTimestamp(),
    status: 'pending',
  });
}

// Admin approves → performs the actual (soft, two-way) delete, then marks the
// request approved. Attributed to the approving admin; the request keeps the
// full audit (who requested, who approved, when).
export async function approveDeleteRequest(reqId, request, actor) {
  await deleteFollowupItem(request.followupId, request.itemLetter, actor);
  await updateDoc(doc(db, 'deleteRequests', reqId), {
    status: 'approved',
    reviewedById: actor?.id || '',
    reviewedBy: actor?.name || actor?.code || 'Admin',
    reviewedAt: serverTimestamp(),
  });
}

export async function rejectDeleteRequest(reqId, actor) {
  await updateDoc(doc(db, 'deleteRequests', reqId), {
    status: 'rejected',
    reviewedById: actor?.id || '',
    reviewedBy: actor?.name || actor?.code || 'Admin',
    reviewedAt: serverTimestamp(),
  });
}

// Set (or clear) the order-level assignee — transactional, logs the actor and
// the before→after assignee name (no change = no history entry).
export async function setFollowupAssignee(followupId, { id, name }, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const now = Date.now();
  const next = name || '';
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Order not found.');
    const prev = snap.data().assignee || '';
    if (next === prev && (id || '') === (snap.data().assigneeId || '')) return; // no change
    tx.update(ref, {
      assigneeId: id || '',
      assignee: next,
      updatedAt: serverTimestamp(),
      history: arrayUnion({
        by: actor?.code || actor?.name || 'system', byName: actor?.name || '', byId: actor?.id || '',
        action: 'Assigned',
        result: next ? (prev ? `Assignee ${prev} → ${next}` : `Assigned to ${next}`) : `Assignee cleared (was ${prev || '—'})`,
        field: 'assignee', fromValue: prev, toValue: next,
        stageChange: null, itemLetter: null, source: 'edit', timestamp: now,
      }),
    });
  });
}

// ---- Feature 1: latest Jewel Cam number + auto-open the missing series ----
// The config lives in a reserved doc inside orderFollowups (so no rules change).

// "Last Jewel Cam order" — the range's LOWER bound is fixed in code (not editable
// in the UI). Staff/admin only enter the latest ("to") number each day.
export const RANGE_FROM = 3100;

export function readConfig(rawFollowups) {
  const c = (rawFollowups || []).find((f) => f.id === FU_CONFIG_ID);
  return { latestJewelCam: c && typeof c.latestJewelCam === 'number' ? c.latestJewelCam : null };
}

export async function setLatestJewelCam(n, actor) {
  const N = numOf(n);
  if (!Number.isFinite(N)) throw new Error('Enter a valid number.');
  await setDoc(doc(db, 'orderFollowups', FU_CONFIG_ID), {
    latestJewelCam: N,
    _config: true,
    updatedAt: serverTimestamp(),
    updatedBy: actor?.name || actor?.code || '',
  }, { merge: true });
  return N;
}

// Record a "Last Jewel Cam order" entry — who entered which number, and when —
// appended (arrayUnion, never clobbered) to the reserved config doc so the daily
// entries are logged and reviewable. Also updates latestJewelCam. Additive only;
// never touches any order data.
export async function logLastJewelCam(number, actor) {
  const N = numOf(number);
  if (!Number.isFinite(N)) throw new Error('Enter a valid number.');
  await setDoc(doc(db, 'orderFollowups', FU_CONFIG_ID), {
    latestJewelCam: N,
    _config: true,
    updatedAt: serverTimestamp(),
    updatedBy: actor?.name || actor?.code || '',
    lastJewelCamLog: arrayUnion({
      number: N,
      by: actor?.code || actor?.name || 'system',
      byName: actor?.name || '',
      byId: actor?.id || '',
      at: Date.now(),
    }),
  }, { merge: true });
  return N;
}

// Compute (without writing) which numbers in [lowest-tracked .. N] have NO
// follow-up order yet, and how many already exist (and are therefore skipped).
export function planAutoOpen(followups, latestN) {
  const N = numOf(latestN);
  if (!Number.isFinite(N)) return { toOpen: [], skipped: 0, start: null, N: null };
  const nums = (followups || [])
    .filter((f) => f.id !== FU_CONFIG_ID)
    .map((f) => numOf(f.jewelCamNumber))
    .filter((n) => Number.isFinite(n));
  const existing = new Set(nums);
  const start = nums.length ? Math.min(Math.min(...nums), N) : N;
  const toOpen = [];
  let skipped = 0;
  for (let n = start; n <= N; n += 1) {
    if (existing.has(n)) skipped += 1; else toOpen.push(n);
  }
  return { toOpen, skipped, start, N };
}

// Range opening (item 2): which numbers in [from..to] have no follow-up yet,
// and how many already exist (skipped). "Exists" = ANY orderFollowups doc with
// that number — a live card, a removed order, OR a tombstone (deleted/done) — so
// tombstoned numbers are counted as already-handled and NEVER offered to open.
// (Pass the full doc set, e.g. rawFollowups, not the tombstone-filtered list.)
// Capped to avoid opening huge spans.
export function planRange(followups, from, to) {
  const a = numOf(from); const b = numOf(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { toOpen: [], skipped: 0, error: 'Enter valid FROM and TO numbers.' };
  const lo = Math.min(a, b); const hi = Math.max(a, b);
  if (hi - lo + 1 > 5000) return { toOpen: [], skipped: 0, error: 'Range too large (max 5000). Open in smaller batches.' };
  const existing = new Set((followups || [])
    .filter((f) => f.id !== FU_CONFIG_ID)
    .map((f) => numOf(f.jewelCamNumber)).filter((n) => Number.isFinite(n)));
  const toOpen = []; let skipped = 0;
  for (let n = lo; n <= hi; n += 1) { if (existing.has(n)) skipped += 1; else toOpen.push(n); }
  return { toOpen, skipped, lo, hi };
}

// Create a "New order" placeholder for each missing number. NO-OVERLAP: a fresh
// existence check right before writing guarantees we never overwrite or
// duplicate an existing order. Returns { opened, skipped }.
export async function autoOpenMissing(toOpen, assignee, actor) {
  if (!toOpen || !toOpen.length) return { opened: 0, skipped: 0 };
  const snap = await getDocs(collection(db, 'orderFollowups'));
  const present = new Set(snap.docs.map((d) => d.id));
  const nums = toOpen.filter((n) => !present.has(jewelCamId(String(n)))); // skip any that now exist
  const whoCode = actor?.code || actor?.name || 'System';
  const whoName = actor?.name || 'System';
  const placeholder = {
    items: [{
      letter: 'A', name: '', stage: 'new_order', channel: '', supplierCode: '',
      source: 'series', orderId: null, appOrderNo: '', dueDate: null, lastCheckedDate: null,
    }],
    dueDate: null,
    assignee: (assignee && assignee.name) || DEFAULT_ASSIGNEE_NAME,
    assigneeId: (assignee && assignee.id) || '',
    createdBy: whoCode, createdByName: whoName,
    lastCheckedDate: null,
    status: 'open',
    autoOpened: true,
  };
  let opened = 0;
  for (let i = 0; i < nums.length; i += 400) {
    const chunk = nums.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const n of chunk) {
      const numStr = String(n);
      batch.set(doc(db, 'orderFollowups', jewelCamId(numStr)), {
        jewelCamNumber: numStr,
        ...placeholder,
        history: [{
          by: whoCode, byName: whoName === 'System' ? '' : whoName, byId: actor?.id || '',
          action: 'Opened', result: `Opened ${numStr} (range)`,
          stageChange: null, itemLetter: 'A', source: 'open', timestamp: Date.now(),
        }],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit(); // eslint-disable-line no-await-in-loop
    opened += chunk.length;
  }
  return { opened, skipped: toOpen.length - nums.length };
}

// Open ONE bare number on demand (grid "grey tile" tap) — create-if-absent,
// never overwrite. Returns the doc id.
export async function openSeriesNumber(num, assignee, actor) {
  const numStr = String(num).trim();
  const id = jewelCamId(numStr);
  const ref = doc(db, 'orderFollowups', id);
  const snap = await getDoc(ref);
  if (snap.exists()) return id; // already exists — do nothing
  const whoCode = actor?.code || actor?.name || 'System';
  const whoName = actor?.name || 'System';
  await setDoc(ref, {
    jewelCamNumber: numStr,
    items: [{
      letter: 'A', name: '', stage: 'new_order', channel: '', supplierCode: '',
      source: 'series', orderId: null, appOrderNo: '', dueDate: null, lastCheckedDate: null,
    }],
    dueDate: null,
    assignee: (assignee && assignee.name) || DEFAULT_ASSIGNEE_NAME,
    assigneeId: (assignee && assignee.id) || '',
    history: [{
      by: whoCode, byName: whoName === 'System' ? '' : whoName, byId: actor?.id || '',
      action: 'Opened', result: `Opened ${numStr}`,
      stageChange: null, itemLetter: 'A', source: 'open', timestamp: Date.now(),
    }],
    createdBy: whoCode, createdByName: whoName,
    lastCheckedDate: null,
    status: 'open',
    autoOpened: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return id;
}
