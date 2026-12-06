import {
  criticalDueKind, fuStage, istDayIndex, OVERDUE_WINDOW_DAYS, DUE_SOON_WINDOW_DAYS,
} from './followups';
import { formatDate } from './format';
import { thumbUrl } from './upload';

// ===========================================================================
// Shared report model — used by BOTH the on-screen preview (CriticalReport.js),
// the client PDF (below) and the SERVER PDF (functions/reportPdf.js), so all
// three are identical. Two variants:
//   • 'daily' — full internal critical report (warm theme, vendor grouping,
//     last-2 history, AO numbers, metal·colour chip).
//   • 'stch'  — vendor-safe report for one vendor (default STCH): ONLY that
//     vendor's open/pending orders, metal·colour·specs chip, actual stage, due.
//     HIDES history, assignee, AO number and anything past Shop ready.
// Reports READ orders/followups only — they never write.
// ===========================================================================

// Daily sections (one bucket per order — highest priority wins, nothing twice).
export const DAILY_SECTIONS = [
  { key: 'overdue', label: 'Overdue', emoji: '⚠️', color: '#C0392B' },
  { key: 'due_today', label: 'Due today', emoji: '📅', color: '#B7791F' },
  { key: 'due_soon', label: `Due in ${DUE_SOON_WINDOW_DAYS} days`, emoji: '🔜', color: '#1B6FB3' },
  { key: 'urgent', label: 'Urgent', emoji: '⭐', color: '#8A4FD6' },
];

// STCH (vendor-safe) stages that may be shown — stages where the piece is still
// WITH the vendor: New → Vendor ready. Shop ready (back with the shop) and
// anything past it, plus every tracker-only status (PK / On hold / Cancelled),
// are excluded.
const VENDOR_OPEN_STAGES = ['new_order', 'team_processed', 'vendor_processed', 'vendor_ready'];

// ---- small display helpers ------------------------------------------------
export function dueDaysInfo(dueMs, now = new Date()) {
  if (typeof dueMs !== 'number') return { overdue: false, days: null };
  const diff = istDayIndex(dueMs) - istDayIndex((now instanceof Date ? now : new Date(now)).getTime());
  return { overdue: diff < 0, days: diff };
}
// Short due label for the card's top-right block. 'stch' says "late", daily "overdue".
export function dueLabel(dueMs, variant = 'daily', now = new Date()) {
  const { overdue, days } = dueDaysInfo(dueMs, now);
  if (days == null) return '';
  if (overdue) return `${-days}d ${variant === 'stch' ? 'late' : 'overdue'}`;
  if (days === 0) return 'today';
  return `${days}d left`;
}

// metal (+ gold-tone colour for Diamond, lower-cased). Prefers the live order doc.
export function metalColorText(od, item) {
  const metal = (od && od.metal) || (item && item.metal) || '';
  const color = od && od.metal === 'Diamond' ? (od.diamondColor || '') : '';
  return [metal, color.toLowerCase()].filter(Boolean).join(' · ');
}
// Vendor-facing making spec — purity, carat/pointer (Diamond) or weight, size…
export function specsText(od) {
  if (!od) return '';
  const p = [];
  if (od.purity) p.push(String(od.purity));
  if (od.metal === 'Diamond') {
    if (od.diamondCarat) p.push(`${od.diamondCarat}ct`);
    if (od.pointerWeight) p.push(`${od.pointerWeight}pt`);
  } else if (od.weight) p.push(`${od.weight}g`);
  if (od.size) p.push(`size ${od.size}`);
  if (od.width) p.push(`w ${od.width}`);
  if (od.pieces) p.push(`×${od.pieces}`);
  return p.join(' · ');
}

