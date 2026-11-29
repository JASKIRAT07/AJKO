// Order Follow-up — pure helpers + Firestore writers for the `orderFollowups`
// collection. This is an ADDITIVE feature: it reads `orders` (never writes to
// them) and keeps all its own state in `orderFollowups`. The follow-up stage
// list below is INDEPENDENT of the order pipeline (src/utils/format.js STAGES).
import {
  doc, getDoc, setDoc, updateDoc, serverTimestamp, writeBatch, arrayUnion,
} from 'firebase/firestore';
import { db } from '../firebase';
import { toDate, STAGE_ORDER } from './format';

// ---- Fixed follow-up stages (with colors) --------------------------------
// Everything except the final "Ready NPD" counts as "open".
export const FU_STAGES = [
  { key: 'new_order', label: 'New order', color: '#3b82f6' }, // blue
  { key: 'team_processed', label: 'Team processed', color: '#eab308' }, // yellow
  { key: 'vendor_processed', label: 'Vendor processed', color: '#a855f7' }, // purple
  { key: 'vendor_ready', label: 'Vendor ready', color: '#14b8a6' }, // teal
  { key: 'shop_ready', label: 'Shop ready', color: '#f59e0b' }, // amber
  { key: 'ready_npd', label: 'Ready NPD', color: '#22c55e' }, // green (complete)
];
export const FU_STAGE_KEYS = FU_STAGES.map((s) => s.key);
export const FU_DONE = 'ready_npd';
// The five "open" stage boxes shown in the header (Ready NPD is the done state).
export const FU_OPEN_STAGES = FU_STAGES.filter((s) => s.key !== FU_DONE);

export function fuStage(key) {
  return FU_STAGES.find((s) => s.key === key) || FU_STAGES[0];
}

// Where a non-AJKO order was processed.
export const FU_CHANNELS = ['WhatsApp', 'Direct', 'Other'];
// The only actions that can be logged.
export const FU_ACTIONS = ['Called', 'Messaged', 'Asked Jaskirat', 'Asked Gurlal Singh', 'Visited'];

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

export function isToday(value) {
  const d = toDate(value);
  if (!d) return false;
  const n = new Date();
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
}

// ---- Derivations ---------------------------------------------------------
// An order is complete only when EVERY item has reached Ready NPD.
export function deriveStatus(items) {
  const list = items || [];
  return list.length && list.every((it) => it.stage === FU_DONE) ? 'complete' : 'open';
}

function earliestDue(items) {
  const ds = (items || []).map((it) => it.dueDate).filter((x) => typeof x === 'number');
  return ds.length ? Math.min(...ds) : null;
}

// Representative (least-advanced open) stage → drives the card's colored edge.
export function repStageOf(items) {
  const open = (items || []).filter((it) => it.stage !== FU_DONE);
  if (!open.length) return FU_DONE;
  return open.reduce((lo, it) => (
    FU_STAGE_KEYS.indexOf(it.stage) < FU_STAGE_KEYS.indexOf(lo) ? it.stage : lo
  ), open[0].stage);
}

// True when a task's due date is today or already past (end-of-today cutoff).
export function taskDueSoon(dueMs) {
  if (typeof dueMs !== 'number') return false;
  const end = new Date(); end.setHours(23, 59, 59, 999);
  return dueMs <= end.getTime();
}

// Decorate a raw followup doc for display. New fields (tasks/nickname/urgent)
// are read defensively so existing docs that predate them still render.
export function decorateFollowup(f) {
  const items = f.items || [];
  const tasks = f.tasks || [];
  const openTasks = tasks.filter((t) => !t.done);
  const status = deriveStatus(items);
  return {
    ...f,
    items,
    status,
    repStage: repStageOf(items),
    dueMs: earliestDue(items),
    // "Checked today" only when EVERY item has an action logged today.
    checkedToday: items.length > 0 && items.every((it) => isToday(it.lastCheckedDate)),
    tasks,
    openTasks,
    // Order resurfaces as "needs attention" when it has an open task due
    // today/overdue — even if the stage hasn't moved.
    attention: status !== 'complete' && openTasks.some((t) => taskDueSoon(t.dueDate)),
    nickname: f.nickname || '',
    urgent: !!f.urgent,
  };
}

