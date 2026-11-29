/**
 * AJKO — twice-daily WhatsApp ORDER REPORT to the admin phone(s).  [ADDITIVE]
 *
 * Isolated module (same pattern as sarvam.js / plivo.js). Registers TWO new
 * scheduled functions only — dailyOrderReport11am (11:00 IST) and
 * dailyOrderReport630pm (18:30 IST) — both of which build the SAME report.
 *
 * - Reuses the EXISTING WhatsApp Cloud API credentials (the same secrets used by
 *   the karigar reminders: WHATSAPP_TOKEN / WHATSAPP_PHONE_ID). They are only
 *   re-referenced here, never changed. Same Graph API endpoint, language 'en'.
 * - Reads `orderFollowups` LIVE and READ-ONLY. Writes nothing. Touches no order
 *   data, no history, and none of the existing reminder functions.
 */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin'); // already initializeApp()'d in index.js

// SAME secrets as the reminders — re-referenced, not redefined/changed.
const WHATSAPP_TOKEN = defineSecret('WHATSAPP_TOKEN');
const WHATSAPP_PHONE_ID = defineSecret('WHATSAPP_PHONE_ID');
const WA_SECRETS = [WHATSAPP_TOKEN, WHATSAPP_PHONE_ID];

// ============================ CONFIG (EDIT ME) =============================
// Admin phone number(s) that receive the report. Any format — normalized to
// 91XXXXXXXXXX. Leave empty to send to nobody (the function just logs and exits).
const ADMIN_REPORT_NUMBERS = [
  // 'XXXXXXXXXXXX',   // <-- replace with the admin WhatsApp number(s)
];

// The two people shown on the "Harpreet {{5}} · Rahul {{6}}" line. Matching is
// case-insensitive against each history entry's `by` / `byName`.
const REPORT_PEOPLE = [
  { label: 'Harpreet', match: ['harpreet'] }, // fills {{5}}
  { label: 'Rahul', match: ['rahul'] }, //     fills {{6}}
];

// The approved Meta template name (see the template text in the PR/report).
const TEMPLATE_NAME = 'ajko_order_report';
// ==========================================================================

// Follow-up stages (independent of the order pipeline), least → most advanced.
const FU_KEYS = ['new_order', 'team_processed', 'vendor_processed', 'vendor_ready', 'shop_ready', 'ready_npd'];
const FU_DONE = 'ready_npd';

function normalizeWa(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 12 && d.startsWith('91')) return d;
  d = d.replace(/^0+/, '').slice(-10);
  return d.length === 10 ? `91${d}` : '';
}

// IST formatters.
const istYMD = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const istDate = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'long', year: 'numeric' }).format(d);
const istTime = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(d);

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

// Mirror of the app's follow-up derivations (src/utils/followups.js).
function deriveStatus(items) {
  const list = items || [];
  return list.length && list.every((it) => it.stage === FU_DONE) ? 'complete' : 'open';
}
function repStage(items) {
  const open = (items || []).filter((it) => it.stage !== FU_DONE);
  if (!open.length) return FU_DONE;
  return open.reduce((lo, it) => (FU_KEYS.indexOf(it.stage) < FU_KEYS.indexOf(lo) ? it.stage : lo), open[0].stage);
}

// Minimal WhatsApp template sender — SAME Graph API + SAME credentials as the
// reminders. Never throws; a failure only logs.
async function sendTemplate(toPhone, params) {
  try {
    const to = normalizeWa(toPhone);
    if (!to) { logger.warn('report: invalid admin phone', toPhone); return; }
    const parameters = params.map((v) => ({
      type: 'text',
      text: (v === null || v === undefined || v === '') ? '—' : String(v),
    }));
    // Defensive (same guard the reminders use): collapse an accidentally doubled ID.
    let phoneId = String(WHATSAPP_PHONE_ID.value()).trim();
    const half = phoneId.slice(0, phoneId.length / 2);
    if (phoneId.length % 2 === 0 && half && half + half === phoneId) phoneId = half;
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN.value()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: { name: TEMPLATE_NAME, language: { code: 'en' }, components: [{ type: 'body', parameters }] },
      }),
    });
    if (!res.ok) { const t = await res.text().catch(() => ''); logger.error(`report WA HTTP ${res.status}`, t); }
    else logger.info(`report WA → ${to}`);
  } catch (e) {
    logger.error('report WA error', e);
  }
}