// Last 2 real history steps (newest first). Daily report only.
const ACTION_EMOJI = { Called: '📞', Messaged: '💬' };
// Stage-change entries contain a Unicode arrow "→" which the PDF core font can't
// draw (it renders as "!'" garbage and corrupts the whole line). Normalise every
// arrow to a PDF-safe ASCII "->" at the data layer, so screen + both PDFs match.
export const cleanArrows = (s) => String(s || '').replace(/\s*(?:→|⟶|➔|➜|⇒|=>)\s*/g, ' -> ');
export function last2History(f) {
  return (f.history || [])
    .filter((h) => h && (h.action || h.result || h.stageChange))
    .slice()
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    .slice(0, 2)
    .map((h) => ({
      who: h.byName || h.by || '—',
      date: h.timestamp ? formatDate(h.timestamp) : '',
      result: cleanArrows(String(h.result || '').trim() || h.action || h.stageChange || ''),
      emoji: ACTION_EMOJI[h.action] || '📝',
    }));
}

// Representative vendor for a (possibly multi-item) order card.
export function vendorOf(f) {
  const items = f.activeItems || [];
  const rep = items.find((it) => it.stage === f.repStage && it.supplierCode);
  if (rep) return rep.supplierCode;
  const any = items.find((it) => it.supplierCode);
  return any ? any.supplierCode : 'No vendor';
}


// Last 2 history steps for ONE item (newest first) — for the item-level daily card.
function last2HistoryForItem(f, letter) {
  return (f.history || [])
    .filter((h) => h && h.itemLetter === letter && (h.action || h.result || h.stageChange))
    .slice()
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    .slice(0, 2)
    .map((h) => ({
      who: h.byName || h.by || '—',
      date: h.timestamp ? formatDate(h.timestamp) : '',
      result: cleanArrows(String(h.result || '').trim() || h.action || h.stageChange || ''),
    }));
}

// One daily card = ONE item (item-level, internal — identical selection to the
// dashboard). Shows AO, SP (channel), metal·colour, the item's stage/due and its
// own last-2 history. All vendors (STCH included — the daily report is internal).
function dailyItemCard(f, item, orders, images) {
  const od = item.orderId ? orders[item.orderId] : null;
  const st = fuStage(item.stage);
  return {
    key: `${f.id}_${item.letter}`,
    number: f.jewelCamNumber || f.id,
    name: item.name || '—',
    ao: item.appOrderNo || '',
    vendor: item.supplierCode || 'No vendor',
    urgent: !!f.urgent,
    stageLabel: st.label,
    stageColor: st.color,
    chip: metalColorText(od, item),
    dueMs: typeof item.dueDate === 'number' ? item.dueDate : null,
    history: last2HistoryForItem(f, item.letter),
    imgOrderId: (item.orderId && images && images[item.orderId]) ? item.orderId : null,
  };
}

// One STCH card = one STCH item (item-level, vendor-safe). Built from scratch
// with ONLY vendor-safe fields — no history, no assignee, no AO, no notes.
function vendorCard(f, item, orders, images) {
  const od = item.orderId ? orders[item.orderId] : null;
  const st = fuStage(item.stage);
  const chip = [metalColorText(od, item), specsText(od)].filter(Boolean).join(' · ');
  return {
    key: `${f.id}_${item.letter}`,
    number: f.jewelCamNumber || f.id,
    name: item.name || '—',
    ao: item.appOrderNo || '', // vendor can see their own AO in-app, so it's safe here
    vendor: item.supplierCode || '',
    urgent: false,
    stageLabel: st.label,
    stageColor: st.color,
    chip,
    dueMs: typeof item.dueDate === 'number' ? item.dueDate : f.dueMs,
    history: [],
    imgOrderId: (item.orderId && images && images[item.orderId]) ? item.orderId : null,
  };
}