// ---- Mapping an AJKO order → a follow-up item ----------------------------
// An order that exists in AJKO has at least been team-processed, so AJKO "New"
// maps to Team processed; only MANUAL (non-AJKO) items start at "New order".
const AJKO_TO_FU = {
  new: 'team_processed',
  newedited: 'team_processed',
  inprogress: 'vendor_processed',
  rework: 'vendor_processed',
  ready: 'vendor_ready',
  handedover: 'shop_ready',
  ready_npd: 'ready_npd',
};
export function mapOrderStage(orderStage) {
  return AJKO_TO_FU[orderStage] || 'team_processed';
}

// Reverse: follow-up stage → AJKO order pipeline stage (for two-way sync).
const FU_TO_AJKO = {
  new_order: 'new',
  team_processed: 'new',
  vendor_processed: 'inprogress',
  vendor_ready: 'ready',
  shop_ready: 'handedover',
  ready_npd: 'ready_npd',
};

// Push a follow-up stage change back onto the real AJKO order (full two-way
// sync), recording a proper stageHistory entry just like the Orders screen
// does. Best-effort; a failure never blocks the follow-up log.
export async function pushStageToOrder(orderId, fuStageKey, actor) {
  const toStage = FU_TO_AJKO[fuStageKey];
  if (!orderId || !toStage) return;
  const oref = doc(db, 'orders', orderId);
  const snap = await getDoc(oref);
  if (!snap.exists()) return;
  const fromStage = snap.data().stage;
  if (fromStage === toStage) return; // already there — nothing to do
  let direction;
  if (toStage === 'rework') direction = 'rework';
  else if (fromStage === 'rework') direction = 'forward';
  else {
    const fi = STAGE_ORDER.indexOf(fromStage);
    const ti = STAGE_ORDER.indexOf(toStage);
    direction = ti < fi ? 'back' : 'forward';
  }
  await updateDoc(oref, {
    stage: toStage,
    stageHistory: arrayUnion({
      stage: toStage,
      fromStage,
      direction,
      by: actor?.code || actor?.name || 'system',
      byName: actor?.name || '',
      byId: actor?.id || '',
      at: Date.now(),
    }),
  });
}

