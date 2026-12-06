/**
 * AJKO — SERVER-SIDE PDF generation for the two tracker reports.   [ADDITIVE]
 *
 * Generates, on the server (no browser), the SAME two PDFs the client builds in
 * src/utils/criticalPdf.js — same warm theme, cards, segments, vendor grouping,
 * history, vendor-safe rules:
 *   • DAILY CRITICAL (internal): warm header, segments Overdue / Due today /
 *     Due in Nd / Urgent, each grouped by vendor; cards with doubled photo,
 *     order # (blue) · item, vendor · AO · metal·colour chip, stage chip, DUE
 *     block + days overdue, and the last 2 history steps. No assignee on the line.
 *   • STCH (vendor-safe): same warm theme, big "STCH" title, ONLY STCH orders in
 *     open stages (New → Shop ready); doubled photo, # · item, one
 *     metal·colour·specs chip, actual stage, DUE block + days.
 *     HARD-HIDES history, assignee, AO number, notes, and anything past Shop
 *     ready (no Ready NPD / fulfilled / PK / On hold / Customer cancelled).
 *
 * Isolated module (same pattern as report.js / tombstone.js). Reads `orders` +
 * `orderFollowups` LIVE and READ-ONLY. Writes nothing. Touches NO existing
 * function and NO order data.
 *
 * Library: jsPDF (same engine the client uses) — pure JS, light, headless in
 * Node, reproduces the client layout. Images cover-cropped to a square JPEG with
 * `sharp` (already a dependency); no headless Chrome.
 *
 * THIS STEP = generation + a key-gated manual preview ONLY. NO scheduling, NO
 * WhatsApp sending. Recipient-routing rules are documented below for the next
 * step and intentionally NOT wired.
 */
const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin'); // already initializeApp()'d in index.js
const sharp = require('sharp');

// Guards the manual PREVIEW trigger (Step 2). Pass ?key=... . Never logged.
const REPORT_PDF_KEY = 'ajko-pdfreport-7f3k9q2x';

// ===== Step 3 — daily 08:00 WhatsApp auto-send config ======================
// SAME WhatsApp credentials as the reminders / text report — re-referenced, not
// changed. Attached only to the send functions (the Step 2 preview needs none).
const WHATSAPP_TOKEN = defineSecret('WHATSAPP_TOKEN');
const WHATSAPP_PHONE_ID = defineSecret('WHATSAPP_PHONE_ID');
const WA_SECRETS = [WHATSAPP_TOKEN, WHATSAPP_PHONE_ID];

// Admin recipients (same list as functions/report.js — clearly editable here).
const ADMIN_REPORT_NUMBERS = [
  '919698200086', // Jaskirat
  '919814178486', // Papa ji
];
// FIXED template routing — hardcoded + separated so the INTERNAL daily report
// has NO code path to a vendor. Daily → admins only. STCH → admins (+ vendor gate).
const DAILY_TEMPLATE = 'ajko_daily_report';
const STCH_TEMPLATE = 'ajko_stch_report';
// VERIFY GATE — while FALSE the STCH report goes to ADMINS ONLY (never the
// vendor), so a real STCH PDF can be eyeballed first. Flip true after verifying.
const STCH_VENDOR_SEND_ENABLED = false;
// Guards the manual send trigger (separate key). Never logged / never returned.
const SEND_TRIGGER_KEY = 'ajko-sendreports-7f3k9q2x';
// ==========================================================================

// ---- FORWARD-LOOKING recipient routing (NOT used in this step) -------------
// Step 3 (sending) MUST route exactly and never cross: the DAILY internal report
// goes ONLY to admin numbers (never any vendor); the STCH vendor-safe report goes
// to admin numbers + the STCH vendor number. Kept here, clearly separated, so the
// next step hardcodes them correctly. Unused today — this step only previews.
// const ADMIN_REPORT_NUMBERS = ['919698200086', '919814178486'];
// const STCH_VENDOR_NUMBER = ''; // set in Step 3 — the STCH channel's vendor phone
// =========================================================================