// Build the grouped model for a report.
export function groupReport(followups = [], {
  orders = {}, images = {}, variant = 'daily', vendor = 'STCH', now = new Date(),
} = {}) {
  const byDue = (a, b) => (a.dueMs == null ? Infinity : a.dueMs) - (b.dueMs == null ? Infinity : b.dueMs);

  if (variant === 'stch') {
    // SAME critical window as the daily report (overdue ≤ OVERDUE_WINDOW_DAYS,
    // due today, due within DUE_SOON_WINDOW_DAYS, plus urgent), just for STCH's
    // own items — so STCH no longer shows far-overdue (150+ day) orders.
    const bySeg = {
      overdue: [], due_today: [], due_soon: [], urgent: [],
    };
    (followups || []).forEach((f) => {
      if (f.atRest || f.removed || f.closed) return; // same order-level exclusions as daily
      (f.activeItems || []).forEach((it) => {
        if (it.supplierCode !== vendor) return;
        if (!VENDOR_OPEN_STAGES.includes(it.stage)) return; // vendor-safe stages (no Shop ready+)
        const dueMs = typeof it.dueDate === 'number' ? it.dueDate : f.dueMs;
        const seg = criticalDueKind({ dueMs }, now) || (f.urgent ? 'urgent' : null);
        if (!seg) return;
        bySeg[seg].push(vendorCard(f, it, orders, images));
      });
    });
    const sections = DAILY_SECTIONS.map((s) => {
      const rows = bySeg[s.key];
      if (!rows.length) return null;
      rows.sort(byDue);
      return {
        key: s.key, label: s.label, emoji: s.emoji, color: s.color, count: rows.length, rows,
      };
    }).filter(Boolean);
    const counts = {
      overdue: bySeg.overdue.length, due_today: bySeg.due_today.length, due_soon: bySeg.due_soon.length, urgent: bySeg.urgent.length,
    };
    return {
      variant, vendor, sections, total: Object.values(counts).reduce((n, v) => n + v, 0), counts,
    };
  }

  // DAILY (internal) — ITEM-LEVEL across ALL vendors (same item selection as the
  // dashboard: each item qualifies on its OWN due date, stages New → Vendor
  // ready), then within each segment GROUPED BY VENDOR. So a non-STCH item inside
  // an STCH-led order (e.g. AO-460) shows under its own vendor's sub-group.
  const bySeg = {
    overdue: [], due_today: [], due_soon: [], urgent: [],
  };
  (followups || []).forEach((f) => {
    if (f.atRest || f.removed || f.closed) return;
    (f.activeItems || []).forEach((it) => {
      if (it.supplierCode === 'STCH') return; // STCH items live ONLY in the STCH report
      if (!VENDOR_OPEN_STAGES.includes(it.stage)) return; // New → Vendor ready
      const dueMs = typeof it.dueDate === 'number' ? it.dueDate : null;
      const seg = criticalDueKind({ dueMs }, now) || (f.urgent ? 'urgent' : null);
      if (!seg) return;
      bySeg[seg].push(dailyItemCard(f, it, orders, images));
    });
  });
  const sections = DAILY_SECTIONS.map((s) => {
    const cards = bySeg[s.key];
    if (!cards.length) return null;
    const vmap = {};
    cards.forEach((c) => { (vmap[c.vendor] = vmap[c.vendor] || []).push(c); });
    const vendors = Object.keys(vmap)
      .sort((a, b) => a.localeCompare(b))
      .map((v) => ({ vendor: v, rows: vmap[v].sort(byDue) }));
    return {
      key: s.key, label: s.label, emoji: s.emoji, color: s.color, count: cards.length, vendors,
    };
  }).filter(Boolean);
  const counts = {
    overdue: bySeg.overdue.length, due_today: bySeg.due_today.length, due_soon: bySeg.due_soon.length, urgent: bySeg.urgent.length,
  };
  return {
    variant, sections, total: Object.values(counts).reduce((n, v) => n + v, 0), counts,
  };
}

export const WINDOW_NOTE = `overdue ≤${OVERDUE_WINDOW_DAYS}d · due today · due in ${DUE_SOON_WINDOW_DAYS}d · urgent`;