function orderToItem(order, letter, supplierCode) {
  return {
    letter,
    name: order.itemName || '—',
    stage: mapOrderStage(order.stage), // REAL stage mapped from the AJKO order
    channel: 'AJKO',
    supplierCode: supplierCode || '',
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
export async function ensureAjkoFollowups(orders, existingMap, supplierCodeOf, syncedIds) {
  const seen = syncedIds || new Set();
  const ordersById = {};
  const groups = {};
  for (const o of orders || []) {
    if (o.isDraft) continue; // drafts aren't real orders yet
    ordersById[o.id] = o;
    const num = String(o.storeOrderNo || '').trim();
    if (!num) continue; // can't group without a Jewel Cam number
    const id = jewelCamId(num);
    (groups[id] = groups[id] || { id, num, orders: [] }).orders.push(o);
  }

  const ops = [];
  const willMark = []; // order ids to record as synced, only after commit succeeds
  for (const g of Object.values(groups)) {
    const byCreated = (a, b) => (ms(a.createdAt) || 0) - (ms(b.createdAt) || 0);
    const existing = existingMap[g.id];

    if (!existing) {
      const pending = g.orders.filter((o) => !seen.has(o.id)).sort(byCreated);
      if (!pending.length) continue;
      const items = pending.map((o, i) => orderToItem(o, letterAt(i), supplierCodeOf(o.channelId)));
      ops.push((b) => b.set(doc(db, 'orderFollowups', g.id), {
        jewelCamNumber: g.num,
        items,
        dueDate: earliestDue(items),
        assignee: '',
        assigneeId: '',
        history: [],
        lastCheckedDate: null,
        status: deriveStatus(items),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));
      pending.forEach((o) => willMark.push(o.id));
    } else {
      const base = existing.items || [];
      const have = new Set(base.filter((it) => it.source === 'ajko' && it.orderId).map((it) => it.orderId));
      let changed = false;
      // (a) Keep each AJKO item's stage in sync with its order's REAL (mapped)
      //     stage — UNLESS a human has manually overridden it (stageManual).
      let items = base.map((it) => {
        if (it.source === 'ajko' && it.orderId) {
          const o = ordersById[it.orderId];
          if (o) {
            const mapped = mapOrderStage(o.stage);
            if (it.stage !== mapped) { changed = true; return { ...it, stage: mapped }; }
          }
        }
        return it;
      });
      // (b) Append any AJKO items not yet present.
      const missing = g.orders.filter((o) => !have.has(o.id) && !seen.has(o.id)).sort(byCreated);
      if (missing.length) {
        const added = missing.map((o, i) => orderToItem(o, letterAt(items.length + i), supplierCodeOf(o.channelId)));
        items = [...items, ...added];
        changed = true;
        missing.forEach((o) => willMark.push(o.id));
      }
      if (changed) {
        ops.push((b) => b.update(doc(db, 'orderFollowups', g.id), {
          items,
          dueDate: earliestDue(items),
          status: deriveStatus(items),
          updatedAt: serverTimestamp(),
        }));
      }
    }
  }

  if (!ops.length) return 0;
  // Firestore caps a batch at 500 writes — commit in chunks to be safe.
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach((fn) => fn(batch));
    await batch.commit(); // eslint-disable-line no-await-in-loop
  }
  willMark.forEach((oid) => seen.add(oid));
  return ops.length;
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
  jewelCamNumber, itemName, channel, supplierCode, dueDate,
}) {
  const num = String(jewelCamNumber || '').trim();
  if (!num) throw new Error('Jewel Cam order number is required.');
  if (!itemName || !itemName.trim()) throw new Error('Item name is required.');
  const id = jewelCamId(num);
  const ref = doc(db, 'orderFollowups', id);
  const dueMs = dueDate ? new Date(dueDate).getTime() : null;

  const snap = await getDoc(ref);
  if (snap.exists()) {
    const base = snap.data().items || [];
    const item = {
      letter: letterAt(base.length),
      name: itemName.trim(),
      stage: 'new_order',
      channel: channel || 'Other',
      supplierCode: supplierCode || '',
      source: 'manual',
      orderId: null,
      appOrderNo: '',
      dueDate: dueMs,
      lastCheckedDate: null,
    };
    const items = [...base, item];
    const ds = items.map((it) => it.dueDate).filter((x) => typeof x === 'number');
    await updateDoc(ref, {
      items,
      dueDate: ds.length ? Math.min(...ds) : null,
      status: deriveStatus(items),
      updatedAt: serverTimestamp(),
    });
  } else {
    const items = [{
      letter: 'A',
      name: itemName.trim(),
      stage: 'new_order',
      channel: channel || 'Other',
      supplierCode: supplierCode || '',
      source: 'manual',
      orderId: null,
      appOrderNo: '',
      dueDate: dueMs,
      lastCheckedDate: null,
    }];
    await setDoc(ref, {
      jewelCamNumber: num,
      items,
      dueDate: dueMs,
      assignee: '',
      assigneeId: '',
      history: [],
      lastCheckedDate: null,
      status: 'open',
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
  action, result, itemLetter, newStage, task,
}, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('Follow-up not found.');
  const data = snap.data();
  const now = Date.now();

  let stageChange = null;
  let orderSync = null; // AJKO order to move in lock-step (two-way sync)
  // Per-item: only the acted item's last-checked is refreshed, so an order is
  // "checked today" only once EVERY item has had an action logged today.
  const items = (data.items || []).map((it) => {
    if (it.letter !== itemLetter) return it;
    const patch = { ...it, lastCheckedDate: now };
    if (newStage && it.stage !== newStage) {
      patch.stage = newStage;
      stageChange = `${it.letter} → ${fuStage(newStage).label}`;
      if (it.source === 'ajko' && it.orderId) orderSync = { orderId: it.orderId, stage: newStage };
    }
    return patch;
  });

  // Optional follow-up task raised from this action (a short note + resurface date).
  let tasks = data.tasks || [];
  let taskNote = null;
  if (task && task.note && task.note.trim()) {
    taskNote = task.note.trim();
    tasks = [...tasks, {
      id: `${now}_${Math.random().toString(36).slice(2, 7)}`,
      note: taskNote,
      dueDate: task.dueDate ? new Date(task.dueDate).getTime() : null,
      done: false,
      doneAt: null,
      doneBy: '',
      createdAt: now,
      by: actor?.code || actor?.name || 'system',
    }];
  }

  const entry = {
    by: actor?.code || actor?.name || 'system',
    byName: actor?.name || '',
    byId: actor?.id || '',
    action: action || '',
    result: result || '',
    stageChange,
    task: taskNote,
    itemLetter: itemLetter || null,
    timestamp: now,
  };

  // Two-way sync: move the real AJKO order FIRST, so the auto-sync that may run
  // in between reconciles the item to the order (never the other way).
  if (orderSync) {
    try { await pushStageToOrder(orderSync.orderId, orderSync.stage, actor); }
    catch (e) { console.error('Follow-up → order stage sync failed', e); }
  }

  await updateDoc(ref, {
    items,
    history: [...(data.history || []), entry],
    tasks,
    lastCheckedDate: now,
    status: deriveStatus(items),
    updatedAt: serverTimestamp(),
  });
}

// Mark a follow-up task done / not-done. Done tasks stay on the doc (history).
export async function toggleTask(followupId, taskId, done, actor) {
  const ref = doc(db, 'orderFollowups', followupId);
  const snap = await getDoc(ref);
  if (!snap.exists()) return;
  const tasks = (snap.data().tasks || []).map((t) => (t.id === taskId ? {
    ...t,
    done,
    doneAt: done ? Date.now() : null,
    doneBy: done ? (actor?.code || actor?.name || '') : '',
  } : t));
  await updateDoc(ref, { tasks, updatedAt: serverTimestamp() });
}

// Optional manual nickname for an order (e.g. "Sharma ji wedding").
export async function setFollowupNickname(followupId, nickname) {
  await updateDoc(doc(db, 'orderFollowups', followupId), {
    nickname: String(nickname || '').trim(),
    updatedAt: serverTimestamp(),
  });
}

// Urgent/Important flag.
export async function setFollowupUrgent(followupId, urgent) {
  await updateDoc(doc(db, 'orderFollowups', followupId), {
    urgent: !!urgent,
    updatedAt: serverTimestamp(),
  });
}

// Coupling: when an AJKO order is moved to the Ready NPD pipeline stage, mark
// that order's follow-up item complete (Ready NPD) too, so the two screens stay
// in sync. Best-effort and forward-only — never blocks the order's stage change.
// Only admin/team reach this (per the stage's transition roles), who can write.
export async function markItemReadyNpdForOrder(order) {
  const num = String(order?.storeOrderNo || '').trim();
  if (!num || !order?.id) return;
  const ref = doc(db, 'orderFollowups', jewelCamId(num));
  const now = Date.now();
  const snap = await getDoc(ref);

  if (snap.exists()) {
    const data = snap.data();
    const base = data.items || [];
    let found = false;
    let items = base.map((it) => {
      if (it.orderId === order.id) { found = true; return { ...it, stage: FU_DONE, lastCheckedDate: now }; }
      return it;
    });
    if (!found) {
      items = [...base, {
        letter: letterAt(base.length),
        name: order.itemName || '—',
        stage: FU_DONE,
        channel: 'AJKO',
        supplierCode: '',
        source: 'ajko',
        orderId: order.id,
        appOrderNo: order.appOrderNo || '',
        dueDate: null,
        lastCheckedDate: now,
      }];
    }
    await updateDoc(ref, {
      items, status: deriveStatus(items), lastCheckedDate: now, updatedAt: serverTimestamp(),
    });
  } else {
    const items = [{
      letter: 'A',
      name: order.itemName || '—',
      stage: FU_DONE,
      channel: 'AJKO',
      supplierCode: '',
      source: 'ajko',
      orderId: order.id,
      appOrderNo: order.appOrderNo || '',
      dueDate: null,
      lastCheckedDate: now,
    }];
    await setDoc(ref, {
      jewelCamNumber: num,
      items,
      dueDate: null,
      assignee: '',
      assigneeId: '',
      history: [],
      lastCheckedDate: now,
      status: deriveStatus(items),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
}

// Set (or clear) the order-level assignee.
export async function setFollowupAssignee(followupId, { id, name }) {
  await updateDoc(doc(db, 'orderFollowups', followupId), {
    assigneeId: id || '',
    assignee: name || '',
    updatedAt: serverTimestamp(),
  });
}