// ===== Stage model — mirrors src/utils/followups.js + stageColors.js =========
const FU_STAGE_KEYS = ['new_order', 'team_processed', 'vendor_processed', 'vendor_ready', 'shop_ready', 'ready_npd', 'order_fulfilled'];
const FU_TERMINAL = ['ready_npd', 'order_fulfilled'];
// Vendor-safe open stages — piece still WITH the vendor (New → Vendor ready).
// Shop ready (back with the shop) and beyond, plus PK/On hold/Cancelled, excluded.
const VENDOR_OPEN_STAGES = ['new_order', 'team_processed', 'vendor_processed', 'vendor_ready'];
const OVERDUE_WINDOW_DAYS = 10;
const DUE_SOON_WINDOW_DAYS = 3;

const STAGE = {
  new_order: ['New order', '#2F7FE4'],
  team_processed: ['Team processed', '#E9B21E'],
  vendor_processed: ['Vendor processed', '#8A4FD6'],
  vendor_ready: ['Vendor ready', '#F0652F'],
  shop_ready: ['Shop ready', '#00B3B3'],
  ready_npd: ['Ready NPD', '#2E9E3F'],
  order_fulfilled: ['Order fulfilled', '#111111'],
  pk_order: ['PK order', '#06C4E0'],
  on_hold: ['On hold', '#854D0E'],
  customer_cancelled: ['Customer cancelled', '#B1382F'],
};
const fuStage = (key) => {
  const s = STAGE[key] || STAGE.new_order;
  return { label: s[0], color: s[1] };
};

// ---- time + value helpers (mirror followups.js / criticalPdf.js) ----------
const istYMD = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const istDayIndex = (ms) => Math.floor(Date.parse(`${istYMD(new Date(ms))}T00:00:00Z`) / 86400000);
function tsMs(t) {
  if (t == null) return null;
  if (typeof t === 'number') return t;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (t._seconds != null) return t._seconds * 1000;
  if (t.seconds != null) return t.seconds * 1000;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}
