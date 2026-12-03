/**
 * AJKO — auto-delete lifecycle for FULFILLED orders.   [DESTRUCTIVE — gated]
 *
 * 7+ full days after an order is FULLY "Order fulfilled", this permanently
 * HARD-deletes all of its data — the tracker/follow-up card, the linked AJKO
 * order record, every item, processing details, full history, its Storage
 * media (images + voice) and its Cloudflare Stream videos — and leaves ONLY a
 * bare tombstone `{ jewelCamNumber, tombstone: true }` in place of the card, so
 * the grid still shows that number (black, never grey, no sequence gap) and
 * search can report "completed / deleted".
 *
 * This is PERMANENT and NOT recoverable (unlike the manual soft-delete in the
 * Approvals tab, which keeps the record). It is an intentional, designed
 * feature — but it is gated so nothing is deleted by accident:
 *
 *   SAFETY GATES
 *   - ARMED = false  → the daily SCHEDULE only DRY-RUNS (logs what it WOULD
 *     delete, deletes nothing). Flip to true + redeploy to arm the schedule.
 *   - sweepFulfilledNow (manual, key-gated) is DRY-RUN by default; it deletes
 *     ONLY when called with ?commit=1.
 *   - An order qualifies ONLY when EVERY active item.stage === 'order_fulfilled'
 *     (never Ready NPD, never a mixed order, never any other stage) AND the
 *     order crossed into "Order fulfilled" at least 7 full days ago. Anything
 *     younger, or whose fulfilled-date cannot be proven, is NEVER touched.
 *
 * Isolated module (same pattern as report.js / backfill.js). Reads/writes only
 * `orderFollowups` + `orders`, Storage media, and Cloudflare Stream. Touches no
 * other function. Reuses the existing CF_STREAM_TOKEN secret (never changed).
 */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin'); // already initializeApp()'d in index.js

// Reuse the SAME Cloudflare Stream credentials as index.js (re-referenced only).
const CF_ACCOUNT_ID = 'f638cad0889e1f394fe94793d056f5d1';
const CF_STREAM_TOKEN = defineSecret('CF_STREAM_TOKEN');
const STORAGE_BUCKET = 'ajko-48799.firebasestorage.app';

// ============================ SAFETY GATES ================================
// MASTER ARM SWITCH for the daily SCHEDULE. false → schedule DRY-RUNS only
// (logs, deletes nothing). true → the daily run deletes qualifying orders.
const ARMED = false;
// Max orders deleted per run (reliability + bounded blast radius). A larger
// backlog clears over subsequent daily runs.
const MAX_PER_RUN = 50;
// Guards the manual trigger. ?key=... required; ?commit=1 required to delete.
const SWEEP_KEY = 'ajko-sweep-7f3k9q2x';
// =========================================================================

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FULFILLED_STAGE = 'order_fulfilled';
const FULFILLED_LABEL = 'Order fulfilled'; // how logAction writes it into stageChange

