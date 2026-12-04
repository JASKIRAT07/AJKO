import { criticalSegments, fuStage } from './followups';
import { formatDate } from './format';
import { thumbUrl } from './upload';

// Shared definition so the on-screen report and the PDF are identical.
export const SECTIONS = [
  { key: 'overdue', label: 'Overdue (<= 10 days)', emoji: '⚠️' },
  { key: 'due_today', label: 'Due today', emoji: '📅' },
  { key: 'due_soon', label: 'Due in next 3 days', emoji: '🔜' },
  { key: 'urgent', label: 'Urgent', emoji: '⭐' },
];
const PRIORITY = ['overdue', 'due_today', 'due_soon', 'urgent'];

// Group the daily-critical orders into ONE section each (highest priority), so
// nothing is listed twice. Soonest-due first within a section.
export function groupCritical(followups = []) {
  const now = new Date();
  const g = { overdue: [], due_today: [], due_soon: [], urgent: [] };
  followups.forEach((f) => {
    if (f.atRest) return; // on hold / PK / future-scheduled → off the list, like the UI
    const segs = criticalSegments(f, now);
    const seg = PRIORITY.find((p) => segs.includes(p));
    if (seg) g[seg].push(f);
  });
  const byDue = (a, b) => (a.dueMs == null ? Infinity : a.dueMs) - (b.dueMs == null ? Infinity : b.dueMs);
  Object.values(g).forEach((arr) => arr.sort(byDue));
  g.total = SECTIONS.reduce((n, s) => n + g[s.key].length, 0);
  return g;
}

// ---- PDF ------------------------------------------------------------------

// Cache fetched thumbnails as data URLs (per session) so re-opening is instant.
const imgCache = new Map();

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(blob);
});

// Re-encode any image (png/webp/jpeg) to a SQUARE, card-size JPEG (cover-crop) so
// jsPDF always accepts it and the PDF grid stays tidy. Source is a same-origin
// data URL, so the canvas is never tainted.
const reencodeJpeg = (dataUrl) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => {
    try {
      const S = 360; // output square px (card size, sharp when printed)
      const c = document.createElement('canvas');
      c.width = S; c.height = S;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, S, S); // flatten transparency
      const iw = img.width || S; const ih = img.height || S;
      const side = Math.min(iw, ih);           // cover-crop: take the center square
      const sx = (iw - side) / 2; const sy = (ih - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, 0, 0, S, S);
      resolve(c.toDataURL('image/jpeg', 0.85));
    } catch (e) { reject(e); }
  };
  img.onerror = reject;
  img.src = dataUrl;
});

function fetchImg(url) {
  if (imgCache.has(url)) return Promise.resolve(imgCache.get(url));
  return (async () => {
    let out = null;
    // Fetch the ORIGINAL image URL (card size) — the same URL the order-share
    // uses, which has working CORS. The 'sm' thumbnail variant was often
    // CORS-blocked / ungenerated, so images came out blank. Re-encode to a
    // card-size JPEG via canvas so jsPDF always accepts it.
    const candidates = [url]; // original (card-size) first — proven CORS-OK
    try { const s = await thumbUrl(url, 'md').catch(() => null); if (s && s !== url) candidates.push(s); } catch (e) { /* ignore */ }
    for (const src of candidates) {
      try {
        const res = await fetch(src);
        const blob = await res.blob();
        if (!blob.type.startsWith('image')) continue;
        const raw = await blobToDataUrl(blob);
        out = await reencodeJpeg(raw).catch(() => null);
        if (out) break;
      } catch (e) { /* try next candidate */ }
    }
    imgCache.set(url, out);
    return out;
  })();
}

const hex = (h, d) => {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : (d || [60, 60, 60]);
};