const fmtDate = (ms) => (typeof ms === 'number' ? new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');

// ---- follow-up derivations (mirror decorateFollowup) ----------------------
function earliestDue(items) {
  const ds = (items || []).map((it) => it.dueDate).filter((x) => typeof x === 'number');
  return ds.length ? Math.min(...ds) : null;
}
function repStageOf(items) {
  const list = items || [];
  const open = list.filter((it) => !FU_TERMINAL.includes(it.stage));
  const pool = open.length ? open : list;
  if (!pool.length) return 'new_order';
  return pool.reduce((lo, it) => (FU_STAGE_KEYS.indexOf(it.stage) < FU_STAGE_KEYS.indexOf(lo) ? it.stage : lo), pool[0].stage);
}
function decorate(f) {
  const items = (f.items || []);
  const activeItems = items.filter((it) => !it.removed && !it.deleted);
  const removed = items.length > 0 && activeItems.length === 0;
  const repStage = repStageOf(activeItems);
  const closed = activeItems.length > 0
    && activeItems.every((it) => FU_TERMINAL.includes(it.stage) || it.stage === 'customer_cancelled');
  const openTasks = (f.tasks || []).filter((t) => !t.done);
  const todayIdx = istDayIndex(Date.now());
  const parked = repStage === 'on_hold' || repStage === 'pk_order';
  const allTasksFuture = openTasks.length > 0
    && openTasks.every((t) => typeof t.dueDate === 'number' && istDayIndex(t.dueDate) > todayIdx);
  return {
    ...f,
    items,
    activeItems,
    removed,
    repStage,
    closed,
    atRest: parked || allTasksFuture,
    dueMs: earliestDue(activeItems),
    urgent: !!f.urgent,
    history: f.history || [],
  };
}

// ---- critical window (mirror criticalDueKind / criticalSegments) ----------
const CRIT_RANK = { overdue: 0, due_today: 1, due_soon: 2 };
function dueKindOf(dueMs, now) {
  if (typeof dueMs !== 'number') return null;
  const diff = istDayIndex(dueMs) - istDayIndex(now.getTime());
  if (diff < 0) return diff >= -OVERDUE_WINDOW_DAYS ? 'overdue' : null;
  if (diff === 0) return 'due_today';
  if (diff <= DUE_SOON_WINDOW_DAYS) return 'due_soon';
  return null;
}
// Order-level: qualifies if ANY active item is in-window; segmented by the
// most-urgent in-window item (oldest piece no longer vetoes the order). An
// object with just { dueMs } (STCH per-item call) is classified on that value.
function criticalDueKind(f, now) {
  if (!f || f.closed || f.removed) return null;
  const items = f.activeItems;
  if (Array.isArray(items) && items.length) {
    let best = null;
    items.forEach((it) => { const k = dueKindOf(it.dueDate, now); if (k && (best === null || CRIT_RANK[k] < CRIT_RANK[best])) best = k; });
    return best;
  }
  return dueKindOf(f.dueMs, now);
}
function criticalSegments(f, now) {
  const segs = [];
  const dk = criticalDueKind(f, now);
  if (dk) segs.push(dk);
  if (f && f.urgent && !f.closed && !f.removed) segs.push('urgent');
  return segs;
}

// ---- display helpers (mirror criticalPdf.js) ------------------------------
function dueDaysInfo(dueMs, now) {
  if (typeof dueMs !== 'number') return { overdue: false, days: null };
  const diff = istDayIndex(dueMs) - istDayIndex(now.getTime());
  return { overdue: diff < 0, days: diff };
}
function dueLabel(dueMs, variant, now) {
  const { overdue, days } = dueDaysInfo(dueMs, now);
  if (days == null) return '';
  if (overdue) return `${-days}d ${variant === 'stch' ? 'late' : 'overdue'}`;
  if (days === 0) return 'today';
  return `${days}d left`;
}
function metalColorText(od, item) {
  const metal = (od && od.metal) || (item && item.metal) || '';
  const color = od && od.metal === 'Diamond' ? (od.diamondColor || '') : '';
  return [metal, color.toLowerCase()].filter(Boolean).join(' · ');
}
function specsText(od) {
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
// Normalise Unicode arrows to a PDF-safe ASCII "->" (core font can't draw "→").
const cleanArrows = (s) => String(s || '').replace(/\s*(?:→|⟶|➔|➜|⇒|=>)\s*/g, ' -> ');
function last2History(f) {
  return (f.history || [])
    .filter((h) => h && (h.action || h.result || h.stageChange))
    .slice()
    .sort((a, b) => (tsMs(b.timestamp) || 0) - (tsMs(a.timestamp) || 0))
    .slice(0, 2)
    .map((h) => ({
      who: h.byName || h.by || '—',
      date: h.timestamp ? fmtDate(tsMs(h.timestamp)) : '',
      result: cleanArrows(String(h.result || '').trim() || h.action || h.stageChange || ''),
    }));
}
function vendorOf(f) {
  const items = f.activeItems || [];
  const rep = items.find((it) => it.stage === f.repStage && it.supplierCode);
  if (rep) return rep.supplierCode;
  const any = items.find((it) => it.supplierCode);
  return any ? any.supplierCode : 'No vendor';
}
const imgOrderIdFor = (items, images) => {
  const hit = (items || []).find((it) => it.orderId && images[it.orderId]);
  return hit ? hit.orderId : null;
};

const DAILY_SECTIONS = [
  { key: 'overdue', label: 'Overdue', color: '#C0392B' },
  { key: 'due_today', label: 'Due today', color: '#B7791F' },
  { key: 'due_soon', label: `Due in ${DUE_SOON_WINDOW_DAYS} days`, color: '#1B6FB3' },
  { key: 'urgent', label: 'Urgent', color: '#8A4FD6' },
];
const DAILY_PRIORITY = ['overdue', 'due_today', 'due_soon', 'urgent'];

function dailyCard(f, orders, images) {
  const items = f.activeItems || [];
  let firstOd = null;
  for (const it of items) { if (it.orderId && orders[it.orderId]) { firstOd = orders[it.orderId]; break; } }
  const st = fuStage(f.repStage);
  return {
    key: f.id,
    number: f.jewelCamNumber || f.id,
    name: items.map((it) => it.name).filter(Boolean).join(', ') || '—',
    ao: items.map((it) => it.appOrderNo).filter(Boolean).join(' · '),
    vendor: vendorOf(f),
    urgent: !!f.urgent,
    stageLabel: st.label,
    stageColor: st.color,
    chip: metalColorText(firstOd, items[0]),
    dueMs: f.dueMs,
    history: last2History(f),
    imgOrderId: imgOrderIdFor(items, images),
  };
}
// VENDOR-SAFE card: ONLY vendor-safe fields (no history/assignee/AO/notes).
function vendorCard(f, item, orders, images) {
  const od = item.orderId ? orders[item.orderId] : null;
  const st = fuStage(item.stage);
  const chip = [metalColorText(od, item), specsText(od)].filter(Boolean).join(' · ');
  return {
    key: `${f.id}_${item.letter}`,
    number: f.jewelCamNumber || f.id,
    name: item.name || '—',
    ao: item.appOrderNo || '', // vendor sees their own AO in-app, so it's safe here
    vendor: item.supplierCode || '',
    urgent: false,
    stageLabel: st.label,
    stageColor: st.color,
    chip,
    dueMs: typeof item.dueDate === 'number' ? item.dueDate : f.dueMs,
    history: [],
    imgOrderId: (item.orderId && images[item.orderId]) ? item.orderId : null,
  };
}

function groupReport(followups, { orders, images, variant, vendor, now }) {
  const byDue = (a, b) => (a.dueMs == null ? Infinity : a.dueMs) - (b.dueMs == null ? Infinity : b.dueMs);
  if (variant === 'stch') {
    // SAME critical window as daily (overdue ≤10d / due today / due in 3d / urgent),
    // just for STCH's own items — drops far-overdue (150+ day) orders.
    const bySeg = {
      overdue: [], due_today: [], due_soon: [], urgent: [],
    };
    followups.forEach((f) => {
      if (f.atRest || f.removed || f.closed) return; // same order-level exclusions as daily
      (f.activeItems || []).forEach((it) => {
        if (it.supplierCode !== vendor) return; // ONLY this vendor's own items (safety #3)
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
      return { key: s.key, label: s.label, color: s.color, count: rows.length, rows };
    }).filter(Boolean);
    const counts = {
      overdue: bySeg.overdue.length, due_today: bySeg.due_today.length, due_soon: bySeg.due_soon.length, urgent: bySeg.urgent.length,
    };
    return { variant, vendor, sections, total: Object.values(counts).reduce((n, v) => n + v, 0), counts };
  }
  const g = { overdue: [], due_today: [], due_soon: [], urgent: [] };
  followups.forEach((f) => {
    if (f.atRest || f.removed || f.closed) return;
    // STCH orders live ONLY in the separate STCH report — never the daily one.
    if (vendorOf(f) === 'STCH') return;
    const segs = criticalSegments(f, now);
    const seg = DAILY_PRIORITY.find((p) => segs.includes(p));
    if (seg) g[seg].push(dailyCard(f, orders, images));
  });
  const sections = DAILY_SECTIONS.map((s) => {
    const cards = g[s.key];
    if (!cards.length) return null;
    const vmap = {};
    cards.forEach((c) => { (vmap[c.vendor] = vmap[c.vendor] || []).push(c); });
    const vendors = Object.keys(vmap).sort((a, b) => a.localeCompare(b)).map((v) => ({ vendor: v, rows: vmap[v].sort(byDue) }));
    return { key: s.key, label: s.label, color: s.color, count: cards.length, vendors };
  }).filter(Boolean);
  const counts = { overdue: g.overdue.length, due_today: g.due_today.length, due_soon: g.due_soon.length, urgent: g.urgent.length };
  return { variant, sections, total: sections.reduce((n, s) => n + s.count, 0), counts };
}

// ---- images: fetch + cover-crop to a square JPEG (sharp) ------------------
const imgCache = new Map();
async function squareJpeg(url) {
  if (imgCache.has(url)) return imgCache.get(url);
  let out = null;
  try {
    const res = await fetch(url);
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      out = await sharp(buf).resize(560, 560, { fit: 'cover', position: 'centre' }).jpeg({ quality: 85 }).toBuffer();
    }
  } catch (e) { logger.warn('reportPdf image fetch failed', e.message || e); }
  const dataUrl = out ? `data:image/jpeg;base64,${out.toString('base64')}` : null;
  imgCache.set(url, dataUrl);
  return dataUrl;
}

const hex = (h, d) => {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : (d || [60, 60, 60]);
};

function drawCard(doc, c, x, y, w, dataUrls, images, variant) {
  const imgW = 52; // 2x the previous 26mm thumbnail
  const bodyX = x + 5 + imgW + 6;
  const bodyRight = x + w - 5;
  const rowH = 62;
  const now = new Date();

  const [sr, sg, sb] = hex(c.stageColor, [120, 120, 120]);
  doc.setFillColor(255, 253, 252);
  doc.setDrawColor(240, 227, 221); doc.setLineWidth(0.3);
  doc.roundedRect(x, y, w, rowH, 2.6, 2.6, 'FD');
  doc.setFillColor(sr, sg, sb);
  doc.rect(x, y + 1.6, 2, rowH - 3.2, 'F');

  const ix = x + 5; const iy = y + 5;
  const du = c.imgOrderId && images[c.imgOrderId] ? dataUrls.get(images[c.imgOrderId]) : null;
  if (du) {
    try { doc.addImage(du, 'JPEG', ix, iy, imgW, imgW); } catch (e) { /* skip */ }
  } else {
    doc.setDrawColor(224, 219, 214); doc.setLineWidth(0.3); doc.roundedRect(ix, iy, imgW, imgW, 2, 2);
    doc.setFontSize(8); doc.setTextColor(170, 162, 155); doc.text('no image', ix + imgW / 2, iy + imgW / 2, { align: 'center' });
  }

  const { overdue } = dueDaysInfo(c.dueMs, now);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7); doc.setTextColor(170, 170, 170);
  doc.text('DUE', bodyRight, y + 8, { align: 'right' });
  doc.setFontSize(15); doc.setTextColor(51, 51, 51);
  doc.text(typeof c.dueMs === 'number' ? fmtDate(c.dueMs) : '—', bodyRight, y + 16, { align: 'right' });
  const dl = dueLabel(c.dueMs, variant, now);
  if (dl) {
    doc.setFontSize(10.5); if (overdue) doc.setTextColor(192, 57, 43); else doc.setTextColor(120, 120, 120);
    doc.text(dl, bodyRight, y + 22.5, { align: 'right' });
  }

  const textW = bodyRight - bodyX - 30;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(14.5); doc.setTextColor(47, 127, 228);
  const numStr = `Jewelkam #${c.number}`;
  doc.text(numStr, bodyX, y + 12);
  const numW = doc.getTextWidth(numStr);
  doc.setTextColor(51, 51, 51); doc.setFontSize(11.5);
  const nm = doc.splitTextToSize(`· ${c.name}`, Math.max(10, textW - numW))[0] || '';
  doc.text(nm, bodyX + numW + 3, y + 12);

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

  const stY = y + 33;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
  const stw = doc.getTextWidth(c.stageLabel) + 9;
  doc.setFillColor(sr, sg, sb); doc.roundedRect(bodyX, stY - 4.8, stw, 7, 2.6, 2.6, 'F');
  doc.setTextColor(255, 255, 255); doc.text(c.stageLabel, bodyX + 4.5, stY);
  if (variant === 'daily' && c.urgent) {
    doc.setFontSize(9); doc.setTextColor(180, 83, 9);
    doc.text('* URGENT', bodyX + stw + 4, stY);
  }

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

async function buildPdf(followups, images, orders, { variant, vendor }) {
  const now = new Date();
  const model = groupReport(followups, {
    orders, images, variant, vendor, now,
  });

  const urls = new Set();
  model.sections.forEach((s) => {
    const rows = variant === 'stch' ? s.rows : s.vendors.flatMap((v) => v.rows);
    rows.forEach((c) => { if (c.imgOrderId && images[c.imgOrderId]) urls.add(images[c.imgOrderId]); });
  });
  const dataUrls = new Map();
  await Promise.all([...urls].map(async (u) => { dataUrls.set(u, await squareJpeg(u)); }));

  // eslint-disable-next-line global-require
  const { jsPDF } = require('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const PW = 210; const PH = 297; const M = 12;
  const RIGHT = PW - M; const BOTTOM = PH - 14; const CW = PW - 2 * M;
  let y = M;
  const dateStr = now.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  const timeStr = now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();

  const headH = 26;
  doc.setFillColor(255, 233, 217);
  doc.setDrawColor(253, 210, 180); doc.setLineWidth(0.4);
  doc.roundedRect(M, y, CW, headH, 3, 3, 'FD');
  doc.setFont('helvetica', 'bold'); doc.setTextColor(198, 90, 46);
  doc.setFontSize(variant === 'stch' ? 18 : 16);
  doc.text(variant === 'stch' ? `${vendor} - Pending Orders` : 'Critical Orders', M + 5, y + 8.5);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(170, 102, 102);
  doc.text(variant === 'stch' ? 'Arjun Jewellers' : "Arjun Jewellers - today's priorities", M + 5, y + 13.5);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(170, 102, 102);
  doc.text(dateStr, RIGHT - 3, y + 8, { align: 'right' });
  if (variant !== 'stch') doc.text(timeStr, RIGHT - 3, y + 12.5, { align: 'right' });

  // Same four critical-window pills for BOTH reports now.
  const pills = [['Overdue', model.counts.overdue, [192, 57, 43]], ['Today', model.counts.due_today, [183, 121, 31]], [`${DUE_SOON_WINDOW_DAYS} days`, model.counts.due_soon, [27, 111, 179]], ['Urgent', model.counts.urgent, [138, 79, 214]]];
  let px = M + 5; const py = y + headH - 5;
  doc.setFontSize(8);
  pills.forEach(([lab, n, col]) => {
    const t = `${lab} ${n}`;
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

  return Buffer.from(doc.output('arraybuffer'));
}

// ---- live data load (READ-ONLY) -------------------------------------------
async function loadData(db) {
  const [fuSnap, ordSnap] = await Promise.all([
    db.collection('orderFollowups').get(),
    db.collection('orders').get(),
  ]);
  const followups = [];
  fuSnap.forEach((d) => {
    if (d.id === '__config') return;
    const data = d.data();
    if (data.tombstone) return;
    followups.push(decorate({ id: d.id, ...data }));
  });
  const orders = {};
  const images = {};
  ordSnap.forEach((d) => {
    const o = d.data() || {};
    orders[d.id] = {
      metal: o.metal || '', diamondColor: o.diamondColor || '', purity: o.purity || '',
      weight: o.weight || '', size: o.size || '', width: o.width || '', pieces: o.pieces || '',
      pointerWeight: o.pointerWeight || '', diamondCarat: o.diamondCarat || '',
    };
    const im = (o.images || [])[0];
    const u = typeof im === 'string' ? im : (im && im.url);
    if (u) images[d.id] = u;
  });
  return { followups, orders, images };
}

// ===== Manual, key-gated preview trigger ===================================
//   daily : /generateReportNow?key=ajko-pdfreport-7f3k9q2x
//   stch  : /generateReportNow?key=ajko-pdfreport-7f3k9q2x&report=stch
// Returns the PDF inline (opens/downloads in the browser). No sending, no save.
exports.generateReportNow = onRequest(
  { memory: '512MiB', timeoutSeconds: 120 },
  async (req, res) => {
    if ((req.query.key || (req.body && req.body.key)) !== REPORT_PDF_KEY) {
      res.status(403).send('Forbidden — missing or wrong ?key=');
      return;
    }
    const variant = String(req.query.report || 'daily').toLowerCase() === 'stch' ? 'stch' : 'daily';
    const vendor = 'STCH';
    try {
      const db = admin.firestore();
      const { followups, orders, images } = await loadData(db);
      const pdf = await buildPdf(followups, images, orders, { variant, vendor });
      const fname = variant === 'stch' ? `stch-orders-${istYMD(new Date())}.pdf` : `critical-orders-${istYMD(new Date())}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${fname}"`);
      res.status(200).send(pdf);
    } catch (e) {
      logger.error('generateReportNow failed', e);
      res.status(500).send(`Failed: ${e.message || e}`);
    }
  },
);

// ===========================================================================
// Step 3 — daily 08:00 IST WhatsApp auto-send (reuses the Step 2 generator) ==
// ===========================================================================

function normalizeWa(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 12 && d.startsWith('91')) return d;
  d = d.replace(/^0+/, '').slice(-10);
  return d.length === 10 ? `91${d}` : '';
}
// Same doubled-id guard the reminders/report use.
function safePhoneId() {
  let phoneId = String(WHATSAPP_PHONE_ID.value()).trim();
  const half = phoneId.slice(0, phoneId.length / 2);
  if (phoneId.length % 2 === 0 && half && half + half === phoneId) phoneId = half;
  return phoneId;
}

// Resolve the STCH vendor's phone from stored channel/vendor data (never
// hardcoded). Mirrors the app's vendor-call resolution (defaultVendorId, else an
// active vendor user in the STCH channel).
async function resolveStchVendorNumber(db) {
  const chSnap = await db.collection('channels').where('code', '==', 'STCH').limit(1).get();
  if (chSnap.empty) return { number: null, name: '', reason: 'no STCH channel found' };
  const ch = chSnap.docs[0];
  const data = ch.data() || {};
  let vendor = null;
  if (data.defaultVendorId) {
    const u = await db.collection('users').doc(data.defaultVendorId).get();
    if (u.exists) vendor = u.data();
  }
  if (!vendor) {
    const us = await db.collection('users').where('role', '==', 'vendor').where('channelId', '==', ch.id).limit(5).get();
    vendor = us.docs.map((d) => d.data()).find((u) => u.isActive !== false) || null;
  }
  if (!vendor || !vendor.phone) return { number: null, name: (vendor && (vendor.name || vendor.code)) || '', reason: 'no vendor phone on the STCH channel' };
  return { number: normalizeWa(vendor.phone), name: vendor.name || vendor.code || '', reason: '' };
}

// Upload a PDF to the WhatsApp media endpoint → returns the media id (or null).
async function uploadPdfMedia(phoneId, pdfBuffer, filename) {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', 'application/pdf');
  form.append('file', new Blob([pdfBuffer], { type: 'application/pdf' }), filename);
  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN.value()}` },
    body: form,
  });
  const txt = await res.text().catch(() => '');
  if (!res.ok) { logger.error(`report media upload HTTP ${res.status}`, txt); return null; }
  try { return JSON.parse(txt).id || null; } catch (e) { return null; }
}

// Send ONE document-header template to ONE recipient. Never throws.
async function sendDocTemplate(phoneId, toPhone, templateName, mediaId, filename, dateStr) {
  const norm = normalizeWa(toPhone);
  if (!norm) return { to: toPhone, ok: false, status: 'invalid-number' };
  const to = `+${norm}`;
  const template = {
    name: templateName,
    language: { code: 'en' },
    components: [
      { type: 'header', parameters: [{ type: 'document', document: { id: mediaId, filename } }] },
      { type: 'body', parameters: [{ type: 'text', text: dateStr }] },
    ],
  };
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN.value()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template }),
    });
    const txt = await res.text().catch(() => '');
    if (!res.ok) { logger.error(`report send HTTP ${res.status} → ${to}`, txt); return { to, ok: false, status: res.status }; }
    return { to, ok: true, status: 200 };
  } catch (e) {
    logger.error('report send error', e && e.message);
    return { to, ok: false, status: 'error' };
  }
}

// Build BOTH PDFs from ONE live snapshot, upload, and send on the two FIXED,
// SEPARATED routes. Returns a credential-free summary for the trigger response.
async function runDailySend() {
  const db = admin.firestore();
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const ymd = istYMD(now);
  const phoneId = safePhoneId();
  const admins = ADMIN_REPORT_NUMBERS.filter(Boolean);
  const { followups, orders, images } = await loadData(db);

  const summary = { date: dateStr, daily: {}, stch: {} };

  // ---- ROUTE 1: DAILY (internal) → ADMINS ONLY. No vendor path exists here. --
  const dailyPdf = await buildPdf(followups, images, orders, { variant: 'daily', vendor: 'STCH' });
  const dailyName = `AJKO Daily Critical Report ${ymd}.pdf`;
  const dailyMedia = await uploadPdfMedia(phoneId, dailyPdf, dailyName);
  summary.daily = { template: DAILY_TEMPLATE, recipients: admins.length, uploaded: !!dailyMedia, results: [] };
  if (dailyMedia) {
    summary.daily.results = await Promise.all(admins.map((n) => sendDocTemplate(phoneId, n, DAILY_TEMPLATE, dailyMedia, dailyName, dateStr)));
  }

  // ---- ROUTE 2: STCH (vendor-safe) → ADMINS (+ vendor only behind the gate). -
  const stchPdf = await buildPdf(followups, images, orders, { variant: 'stch', vendor: 'STCH' });
  const stchName = `STCH Pending Orders ${ymd}.pdf`;
  const stchMedia = await uploadPdfMedia(phoneId, stchPdf, stchName);
  const stchVendor = await resolveStchVendorNumber(db);
  const stchRecipients = [...admins];
  if (STCH_VENDOR_SEND_ENABLED && stchVendor.number) stchRecipients.push(stchVendor.number);
  summary.stch = {
    template: STCH_TEMPLATE,
    adminRecipients: admins.length,
    vendorSendEnabled: STCH_VENDOR_SEND_ENABLED,
    resolvedVendorNumber: stchVendor.number || null,
    resolvedVendorName: stchVendor.name || null,
    vendorResolveNote: stchVendor.reason || '',
    vendorIncludedThisRun: STCH_VENDOR_SEND_ENABLED && !!stchVendor.number,
    uploaded: !!stchMedia,
    results: [],
  };
  if (stchMedia) {
    summary.stch.results = await Promise.all(stchRecipients.map((n) => sendDocTemplate(phoneId, n, STCH_TEMPLATE, stchMedia, stchName, dateStr)));
  }
  logger.info(`dailyReport8am: daily→${admins.length} admin(s), stch→${stchRecipients.length} recipient(s) (vendorGate=${STCH_VENDOR_SEND_ENABLED})`);
  return summary;
}

// Scheduled daily at 08:00 Asia/Kolkata.
exports.dailyReport8am = onSchedule(
  {
    schedule: '0 8 * * *', timeZone: 'Asia/Kolkata', secrets: WA_SECRETS, memory: '512MiB', timeoutSeconds: 180,
  },
  async () => { await runDailySend(); },
);

// Manual, key-gated test of the WHOLE send (same routes, same gate):
//   /sendReportsNow?key=ajko-sendreports-7f3k9q2x
exports.sendReportsNow = onRequest(
  { secrets: WA_SECRETS, memory: '512MiB', timeoutSeconds: 180 },
  async (req, res) => {
    if ((req.query.key || (req.body && req.body.key)) !== SEND_TRIGGER_KEY) {
      res.status(403).send('Forbidden — missing or wrong ?key=');
      return;
    }
    try {
      const summary = await runDailySend();
      res.status(200).json(summary); // credential-free; shows resolved vendor number for verification
    } catch (e) {
      logger.error('sendReportsNow failed', e);
      res.status(500).send(`Failed: ${e.message || e}`);
    }
  },
);