// ===========================================================================
// PDF ----------------------------------------------------------------------
// Warm, print-ready, continuous flow (no page-per-segment). Doubled images.
// ===========================================================================

const imgCache = new Map();
const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(blob);
});
const reencodeJpeg = (dataUrl) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => {
    try {
      const S = 560; // sharper for the 2x (52mm) card image
      const c = document.createElement('canvas');
      c.width = S; c.height = S;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, S, S);
      const iw = img.width || S; const ih = img.height || S;
      const side = Math.min(iw, ih);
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
    const candidates = [url];
    try { const s = await thumbUrl(url, 'md').catch(() => null); if (s && s !== url) candidates.push(s); } catch (e) { /* ignore */ }
    for (const src of candidates) {
      try {
        const res = await fetch(src);
        const blob = await res.blob();
        if (!blob.type.startsWith('image')) continue;
        const raw = await blobToDataUrl(blob);
        out = await reencodeJpeg(raw).catch(() => null);
        if (out) break;
      } catch (e) { /* try next */ }
    }
    imgCache.set(url, out);
    return out;
  })();
}

const hex = (h, d) => {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : (d || [60, 60, 60]);
};

// Draw one warm order card. Returns height in mm. Images are 2x (52mm), the
// Jewelkam number is labelled "Jewelkam #N", and the stage/SP/AO/due are larger.
function drawCard(doc, c, x, y, w, dataUrls, images, variant) {
  const imgW = 52; // 2x the previous 26mm thumbnail
  const bodyX = x + 5 + imgW + 6;
  const bodyRight = x + w - 5;
  const rowH = 62;

  const [sr, sg, sb] = hex(c.stageColor, [120, 120, 120]);
  // Card: warm bg + hairline border + 2mm left stage bar.
  doc.setFillColor(255, 253, 252);
  doc.setDrawColor(240, 227, 221); doc.setLineWidth(0.3);
  doc.roundedRect(x, y, w, rowH, 2.6, 2.6, 'FD');
  doc.setFillColor(sr, sg, sb);
  doc.rect(x, y + 1.6, 2, rowH - 3.2, 'F');

  // Image (2x).
  const ix = x + 5; const iy = y + 5;
  const du = c.imgOrderId && images[c.imgOrderId] ? dataUrls.get(images[c.imgOrderId]) : null;
  if (du) {
    try { doc.addImage(du, 'JPEG', ix, iy, imgW, imgW); } catch (e) { /* skip */ }
  } else {
    doc.setDrawColor(224, 219, 214); doc.setLineWidth(0.3); doc.roundedRect(ix, iy, imgW, imgW, 2, 2);
    doc.setFontSize(8); doc.setTextColor(170, 162, 155); doc.text('no image', ix + imgW / 2, iy + imgW / 2, { align: 'center' });
  }

  // Top-right DUE block (bigger).
  const { overdue } = dueDaysInfo(c.dueMs);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7); doc.setTextColor(170, 170, 170);
  doc.text('DUE', bodyRight, y + 8, { align: 'right' });
  doc.setFontSize(15); doc.setTextColor(51, 51, 51);
  doc.text(typeof c.dueMs === 'number' ? formatDate(c.dueMs) : '—', bodyRight, y + 16, { align: 'right' });
  const dl = dueLabel(c.dueMs, variant);
  if (dl) {
    doc.setFontSize(10.5); if (overdue) doc.setTextColor(192, 57, 43); else doc.setTextColor(120, 120, 120);
    doc.text(dl, bodyRight, y + 22.5, { align: 'right' });
  }

  const textW = bodyRight - bodyX - 30; // leave room for the DUE column
  // Line 1: "Jewelkam #N" (blue, prominent) + item name beside it.
  doc.setFont('helvetica', 'bold'); doc.setFontSize(14.5); doc.setTextColor(47, 127, 228);
  const numStr = `Jewelkam #${c.number}`;
  doc.text(numStr, bodyX, y + 12);
  const numW = doc.getTextWidth(numStr);
  doc.setTextColor(51, 51, 51); doc.setFontSize(11.5);
  const nm = doc.splitTextToSize(`· ${c.name}`, Math.max(10, textW - numW))[0] || '';
  doc.text(nm, bodyX + numW + 3, y + 12);

  // Line 2: [daily] SP (bigger bold) · AO (bigger bolder) ; then metal chip.
  //         [stch] just the metal·spec chip (STCH has no SP line / no AO).
  let lx = bodyX; const ly = y + 23;
  if (variant === 'daily') {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); doc.setTextColor(198, 90, 46);
    const sp = c.vendor === 'No vendor' ? '—' : c.vendor;
    doc.text(sp, lx, ly); lx += doc.getTextWidth(sp) + 4;
  }
  if (c.ao) { // AO on both daily and STCH (vendor-safe)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(90, 84, 79);
    const ao = variant === 'daily' ? `· ${c.ao}` : c.ao;
    doc.text(ao, lx, ly); lx += doc.getTextWidth(ao) + 4;
  }
  if (c.chip) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5);
    const cw = doc.getTextWidth(c.chip) + 7;
    if (lx + cw > bodyRight) lx = bodyX;
    doc.setFillColor(251, 240, 216); doc.setDrawColor(251, 240, 216);
    doc.roundedRect(lx, ly - 4, cw, 6, 1.4, 1.4, 'F');
    doc.setTextColor(154, 123, 26); doc.text(c.chip, lx + 3.5, ly);
  }

  // Line 3: stage chip (bigger).
  const stY = y + 33;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
  const stw = doc.getTextWidth(c.stageLabel) + 9;
  doc.setFillColor(sr, sg, sb); doc.roundedRect(bodyX, stY - 4.8, stw, 7, 2.6, 2.6, 'F');
  doc.setTextColor(255, 255, 255); doc.text(c.stageLabel, bodyX + 4.5, stY);
  if (variant === 'daily' && c.urgent) {
    doc.setFontSize(9); doc.setTextColor(180, 83, 9);
    doc.text('* URGENT', bodyX + stw + 4, stY);
  }

  // Line 4+ (daily only): last 2 history steps.
  if (variant === 'daily' && c.history.length) {
    doc.setDrawColor(238, 238, 238); doc.setLineWidth(0.2);
    doc.line(bodyX, y + 40, bodyRight, y + 40);
    let hy = y + 45;
    c.history.forEach((h) => {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(60, 60, 60);
      doc.text(h.who, bodyX, hy);
      const ww = doc.getTextWidth(h.who);
      doc.setFont('helvetica', 'normal'); doc.setTextColor(110, 110, 110);
      const rest = ` · ${h.date}${h.result ? ` - "${h.result}"` : ''}`;
      doc.text(doc.splitTextToSize(rest, bodyRight - bodyX - ww)[0], bodyX + ww, hy);
      hy += 4.5;
    });
  }
  return rowH;
}

