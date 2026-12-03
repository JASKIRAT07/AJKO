import { criticalSegments, fuStage } from './followups';
import { formatDate } from './format';
import { thumbUrl } from './upload';

// Shared definition so the on-screen report and the PDF are identical.
export const SECTIONS = [
  { key: 'overdue', label: 'Overdue (<= 2 days)', emoji: '⚠️' },
  { key: 'due_today', label: 'Due today', emoji: '📅' },
  { key: 'due_soon', label: 'Due in next 2 days', emoji: '🔜' },
  { key: 'urgent', label: 'Urgent', emoji: '⭐' },
];
const PRIORITY = ['overdue', 'due_today', 'due_soon', 'urgent'];

// Group the daily-critical orders into ONE section each (highest priority), so
// nothing is listed twice. Soonest-due first within a section.
export function groupCritical(followups = []) {
  const now = new Date();
  const g = { overdue: [], due_today: [], due_soon: [], urgent: [] };
  followups.forEach((f) => {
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

// Re-encode any image (png/webp/jpeg) to a small JPEG data URL so jsPDF always
// accepts it. Source is a same-origin data URL, so the canvas is never tainted.
const reencodeJpeg = (dataUrl) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => {
    try {
      const max = 220;
      const scale = Math.min(1, max / Math.max(img.width || max, img.height || max));
      const w = Math.max(1, Math.round((img.width || max) * scale));
      const h = Math.max(1, Math.round((img.height || max) * scale));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); // flatten any transparency
      ctx.drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL('image/jpeg', 0.82));
    } catch (e) { reject(e); }
  };
  img.onerror = reject;
  img.src = dataUrl;
});

function fetchImg(url) {
  if (imgCache.has(url)) return Promise.resolve(imgCache.get(url));
  return (async () => {
    let out = null;
    try {
      const small = await thumbUrl(url, 'sm').catch(() => url);
      const res = await fetch(small);
      const blob = await res.blob();
      if (blob.type.startsWith('image')) {
        const raw = await blobToDataUrl(blob);
        out = await reencodeJpeg(raw).catch(() => null);
      }
    } catch (e) { out = null; }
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
  const PW = 210; const PH = 297; const M = 12;
  let y = M;

  const now = new Date();
  const stamp = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  // Header
  doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(28, 25, 23);
  doc.text('Critical Orders', M, y + 2); y += 7;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(120, 113, 108);
  doc.text(`${stamp} IST  -  ${g.total} order${g.total === 1 ? '' : 's'}  -  overdue <=2d / due today / due in 2d / urgent`, M, y); y += 3;
  doc.setDrawColor(28, 25, 23); doc.setLineWidth(0.5); doc.line(M, y, PW - M, y); y += 6;

  if (!g.total) {
    doc.setFontSize(12); doc.setTextColor(120, 113, 108);
    doc.text('Nothing critical or urgent right now.', M, y + 6);
  }

  const ensure = (h) => { if (y + h > PH - M) { doc.addPage(); y = M; } };

  SECTIONS.forEach((s) => {
    const list = g[s.key];
    if (!list.length) return;
    ensure(12);
    // Section header bar
    doc.setFillColor(244, 242, 239); doc.rect(M, y, PW - 2 * M, 8, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(28, 25, 23);
    doc.text(`${s.label}  (${list.length})`, M + 3, y + 5.5); // no emoji: jsPDF core fonts can't render them
    y += 11;

    list.forEach((f) => {
      const rowH = 19;
      ensure(rowH);
      const x0 = M;
      const thumbW = 15;
      // Thumbnail
      const it = (f.activeItems || []).find((x) => x.orderId && images[x.orderId]);
      const du = it ? dataUrls.get(images[it.orderId]) : null;
      if (du) {
        try { doc.addImage(du, 'JPEG', x0, y, thumbW, thumbW); } catch (e) { /* skip bad image */ }
      } else {
        doc.setDrawColor(220, 215, 210); doc.setLineWidth(0.3); doc.rect(x0, y, thumbW, thumbW);
      }
      const tx = x0 + thumbW + 4;
      const tw = PW - M - tx;
      // Line 1: number + urgent + stage (stage right-aligned)
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(28, 25, 23);
      doc.text(`Jewelkam ${f.jewelCamNumber}`, tx, y + 4);
      let lx = tx + doc.getTextWidth(`Jewelkam ${f.jewelCamNumber}`) + 3;
      if (f.urgent) { doc.setFontSize(8.5); doc.setTextColor(180, 83, 9); doc.text('* URGENT', lx, y + 4); }
      const st = fuStage(f.repStage); const [r, gg, b] = hex(st.color);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(r, gg, b);
      doc.text(st.label, PW - M, y + 4, { align: 'right' });
      // Line 2: item names
      const names = (f.activeItems || []).map((x) => x.name).filter(Boolean).join(', ') || '-';
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(50, 46, 43);
      doc.text(doc.splitTextToSize(names, tw)[0] || '-', tx, y + 9);
      // Line 3: AO/supplier · Due · nickname
      const det = (f.activeItems || [])
        .map((x) => [x.appOrderNo, x.supplierCode].filter(Boolean).join(' / '))
        .filter(Boolean).join('   ');
      const due = `Due: ${typeof f.dueMs === 'number' ? formatDate(f.dueMs) : '-'}`;
      const nick = f.nickname ? `  "${f.nickname}"` : '';
      doc.setFontSize(8.5); doc.setTextColor(120, 113, 108);
      doc.text(doc.splitTextToSize(`${det ? det + '    ' : ''}${due}${nick}`, tw)[0], tx, y + 14);
      // Divider
      doc.setDrawColor(235, 232, 229); doc.setLineWidth(0.2); doc.line(x0, y + rowH - 1.5, PW - M, y + rowH - 1.5);
      y += rowH;
    });
    y += 2;
  });

  onProgress(100);
  return doc.output('blob');
}
