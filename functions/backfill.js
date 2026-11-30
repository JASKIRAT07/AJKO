/**
 * AJKO — one-time BACKFILL: set metal = "Gold" on existing AJKO orders that
 * have no metal yet.  [ADDITIVE, one-shot, idempotent]
 *
 * - Touches ONLY the `orders` collection — these ARE the AJKO (app-created)
 *   orders. Non-AJKO / manual tracker orders live in `orderFollowups` and are
 *   NEVER read or written here, so they stay untouched by construction.
 * - Sets metal only where it's currently empty/unset. Never overwrites an order
 *   that already has a metal value.
 * - Key-gated. Supports ?dryRun=true to COUNT first without writing anything.
 *   Running it again after it completes is harmless (nothing left to set).
 */
const { onRequest } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');

const BACKFILL_KEY = 'ajko-backfill-gold-7f3k9q2x';

exports.backfillAjkoMetalGold = onRequest(async (req, res) => {
  const key = req.query.key || (req.body && req.body.key);
  if (key !== BACKFILL_KEY) {
    res.status(403).send('Forbidden — missing or wrong ?key=');
    return;
  }
  const dryRun = String(req.query.dryRun || '').toLowerCase() === 'true' || String(req.query.dry || '') === '1';
  try {
    const db = admin.firestore();
    const snap = await db.collection('orders').get();
    let alreadyHadMetal = 0;
    let deletedAmongEmpty = 0;
    const targets = [];
    snap.docs.forEach((d) => {
      const m = d.data().metal;
      if (m && String(m).trim()) { alreadyHadMetal += 1; return; } // never overwrite
      if (d.data().deleted) deletedAmongEmpty += 1;
      targets.push(d.ref);
    });

    let backfilled = 0;
    if (!dryRun) {
      for (let i = 0; i < targets.length; i += 450) {
        const batch = db.batch();
        const slice = targets.slice(i, i + 450);
        slice.forEach((ref) => batch.update(ref, { metal: 'Gold' }));
        await batch.commit();
        backfilled += slice.length;
      }
    }

    const out = {
      scope: 'orders (AJKO only) — orderFollowups/manual NOT touched',
      dryRun,
      totalAjkoOrders: snap.size,
      alreadyHadMetal, //   left exactly as-is
      emptyMetal: targets.length, // candidates
      deletedAmongEmpty, // soft-deleted orders included in the empty count
      backfilledToGold: dryRun ? 0 : backfilled,
    };
    logger.info('backfillAjkoMetalGold', out);
    res.status(200).json(out);
  } catch (e) {
    logger.error('backfillAjkoMetalGold failed', e);
    res.status(500).send(`Failed: ${e.message || e}`);
  }
});