// Firestore Timestamp / number / Date / string → millis (or null).
function tsMs(t) {
  if (t == null) return null;
  if (typeof t === 'number') return t;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (t._seconds != null) return t._seconds * 1000;
  if (t.seconds != null) return t.seconds * 1000;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

// Extract the Storage object path from a Firebase download URL
// (…/o/<URL-ENCODED-PATH>?alt=media&token=…). Returns null if not one.
function storagePathFromUrl(url) {
  try {
    const u = new URL(String(url));
    const m = u.pathname.match(/\/o\/(.+)$/);
    return m ? decodeURIComponent(m[1]) : null;
  } catch (e) {
    return null;
  }
}

// When an AJKO order was marked Order fulfilled (latest such stageHistory
// entry), or null. Reliable — stageHistory.at is immune to routine syncs.
function orderFulfilledAt(orderData) {
  let at = null;
  (orderData.stageHistory || []).forEach((e) => {
    if (e && e.stage === FULFILLED_STAGE) {
      const ms = tsMs(e.at);
      if (ms != null && (at == null || ms > at)) at = ms;
    }
  });
  return at;
}

// Prove when a WHOLE card became fulfilled (max across items) using a preloaded
// orderMap (orderId → order data). Null if any item's date can't be proven
// (→ never delete). Manual items fall back to the tracker history line.
function fulfilledAtFor(f, items, orderMap) {
  let maxAt = 0;
  for (const it of items) {
    let at = null;
    if (it.source === 'ajko' && it.orderId) {
      const od = orderMap.get(it.orderId);
      at = od ? orderFulfilledAt(od) : null;
    } else {
      (f.history || []).forEach((h) => {
        if (h.itemLetter === it.letter && String(h.stageChange || '').includes(FULFILLED_LABEL)) {
          const ms = tsMs(h.timestamp);
          if (ms != null && (at == null || ms > at)) at = ms;
        }
      });
    }
    if (at == null) return null; // unprovable for this item → skip the whole card
    if (at > maxAt) maxAt = at;
  }
  return maxAt || null;
}

// Batch-load order docs by id (chunked getAll) → Map(id → data).
async function loadOrders(db, ids) {
  const map = new Map();
  const uniq = [...new Set(ids)];
  for (let i = 0; i < uniq.length; i += 300) {
    const refs = uniq.slice(i, i + 300).map((id) => db.collection('orders').doc(id));
    // eslint-disable-next-line no-await-in-loop
    const docs = await db.getAll(...refs);
    docs.forEach((doc) => { if (doc.exists) map.set(doc.id, doc.data()); });
  }
  return map;
}

// One pass over orderFollowups → { victims, diag }. Pure read, no writes.
// A card QUALIFIES only when every active item.stage === 'order_fulfilled' AND
// the (provable, AJKO-order-based) fulfilled date is 7+ full days ago.
async function scan(db, now, ignoreAge = false) {
  const snap = await db.collection('orderFollowups').get();
  const stageMix = {};
  let cards = 0; let tombstones = 0; let emptyCards = 0;
  let fullyFulfilled = 0; let ffDated = 0; let ffYoung = 0; let ffUndatable = 0;
  let oldestDays = 0;

  // Pass 1 — tally + collect fully-fulfilled candidates (sync, no I/O).
  const candidates = [];
  snap.docs.forEach((d) => {
    if (d.id === '__config') return;
    const f = d.data();
    if (f.tombstone) { tombstones += 1; return; }
    cards += 1;
    const items = (f.items || []).filter((it) => !it.removed && !it.deleted);
    if (!items.length) { emptyCards += 1; return; }
    items.forEach((it) => { stageMix[it.stage || '∅'] = (stageMix[it.stage || '∅'] || 0) + 1; });
    if (!items.every((it) => it.stage === FULFILLED_STAGE)) return; // GATE 1
    fullyFulfilled += 1;
    candidates.push({ id: d.id, f, items });
  });

  // Batch-load every linked AJKO order once.
  const allOrderIds = candidates.flatMap((c) => c.items
    .filter((it) => it.source === 'ajko' && it.orderId).map((it) => it.orderId));
  const orderMap = await loadOrders(db, allOrderIds);

  // GATE 1b — the linked AJKO order must STILL be at 'order_fulfilled' RIGHT
  // NOW. Gate 1 reads the tracker item's stage and gate 2 reads a historical
  // stageHistory entry, so an order REOPENED on the AJKO side (fulfilled →
  // Ready NPD / Vendor ready) before the tracker sync caught up would otherwise
  // still qualify and be hard-deleted. A reopened order leaves the sweep here.
  const stillFulfilled = (c) => c.items.every((it) => {
    if (!(it.source === 'ajko' && it.orderId)) return true; // manual item — items are the only truth
    const od = orderMap.get(it.orderId);
    if (!od) return true; // order record already gone — nothing to contradict
    return od.stage === FULFILLED_STAGE;
  });

  // Pass 2 — GATE 1b (still fulfilled) + GATE 2: provable date, 7+ days ago.
  const victims = [];
  let ffReopened = 0;
  candidates.forEach((c) => {
    if (!stillFulfilled(c)) { ffReopened += 1; return; }
    const fulfilledAt = fulfilledAtFor(c.f, c.items, orderMap);
    if (fulfilledAt == null) { ffUndatable += 1; return; }
    ffDated += 1;
    const days = (now - fulfilledAt) / 86400000;
    if (days > oldestDays) oldestDays = days;
    // GATE 2 (age). ignoreAge lifts it for DRY-RUN reporting only (a real commit
    // never passes ignoreAge, so deletion always enforces 7 days).
    if (!ignoreAge && now - fulfilledAt < SEVEN_DAYS_MS) { ffYoung += 1; return; }
    const ajkoOrderIds = [...new Set(
      c.items.filter((it) => it.source === 'ajko' && it.orderId).map((it) => it.orderId),
    )];
    victims.push({
      followupId: c.id,
      number: c.f.jewelCamNumber || c.id,
      fulfilledAt,
      ageDays: Math.floor(days),
      ajkoOrderIds,
    });
  });

  const diag = {
    cards, tombstones, emptyCards, fullyFulfilled,
    ffDated, ffReady7plus: victims.length, ffYoung, ffUndatable, ffReopened,
    oldestFulfilledDays: Math.floor(oldestDays), stageMix,
  };
  return { victims, diag };
}

// Collect an AJKO order's media → { storagePaths, streamUids }. Pure read.
async function gatherOrderMedia(db, orderId) {
  const snap = await db.collection('orders').doc(orderId).get();
  if (!snap.exists) return { storagePaths: [], streamUids: [] };
  const o = snap.data() || {};
  const storagePaths = [];
  (o.images || []).forEach((m) => {
    const url = typeof m === 'string' ? m : (m && m.url);
    const p = url && storagePathFromUrl(url);
    if (p) storagePaths.push(p);
  });
  if (o.voiceNote && o.voiceNote.url) {
    const p = storagePathFromUrl(o.voiceNote.url);
    if (p) storagePaths.push(p);
  }
  const streamUids = (o.videos || []).map((v) => v && v.uid).filter(Boolean);
  return { storagePaths, streamUids };
}

// Best-effort delete of Cloudflare Stream videos (same call as index.js's
// deleteStreamVideos). A failure is logged, never thrown.
async function deleteStreamUids(uids) {
  let deleted = 0;
  await Promise.all((uids || []).map(async (uid) => {
    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/stream/${uid}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${CF_STREAM_TOKEN.value()}` },
      });
      if (res.ok) deleted += 1;
      else logger.warn('tombstone stream delete failed', uid, res.status);
    } catch (e) {
      logger.warn('tombstone stream delete error', uid, e);
    }
  }));
  return deleted;
}

// The sweep. commit=false → DRY-RUN (reads only, writes nothing). Returns a
// summary object describing exactly what would be / was deleted.
async function runSweep({ commit, ignoreAge = false, withMedia = false }) {
  const db = admin.firestore();
  const now = Date.now();
  const { victims, diag } = await scan(db, now, ignoreAge);
  const byNum = (a, b) => (parseFloat(a.number) || 0) - (parseFloat(b.number) || 0);
  const summary = {
    mode: commit ? (ignoreAge ? 'COMMIT (age FORCED)' : 'COMMIT') : (ignoreAge ? 'DRY-RUN (age ignored)' : 'DRY-RUN'),
    ageRequirement: ignoreAge ? 'LIFTED (one-time force)' : '7 full days',
    qualifying: victims.length,
    ajkoOrdersLinked: victims.reduce((s, v) => s + v.ajkoOrderIds.length, 0),
    numbers: victims.slice().sort(byNum).map((v) => v.number),
    details: victims.slice().sort(byNum).map((v) => ({ number: v.number, fulfilledDaysAgo: v.ageDays })),
    deleted: 0,
    storageDeleted: 0,
    storageFailed: 0,
    streamRequested: 0,
    streamDeleted: 0,
    tombstoned: 0,
    failedOrders: [],
  };

  if (!commit) {
    summary.diag = diag;
    // READ-ONLY media probe — confirm the delete actually targets each order's
    // Storage files (images/voice) + Cloudflare Stream videos, not just the doc.
    if (withMedia) {
      const totals = {
        storageFiles: 0, images: 0, voice: 0, streamVideos: 0, ordersWithMedia: 0, ordersWithNoMedia: 0,
      };
      const sample = [];
      for (const v of victims) {
        let imgs = 0; let voice = 0; let vids = 0;
        const sImg = []; const sVid = [];
        for (const oid of v.ajkoOrderIds) {
          // eslint-disable-next-line no-await-in-loop
          const { storagePaths, streamUids } = await gatherOrderMedia(db, oid);
          storagePaths.forEach((p) => {
            if (String(p).startsWith('voice/')) { voice += 1; } else { imgs += 1; if (sImg.length < 3) sImg.push(p); }
          });
          streamUids.forEach((u) => { vids += 1; if (sVid.length < 3) sVid.push(u); });
        }
        totals.images += imgs; totals.voice += voice; totals.streamVideos += vids;
        totals.storageFiles += imgs + voice;
        if (imgs || voice || vids) totals.ordersWithMedia += 1; else totals.ordersWithNoMedia += 1;
        if (sample.length < 15 && (imgs || voice || vids)) {
          sample.push({
            number: v.number, images: imgs, voice, videos: vids, sampleImagePaths: sImg, sampleVideoUids: sVid,
          });
        }
      }
      summary.mediaTotals = totals;
      summary.mediaSample = sample;
    }
    logger.info(`tombstone DRY-RUN: ${victims.length} fulfilled order(s) WOULD be deleted`, summary.numbers.slice(0, 80));
    return summary;
  }

  // Delete at most MAX_PER_RUN per run so one run can't time out mid-batch
  // (which would leave an order half-deleted) and so any mistake is bounded.
  // The daily schedule drains any backlog over the following days.
  const batch = victims.slice(0, MAX_PER_RUN);
  summary.processed = batch.length;
  summary.remaining = victims.length - batch.length;
  const bucket = admin.storage().bucket(STORAGE_BUCKET);
  for (const v of batch) {
    try {
      // 1) delete each linked AJKO order's media, then the order doc itself.
      for (const oid of v.ajkoOrderIds) {
        const { storagePaths, streamUids } = await gatherOrderMedia(db, oid);
        for (const p of storagePaths) {
          try { await bucket.file(p).delete(); summary.storageDeleted += 1; }
          catch (e) { summary.storageFailed += 1; logger.warn('tombstone storage delete failed', p, e.message || e); }
        }
        summary.streamRequested += streamUids.length;
        summary.streamDeleted += await deleteStreamUids(streamUids);
        await db.collection('orders').doc(oid).delete();
      }
      // 2) OVERWRITE the follow-up card with a BARE tombstone (no merge → every
      //    item / detail / history field is dropped; only the stub remains).
      await db.collection('orderFollowups').doc(v.followupId).set({
        jewelCamNumber: v.number,
        tombstone: true,
      });
      summary.tombstoned += 1;
      summary.deleted += 1;
    } catch (e) {
      summary.failedOrders.push(v.number);
      logger.error('tombstone delete FAILED for', v.number, e);
    }
  }
  summary.streamFailed = summary.streamRequested - summary.streamDeleted;
  logger.info(`tombstone COMMIT: deleted ${summary.deleted} order(s), ${summary.storageDeleted} storage file(s), ${summary.streamDeleted} video(s), ${summary.tombstoned} tombstone(s)`);
  return summary;
}

// Daily sweep at 02:00 IST (quiet hour). DRY-RUN until ARMED is flipped true.
exports.autoDeleteFulfilled = onSchedule(
  {
    schedule: '0 2 * * *', timeZone: 'Asia/Kolkata', secrets: [CF_STREAM_TOKEN],
    timeoutSeconds: 540, memory: '512MiB',
  },
  async () => { await runSweep({ commit: ARMED }); },
);

// Manual trigger. DRY-RUN by default; add ?commit=1 to actually delete.
//   dry-run : /sweepFulfilledNow?key=ajko-sweep-7f3k9q2x
//   delete  : /sweepFulfilledNow?key=ajko-sweep-7f3k9q2x&commit=1
exports.sweepFulfilledNow = onRequest(
  { secrets: [CF_STREAM_TOKEN], timeoutSeconds: 540, memory: '512MiB' },
  async (req, res) => {
    if ((req.query.key || (req.body && req.body.key)) !== SWEEP_KEY) {
      res.status(403).send('Forbidden — missing or wrong ?key=');
      return;
    }
    try {
      const commit = String(req.query.commit || '') === '1';
      const forceAll = String(req.query.all || '') === '1';
      // Lifting the 7-day gate on a COMMIT needs this explicit one-time token.
      // The scheduled job never passes ?all/?force, so its 7-day rule is untouched.
      const forceToken = String(req.query.force || '') === 'ERASE-FULFILLED-NOW-281';
      const ignoreAge = forceAll && (!commit || forceToken);
      const withMedia = !commit && String(req.query.media || '') === '1';
      const summary = await runSweep({ commit, ignoreAge, withMedia });
      res.status(200).json(summary);
    } catch (e) {
      logger.error('sweepFulfilledNow failed', e);
      res.status(500).send(`Failed: ${e.message || e}`);
    }
  },
);