export async function buildReportPdf(followups, images = {}, orders = {}, {
  variant = 'daily', vendor = 'STCH', onProgress = () => {},
} = {}) {
  onProgress(5);
  const model = groupReport(followups, {
    orders, images, variant, vendor,
  });

  const urls = new Set();
  model.sections.forEach((s) => {
    const rows = variant === 'stch' ? s.rows : s.vendors.flatMap((v) => v.rows);
    rows.forEach((c) => { if (c.imgOrderId && images[c.imgOrderId]) urls.add(images[c.imgOrderId]); });
  });
  const uniq = [...urls];
  let done = 0;
  const dataUrls = new Map();
  await Promise.all(uniq.map(async (u) => {
    dataUrls.set(u, await fetchImg(u));
    done += 1;
    onProgress(5 + Math.round((done / Math.max(1, uniq.length)) * 75));
  }));

  onProgress(82);
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const PW = 210; const PH = 297; const M = 12;
  const RIGHT = PW - M; const BOTTOM = PH - 14; const CW = PW - 2 * M;
  let y = M;

  const now = new Date();
  const dateStr = now.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  const timeStr = now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();

  // ---- Warm header band ----
  const headH = 26;
  doc.setFillColor(255, 233, 217);
  doc.setDrawColor(253, 210, 180); doc.setLineWidth(0.4);
  doc.roundedRect(M, y, CW, headH, 3, 3, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setTextColor(198, 90, 46);
  doc.setFontSize(variant === 'stch' ? 18 : 16);
  doc.text(variant === 'stch' ? `${vendor} - Pending Orders` : 'Critical Orders', M + 5, y + 8.5);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(170, 102, 102);
  doc.text(variant === 'stch' ? 'Arjun Jewellers' : "Arjun Jewellers - today's priorities", M + 5, y + 13.5);
  // date / time (right)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(170, 102, 102);
  doc.text(dateStr, RIGHT - 3, y + 8, { align: 'right' });
  if (variant !== 'stch') doc.text(timeStr, RIGHT - 3, y + 12.5, { align: 'right' });

  // Count pills.
  // Same four critical-window pills for BOTH reports now.
  const pills = [['⚠ Overdue', model.counts.overdue, [192, 57, 43]], ['📅 Today', model.counts.due_today, [183, 121, 31]], [`🔜 ${DUE_SOON_WINDOW_DAYS} days`, model.counts.due_soon, [27, 111, 179]], ['⭐ Urgent', model.counts.urgent, [138, 79, 214]]];
  let px = M + 5; const py = y + headH - 5;
  doc.setFontSize(8);
  pills.forEach(([lab, n, col]) => {
    const t = `${lab.replace(/^[^ ]+ /, '')} ${n}`; // drop emoji (core font can't draw it)
    const pw = doc.getTextWidth(t) + 7;
    doc.setFillColor(255, 255, 255); doc.setDrawColor(245, 220, 200); doc.setLineWidth(0.3);
    doc.roundedRect(px, py - 3.6, pw, 5.4, 2.4, 2.4, 'FD');
    doc.setFont('helvetica', 'bold'); doc.setTextColor(...col);
    doc.text(t, px + 3.5, py);
    px += pw + 4;
  });
  y += headH + 7;

  if (!model.total) {
    doc.setFontSize(12); doc.setTextColor(120, 113, 108);
    doc.text(variant === 'stch' ? `No open ${vendor} orders right now.` : 'Nothing critical or urgent right now.', M, y + 6);
  }

  const ensure = (h) => { if (y + h > BOTTOM) { doc.addPage(); y = M; } };

  model.sections.forEach((s) => {
    const sectionRows = variant === 'stch' ? [{ vendor: null, rows: s.rows }] : s.vendors;
    ensure(10 + 40);
    // Plain, coloured section heading (no filled bar): "OVERDUE · 3".
    const [cr, cg, cb] = hex(s.color, [192, 57, 43]);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.setTextColor(cr, cg, cb);
    doc.text(`${s.label.toUpperCase()}  ·  ${s.count}`, M, y + 4);
    y += 9;

    sectionRows.forEach((grp) => {
      if (grp.vendor) {
        ensure(7 + 62);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(150, 150, 150);
        doc.text(String(grp.vendor).toUpperCase(), M + 1, y + 3.5);
        y += 6;
      }
      grp.rows.forEach((c) => {
        const h = 62;
        ensure(h + 3);
        drawCard(doc, c, M, y, CW, dataUrls, images, variant);
        y += h + 3;
      });
    });
    y += 2;
  });

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(150, 143, 137);
    doc.text(variant === 'stch' ? `AJKO - ${vendor} Report` : 'AJKO - Critical Orders', M, PH - 7);
    doc.text(`Page ${p} of ${pages}`, RIGHT, PH - 7, { align: 'right' });
  }

  onProgress(100);
  return doc.output('blob');
}