// Build the report from live orderFollowups and send to the admin number(s).
async function buildAndSend() {
  const db = admin.firestore();
  const now = new Date();
  const today = istYMD(now);
  const snap = await db.collection('orderFollowups').get();

  const stageCount = { new_order: 0, team_processed: 0, vendor_processed: 0, vendor_ready: 0, shop_ready: 0 };
  let openTotal = 0;
  let checkedToday = 0;
  const npdNumbers = [];
  const personCounts = REPORT_PEOPLE.map(() => new Set()); // distinct orders each person logged today

  snap.docs.forEach((d) => {
    const f = d.data();
    if (d.id === '__config') return; // reserved config doc, not an order
    // Deleted/removed items are excluded so the report shows ACTUAL numbers.
    const items = (f.items || []).filter((it) => !it.removed && !it.deleted);
    if (!items.length) return; // fully deleted/removed order — skip entirely
    const status = deriveStatus(items);
    const num = f.jewelCamNumber || d.id;

    if (status === 'complete') {
      npdNumbers.push(num);
    } else {
      openTotal += 1;
      const rs = repStage(items);
      if (stageCount[rs] != null) stageCount[rs] += 1;
    }

    // Actions logged TODAY (IST) on this order.
    const todays = (f.history || []).filter((h) => {
      const ms = tsMs(h.timestamp);
      return ms && istYMD(new Date(ms)) === today;
    });
    if (status === 'open' && todays.length) checkedToday += 1;
    todays.forEach((h) => {
      const who = `${h.by || ''} ${h.byName || ''}`.toLowerCase();
      REPORT_PEOPLE.forEach((p, i) => { if (p.match.some((m) => who.includes(m))) personCounts[i].add(d.id); });
    });
  });

  // Order the Ready NPD list by numeric order number when possible.
  npdNumbers.sort((a, b) => {
    const an = parseFloat(a); const bn = parseFloat(b);
    if (!Number.isNaN(an) && !Number.isNaN(bn)) return an - bn;
    return String(a).localeCompare(String(b));
  });

  const params = [
    istDate(now), //                      {{1}}  date
    istTime(now), //                      {{2}}  time
    String(checkedToday), //              {{3}}  checked today (open orders)
    String(openTotal), //                 {{4}}  total open
    String(personCounts[0].size), //      {{5}}  Harpreet count
    String(personCounts[1].size), //      {{6}}  Rahul count
    String(openTotal), //                 {{7}}  open total
    String(stageCount.new_order), //      {{8}}  New order
    String(stageCount.team_processed), // {{9}}  Team processed
    String(stageCount.vendor_processed), //{{10}} Vendor processed
    String(stageCount.vendor_ready), //   {{11}} Vendor ready
    String(stageCount.shop_ready), //     {{12}} Shop ready
    String(npdNumbers.length), //         {{13}} Ready NPD count
    npdNumbers.length ? npdNumbers.join(', ') : '—', // {{14}} Ready NPD order numbers
  ];

  const recipients = ADMIN_REPORT_NUMBERS.filter(Boolean);
  if (!recipients.length) {
    logger.warn('dailyOrderReport: ADMIN_REPORT_NUMBERS is empty — set recipients in functions/report.js to enable.');
    return;
  }
  await Promise.all(recipients.map((n) => sendTemplate(n, params)));
  logger.info(`dailyOrderReport sent to ${recipients.length} admin(s): open=${openTotal}, checked=${checkedToday}, npd=${npdNumbers.length}`);
}

// Two sends a day, both Asia/Kolkata (cron can't express 11:00 & 18:30 in one).
exports.dailyOrderReport11am = onSchedule(
  { schedule: '0 11 * * *', timeZone: 'Asia/Kolkata', secrets: WA_SECRETS },
  buildAndSend,
);
exports.dailyOrderReport630pm = onSchedule(
  { schedule: '30 18 * * *', timeZone: 'Asia/Kolkata', secrets: WA_SECRETS },
  buildAndSend,
);