// Build the Critical-orders PDF. onProgress(pct 0..100) drives the loading bar.
export async function buildCriticalPdf(followups, images = {}, onProgress = () => {}) {
  onProgress(5);
  const g = groupCritical(followups);

  // Collect the first image of each order and pre-fetch them all (the slow part).
  const rows = [];
  SECTIONS.forEach((s) => g[s.key].forEach((f) => rows.push({ seg: s.key, f })));
  const thumbTargets = rows.map(({ f }) => {
    const it = (f.activeItems || []).find((x) => x.orderId && images[x.orderId]);
    return it ? images[it.orderId] : null;
  });
  const uniqueUrls = [...new Set(thumbTargets.filter(Boolean))];

  let done = 0;
  const dataUrls = new Map();
  await Promise.all(uniqueUrls.map(async (u) => {
    dataUrls.set(u, await fetchImg(u));
    done += 1;
    onProgress(5 + Math.round((done / Math.max(1, uniqueUrls.length)) * 75)); // 5 -> 80
  }));

  onProgress(82);
  const { jsPDF } = await import('jspdf'); // lazy — keeps the main bundle light
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const PW = 210; const PH = 297; const M = 14; // generous A4 margins, nothing cut off
  const RIGHT = PW - M;
  const BOTTOM = PH - 16; // leave room for the footer
  let y = M;

  const now = new Date();
  const stamp = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  // ---- Header (first page) ----
  doc.setFont('helvetica', 'bold'); doc.setFontSize(19); doc.setTextColor(28, 25, 23);
  doc.text('Critical Orders', M, y + 4); y += 9;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(120, 113, 108);
  doc.text(`${stamp} IST   -   ${g.total} order${g.total === 1 ? '' : 's'}   -   overdue <=10d / due today / due in 3d / urgent`, M, y); y += 3;
  doc.setDrawColor(28, 25, 23); doc.setLineWidth(0.6); doc.line(M, y, RIGHT, y); y += 7;

  if (!g.total) {
    doc.setFontSize(12); doc.setTextColor(120, 113, 108);
    doc.text('Nothing critical or urgent right now.', M, y + 6);
  }

  // Continuous flow — a new page is started ONLY when the current one is full,
  // never per segment. Segment headers flow inline to save paper.
  const ensure = (h) => { if (y + h > BOTTOM) { doc.addPage(); y = M; } };

  SECTIONS.forEach((s) => {
    const list = g[s.key];
    if (!list.length) return;
    ensure(13 + 30); // keep a header with at least its first row
    // Inline section header bar
    doc.setFillColor(244, 242, 239); doc.rect(M, y, PW - 2 * M, 8.5, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); doc.setTextColor(28, 25, 23);
    doc.text(`${s.label}   (${list.length})`, M + 3, y + 5.8); // no emoji: core fonts can't draw them
    y += 12;

    list.forEach((f) => {
      const rowH = 30; // card-size row
      const imgW = 26;
      ensure(rowH);
      const x0 = M;
      // Card-size image (cover-cropped square), or a light placeholder box.
      const it = (f.activeItems || []).find((x) => x.orderId && images[x.orderId]);
      const du = it ? dataUrls.get(images[it.orderId]) : null;
      if (du) {
        try { doc.addImage(du, 'JPEG', x0, y, imgW, imgW); } catch (e) { /* skip bad image */ }
      } else {
        doc.setDrawColor(220, 215, 210); doc.setLineWidth(0.3); doc.rect(x0, y, imgW, imgW);
        doc.setFontSize(7); doc.setTextColor(170, 162, 155); doc.text('no image', x0 + imgW / 2, y + imgW / 2, { align: 'center' });
      }
      const tx = x0 + imgW + 6;
      const tw = RIGHT - tx;
      // Line 1: Jewelkam number + urgent marker; stage right-aligned.
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(28, 25, 23);
      doc.text(`Jewelkam ${f.jewelCamNumber}`, tx, y + 5);
      if (f.urgent) {
        const lx = tx + doc.getTextWidth(`Jewelkam ${f.jewelCamNumber}`) + 4;
        doc.setFontSize(9); doc.setTextColor(180, 83, 9); doc.text('* URGENT', lx, y + 5);
      }
      const st = fuStage(f.repStage); const [r, gg, b] = hex(st.color);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(r, gg, b);
      doc.text(st.label, RIGHT, y + 5, { align: 'right' });
      // Line 2: item name(s)
      const names = (f.activeItems || []).map((x) => x.name).filter(Boolean).join(', ') || '-';
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(40, 37, 34);
      doc.text(doc.splitTextToSize(names, tw)[0] || '-', tx, y + 12);
      // Line 3: AO number / supplier
      const det = (f.activeItems || [])
        .map((x) => [x.appOrderNo, x.supplierCode].filter(Boolean).join(' / '))
        .filter(Boolean).join('     ');
      doc.setFontSize(9); doc.setTextColor(90, 84, 79);
      doc.text(doc.splitTextToSize(det || '-', tw)[0], tx, y + 18);
      // Line 4: Due date + nickname
      const due = `Due: ${typeof f.dueMs === 'number' ? formatDate(f.dueMs) : '-'}`;
      const nick = f.nickname ? `     "${f.nickname}"` : '';
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(120, 113, 108);
      doc.text(doc.splitTextToSize(`${due}${nick}`, tw)[0], tx, y + 24);
      // Row divider
      doc.setDrawColor(235, 232, 229); doc.setLineWidth(0.2); doc.line(x0, y + rowH - 2, RIGHT, y + rowH - 2);
      y += rowH;
    });
    y += 3;
  });

  // ---- Footer on every page: title (left) + page X of Y (right) ----
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(150, 143, 137);
    doc.text('AJKO - Critical Orders', M, PH - 8);
    doc.text(`Page ${p} of ${pages}`, RIGHT, PH - 8, { align: 'right' });
  }

  onProgress(100);
  return doc.output('blob');
}
