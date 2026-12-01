/**
 * AJKO — self-managed image thumbnails (replaces the deprecated Resize-Images
 * extension).  [ADDITIVE — purely per-file]
 *
 * For every order image uploaded to `orders/`, generate TWO size variants —
 * 100x100 and 400x400 — stored BESIDE the original with a `_WxH` suffix
 * (orders/abc.jpg → orders/abc_100x100.jpg, orders/abc_400x400.jpg), matching
 * the app's `thumbPathFor` helper exactly. The original is never altered/renamed.
 *
 * IMAGE INTEGRITY (highest priority): this is PURELY PER-FILE and path-derived.
 * It NEVER reads or writes any Firestore order document, so `order.images` links
 * stay byte-identical, and a thumbnail is always the smaller copy of its OWN
 * original in the SAME folder — images can never cross-wire between orders.
 * Skips files that already carry a `_WxH` suffix (no re-processing / no loop).
 */
const { onObjectFinalized } = require('firebase-functions/v2/storage');
const { onRequest } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin'); // already initializeApp()'d in index.js
const sharp = require('sharp');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

const STORAGE_BUCKET = 'ajko-48799.firebasestorage.app';
// MUST match the app's THUMB_SIZES / thumbPathFor (src/utils/upload.js).
const SIZES = [{ w: 100, h: 100 }, { w: 400, h: 400 }];
const BACKFILL_KEY = 'ajko-thumbs-7f3k9q2x';

// Is this storage path already a generated variant (…_WxH.ext)?
function isThumbPath(p) {
  return /_\d+x\d+\.[^./]+$/.test(String(p || ''));
}
// orders/abc.jpg + 100x100 → orders/abc_100x100.jpg (suffix before the extension).
function thumbPathOf(origPath, w, h) {
  return String(origPath).replace(/(\.[^./]+)$/, `_${w}x${h}$1`);
}

// Generate the missing size variants for ONE storage object, each written beside
// its own original. Idempotent (skips variants that already exist). Never touches
// the original or any Firestore doc. Returns { made, skipped }.
async function makeThumbs(bucket, filePath, contentType) {
  if (!filePath || !filePath.startsWith('orders/')) return { made: 0, skipped: 'not-orders' };
  if (isThumbPath(filePath)) return { made: 0, skipped: 'is-variant' };
  if (!String(contentType || '').startsWith('image/')) return { made: 0, skipped: 'not-image' };

  // Which variants are still missing?
  const todo = [];
  for (const { w, h } of SIZES) {
    const tp = thumbPathOf(filePath, w, h);
    // eslint-disable-next-line no-await-in-loop
    const [exists] = await bucket.file(tp).exists();
    if (!exists) todo.push({ w, h, tp });
  }
  if (!todo.length) return { made: 0, skipped: 'exists' };

  const stamp = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const tmpIn = path.join(os.tmpdir(), `thin_${stamp}`);
  await bucket.file(filePath).download({ destination: tmpIn });
  let made = 0;
  try {
    for (const { w, h, tp } of todo) {
      const tmpOut = `${tmpIn}_${w}x${h}.jpg`;
      // fit:inside + withoutEnlargement → preserve aspect, never upscale, no crop.
      // eslint-disable-next-line no-await-in-loop
      await sharp(tmpIn).rotate().resize(w, h, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 72 }).toFile(tmpOut);
      // eslint-disable-next-line no-await-in-loop
      await bucket.upload(tmpOut, {
        destination: tp,
        metadata: {
          contentType: 'image/jpeg',
          cacheControl: 'public, max-age=31536000, immutable',
          // own download token so the app's getDownloadURL() can resolve it.
          metadata: { firebaseStorageDownloadTokens: crypto.randomUUID() },
        },
      });
      try { fs.unlinkSync(tmpOut); } catch (e) { /* noop */ }
      made += 1;
    }
  } finally {
    try { fs.unlinkSync(tmpIn); } catch (e) { /* noop */ }
  }
  return { made };
}

// NEW uploads → both variants, automatically, beside their own original.
exports.generateThumbnails = onObjectFinalized(
  // The Storage trigger must live in the bucket's region (us-east1).
  { bucket: STORAGE_BUCKET, region: 'us-east1', memory: '512MiB', timeoutSeconds: 120 },
  async (event) => {
    const filePath = event.data && event.data.name;
    const contentType = event.data && event.data.contentType;
    if (!filePath) return;
    try {
      const bucket = admin.storage().bucket(STORAGE_BUCKET);
      const r = await makeThumbs(bucket, filePath, contentType);
      if (r.made) logger.info(`thumbnails: +${r.made} for ${filePath}`);
    } catch (e) {
      logger.error('thumbnail generation failed', filePath, e);
    }
  },
);

// Key-gated backfill for existing images. Paginated (pass ?pageToken=…), batched,
// idempotent. ?dryRun=1 just counts. Reads/writes Storage only — never Firestore.
exports.backfillThumbnails = onRequest(
  { memory: '1GiB', timeoutSeconds: 540 },
  async (req, res) => {
    if ((req.query.key || (req.body && req.body.key)) !== BACKFILL_KEY) {
      res.status(403).send('Forbidden — missing or wrong ?key=');
      return;
    }
    const dryRun = String(req.query.dryRun || '') === '1';
    const limit = Math.min(parseInt(req.query.limit || '120', 10) || 120, 400);
    const pageToken = req.query.pageToken || undefined;
    try {
      const bucket = admin.storage().bucket(STORAGE_BUCKET);
      const [files, nextQuery] = await bucket.getFiles({
        prefix: 'orders/', maxResults: limit, pageToken, autoPaginate: false,
      });
      let imageCandidates = 0; let processed = 0; let thumbnailsMade = 0; let alreadyHad = 0; let skipped = 0;
      for (const f of files) {
        const p = f.name;
        const ct = (f.metadata && f.metadata.contentType) || '';
        if (isThumbPath(p)) { skipped += 1; continue; } // an already-generated variant
        if (!String(ct).startsWith('image/')) { skipped += 1; continue; }
        imageCandidates += 1;
        if (dryRun) continue;
        // eslint-disable-next-line no-await-in-loop
        const r = await makeThumbs(bucket, p, ct);
        processed += 1;
        thumbnailsMade += r.made;
        if (r.skipped === 'exists') alreadyHad += 1;
      }
      res.status(200).json({
        mode: dryRun ? 'DRY-RUN' : 'BACKFILL',
        scannedObjects: files.length,
        imageCandidates,
        processed,
        thumbnailsMade,
        alreadyHad,
        skipped,
        nextPageToken: (nextQuery && nextQuery.pageToken) || null,
      });
    } catch (e) {
      logger.error('backfillThumbnails failed', e);
      res.status(500).send(`Failed: ${e.message || e}`);
    }
  },
);
