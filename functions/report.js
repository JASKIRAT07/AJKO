/**
 * AJKO — twice-daily WhatsApp ORDER REPORT to the admin phone(s).  [ADDITIVE]
 *
 * Isolated module (same pattern as sarvam.js / plivo.js). Registers TWO
 * scheduled functions only — dailyOrderReport11am (11:00 IST) and
 * dailyOrderReport630pm (18:30 IST) — both of which build the SAME report and
 * send it via the APPROVED 5-variable template `ajko_daily_order_report`.
 *
 * - Reuses the EXISTING WhatsApp Cloud API credentials (the same secrets used by
 *   the karigar reminders: WHATSAPP_TOKEN / WHATSAPP_PHONE_ID). They are only
 *   re-referenced here, never changed. Same Graph API endpoint, language 'en'.
 * - Reads `orderFollowups` LIVE and READ-ONLY. Writes nothing. Touches no order
 *   data, no history, and none of the existing reminder functions.
 */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onRequest } = require('firebase-functions/v2/https');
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
  '919698200086', // Jaskirat
  '919814178486', // Papa ji
];

// The report template — must be UTILITY category (like the vendor reminders) so
// WhatsApp actually delivers it. The old "ajko_order_report_" was Marketing and
// got silently dropped. Create "ajko_order_report_util" as Utility, same body.
const TEMPLATE_NAME = 'ajko_order_report_util';

// Simple shared key that guards the manual "send test report now" trigger, so a
// stray hit on the public URL can't fire a report. Pass it as ?key=... in the
// URL. Change it any time; it only protects this test trigger.
const TEST_TRIGGER_KEY = 'ajko-report-7f3k9q2x';
// ==========================================================================

// Follow-up stage model — mirrors src/utils/followups.js exactly so the report
// agrees with the in-app stage boxes.
const FU_TERMINAL = ['ready_npd', 'order_fulfilled'];
const FU_STAGE_KEYS = ['new_order', 'team_processed', 'vendor_processed', 'vendor_ready', 'shop_ready', 'ready_npd', 'order_fulfilled'];
// Every stage shown in {{4}}, in display order (incl. the tracker-only ones).
const STAGE_ROWS = [
  ['new_order', 'New order'],
  ['team_processed', 'Team processed'],
  ['vendor_processed', 'Vendor processed'],
  ['vendor_ready', 'Vendor ready'],
  ['shop_ready', 'Shop ready'],
  ['ready_npd', 'Ready NPD'],
  ['order_fulfilled', 'Order fulfilled'],
  ['pk_order', 'PK order'],
  ['on_hold', 'On hold'],
  ['customer_cancelled', 'Customer cancelled'],
];
const READY_NPD_LABEL = 'Ready NPD';
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

function normalizeWa(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 12 && d.startsWith('91')) return d;
  d = d.replace(/^0+/, '').slice(-10);
  return d.length === 10 ? `91${d}` : '';
}

// IST formatters.
const istYMD = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const istDateShort = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' }).format(d); // "Mon 30 Nov"
const istTime = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
  .format(d).replace('AM', 'am').replace('PM', 'pm'); // "11:00 am"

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
  return list.length && list.every((it) => FU_TERMINAL.includes(it.stage)) ? 'complete' : 'open';
}
function repStage(items) {
  const list = items || [];
  const open = list.filter((it) => !FU_TERMINAL.includes(it.stage));
  const pool = open.length ? open : list;
  if (!pool.length) return 'new_order';
  // Least-advanced stage wins. Tracker-only stages (index -1) surface as the
  // representative stage, exactly like the app's repStageOf.
  return pool.reduce((lo, it) => (FU_STAGE_KEYS.indexOf(it.stage) < FU_STAGE_KEYS.indexOf(lo) ? it.stage : lo), pool[0].stage);
}
// A history entry is a "check" when it's a real Take Action (tagged source
// 'action', or a legacy pre-tag action). AJKO/karigar syncs + deletes don't count.
function isCheckEntry(h) {
  return h.source === 'action' || (!h.source && h.action);
}

// Sort Jewel Cam numbers numerically where possible, then as text.
function sortNums(arr) {
  return arr.slice().sort((a, b) => {
    const an = parseFloat(a); const bn = parseFloat(b);
    if (!Number.isNaN(an) && !Number.isNaN(bn)) return an - bn;
    return String(a).localeCompare(String(b));
  });
}
const listLine = (label, nums) => `${label} (${nums.length}): ${nums.length ? sortNums(nums).join(', ') : '—'}`;
// WhatsApp caps the WHOLE template body (static text + all params) at 1024
// chars, so long number lists must be trimmed. The COUNT is always shown; the
// numbers are capped with "…+X more".
function numsCapped(nums, maxShow) {
  const sorted = sortNums(nums);
  if (sorted.length <= maxShow) return sorted.join(', ');
  return `${sorted.slice(0, maxShow).join(', ')} …+${sorted.length - maxShow} more`;
}
const listLineCapped = (label, nums, maxShow) => `${label} (${nums.length}): ${nums.length ? numsCapped(nums, maxShow) : '—'}`;

// Minimal WhatsApp template sender — SAME Graph API + SAME credentials as the
// reminders. Never throws; a failure only logs.
async function sendTemplate(toPhone, params, templateName = TEMPLATE_NAME, langCode = 'en') {
  try {
    const norm = normalizeWa(toPhone);
    if (!norm) { logger.warn('report: invalid admin phone', toPhone); return; }
    const to = `+${norm}`; // send E.164 WITH a leading + (ruling out format)
    const parameters = params.map((v) => ({
      type: 'text',
      text: (v === null || v === undefined || v === '') ? '—' : String(v),
    }));
    // Defensive (same guard the reminders use): collapse an accidentally doubled ID.
    let phoneId = String(WHATSAPP_PHONE_ID.value()).trim();
    const half = phoneId.slice(0, phoneId.length / 2);
    if (phoneId.length % 2 === 0 && half && half + half === phoneId) phoneId = half;
    const template = { name: templateName, language: { code: langCode } };
    if (parameters.length) template.components = [{ type: 'body', parameters }];
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN.value()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template }),
    });
    // Log the FULL response so we can see wa_id (is it a real WhatsApp user?),
    // the message id, and any pricing/category note returned at accept time.
    const bodyText = await res.text().catch(() => '');
    if (!res.ok) logger.error(`report WA HTTP ${res.status} → ${to}`, bodyText);
    else logger.info(`report WA OK → ${to} ${bodyText}`);
  } catch (e) {
    logger.error('report WA error', e);
  }
}

// Build the report from live orderFollowups and send to the admin number(s).
async function buildAndSend() {
  const db = admin.firestore();
  const now = new Date();
  const nowMs = now.getTime();
  const today = istYMD(now);
  const snap = await db.collection('orderFollowups').get();

  const stageCount = {};
  STAGE_ROWS.forEach(([k]) => { stageCount[k] = 0; });
  let openTotal = 0; //      Y — open orders
  let checkedTotal = 0; //   X — open orders checked today
  const overdue = [];
  const dueToday = [];
  const untouched = [];
  const doneToday = [];
  const personOrders = new Map(); // actor display name → Set(orderId) actioned today

  snap.docs.forEach((d) => {
    if (d.id === '__config') return; // reserved config doc, not an order
    const f = d.data();
    // Deleted/removed items are excluded so the report shows ACTUAL numbers.
    const items = (f.items || []).filter((it) => !it.removed && !it.deleted);
    if (!items.length) return; // fully deleted/removed order — skip entirely
    const status = deriveStatus(items);
    const num = f.jewelCamNumber || d.id;
    const history = f.history || [];

    // {{4}} — every active order counts once, into its representative stage.
    const rs = repStage(items);
    if (stageCount[rs] != null) stageCount[rs] += 1;

    // {{2}} — checked X of Y (open orders only) + per-person activity today.
    const checkedToday = history.some((h) => {
      const ms = tsMs(h.timestamp);
      return ms && istYMD(new Date(ms)) === today && isCheckEntry(h);
    });
    if (status === 'open') {
      openTotal += 1;
      if (checkedToday) checkedTotal += 1;
    }
    // Per-person: distinct orders each member logged an ACTION on today.
    history.forEach((h) => {
      const ms = tsMs(h.timestamp);
      if (!ms || istYMD(new Date(ms)) !== today || !isCheckEntry(h)) return;
      const who = (h.byName && String(h.byName).trim()) || (h.by && String(h.by).trim()) || 'Unknown';
      if (!personOrders.has(who)) personOrders.set(who, new Set());
      personOrders.get(who).add(d.id);
    });

    // {{3}} — needs attention (OPEN orders only).
    if (status === 'open') {
      const dueMsList = items.map((it) => tsMs(it.dueDate)).filter((x) => x != null);
      const dueMs = dueMsList.length ? Math.min(...dueMsList) : null;
      if (dueMs != null) {
        const dueYMD = istYMD(new Date(dueMs));
        if (dueYMD < today) overdue.push(num);
        else if (dueYMD === today) dueToday.push(num);
      }
      // Untouched = no history activity in the last 3+ days (fallback: open date).
      const times = history.map((h) => tsMs(h.timestamp)).filter((x) => x != null);
      const lastActivity = times.length ? Math.max(...times) : tsMs(f.createdAt);
      if (lastActivity == null || (nowMs - lastActivity) >= THREE_DAYS_MS) untouched.push(num);
    }

    // {{5}} — Done today: order completed to Ready NPD today.
    if (status === 'complete') {
      const npdHistToday = history.some((h) => {
        const ms = tsMs(h.timestamp);
        return ms && istYMD(new Date(ms)) === today
          && String(h.stageChange || h.result || '').includes(READY_NPD_LABEL);
      });
      let reachedNpdToday = npdHistToday;
      if (!reachedNpdToday) {
        // AJKO-direct completion writes no history line. If the order has NO
        // Ready-NPD history at all, fall back to the terminal item's check date.
        const anyNpdHist = history.some((h) => String(h.stageChange || h.result || '').includes(READY_NPD_LABEL));
        if (!anyNpdHist) {
          const terminal = items.filter((it) => FU_TERMINAL.includes(it.stage));
          const lc = terminal.map((it) => tsMs(it.lastCheckedDate)).filter((x) => x != null);
          const when = lc.length ? Math.max(...lc) : null;
          if (when != null && istYMD(new Date(when)) === today) reachedNpdToday = true;
        }
      }
      if (reachedNpdToday) doneToday.push(num);
    }
  });

  // ---- Assemble the 5 template variables -----------------------------------
  const pct = openTotal ? Math.round((checkedTotal / openTotal) * 100) : 0;
  const split = [...personOrders.entries()]
    .map(([name, set]) => ({ name, n: set.size }))
    .sort((a, b) => (b.n - a.n) || a.name.localeCompare(b.name))
    .map((p) => `${p.name} ${p.n}`)
    .join(' · ') || '—';

  // WhatsApp template VARIABLES cannot contain newlines/tabs (Meta err #132018),
  // so each multi-line block is joined on " | " (sections) with "·" kept inside
  // the team split and commas inside the number lists. The template body's own
  // line breaks (between {{1}}..{{5}}) still render normally.
  const v1 = `${istDateShort(now)} · ${istTime(now)}`;
  const v2 = [
    `Checked: ${checkedTotal} of ${openTotal} (${pct}%)`,
    split,
    `Not yet checked: ${Math.max(0, openTotal - checkedTotal)}`,
  ].join(' | ');
  const v4 = STAGE_ROWS.map(([k, label]) => `${label}: ${stageCount[k] || 0}`).join(' · ');
  const v5 = `${doneToday.length} → ${doneToday.length ? numsCapped(doneToday, 25) : '—'}`;
  const buildV3 = (cap) => [
    listLineCapped('Overdue', overdue, cap),
    listLineCapped('Due today', dueToday, cap),
    listLineCapped('Untouched 3+ days', untouched, cap),
  ].join(' | ');
  // Shrink the attention lists until the combined params fit WhatsApp's budget
  // (1024 total incl. the static template text — keep params well under that).
  const PARAM_BUDGET = 720;
  let cap = 25;
  let v3 = buildV3(cap);
  const fixedLen = () => v1.length + v2.length + v4.length + v5.length;
  while (cap > 2 && (fixedLen() + v3.length) > PARAM_BUDGET) {
    cap = Math.max(2, cap - 3);
    v3 = buildV3(cap);
  }

  const params = [v1, v2, v3, v4, v5];

  const recipients = ADMIN_REPORT_NUMBERS.filter(Boolean);
  if (!recipients.length) {
    logger.warn('dailyOrderReport: ADMIN_REPORT_NUMBERS is empty — set recipients in functions/report.js to enable.');
    return;
  }
  await Promise.all(recipients.map((n) => sendTemplate(n, params)));
  logger.info(`dailyOrderReport sent to ${recipients.length} admin(s): checked=${checkedTotal}/${openTotal}, done=${doneToday.length}, overdue=${overdue.length}`);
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

// Manual "send test report NOW" — fires the EXACT same buildAndSend as the two
// schedules (same template, same live data, same recipients), so a test proves
// the real thing. Key-gated; read-only on order data. Does not affect the
// scheduled functions in any way.
exports.sendTestReportNow = onRequest(
  { secrets: WA_SECRETS },
  async (req, res) => {
    const key = req.query.key || (req.body && req.body.key);
    if (key !== TEST_TRIGGER_KEY) {
      res.status(403).send('Forbidden — missing or wrong ?key=');
      return;
    }
    // Diagnostic probe: ?probe=1 sends the built-in hello_world (Utility,
    // pre-approved, no variables) to the admins. If hello_world ARRIVES but the
    // report doesn't, the ajko_order_report_ (Marketing) template is the blocker
    // — not the number, allow-list, or format.
    if (req.query.probe) {
      const nums = ADMIN_REPORT_NUMBERS.filter(Boolean);
      await Promise.all(nums.map((n) => sendTemplate(n, [], 'hello_world', 'en_US')));
      res.status(200).send(`hello_world probe fired → ${nums.join(', ')}. If THIS arrives but the report doesn't, the report's Marketing template is the blocker.`);
      return;
    }
    try {
      await buildAndSend();
      res.status(200).send(`Test report fired at ${new Date().toISOString()} → ${ADMIN_REPORT_NUMBERS.filter(Boolean).join(', ') || '(no recipients set)'}. Check WhatsApp and the function logs.`);
    } catch (e) {
      logger.error('sendTestReportNow failed', e);
      res.status(500).send(`Failed: ${e.message || e}`);
    }
  },
);

// WhatsApp DELIVERY-STATUS webhook — the only way to see the REAL reason a
// message fails to deliver (the send API only returns "accepted"). Meta pushes
// sent/delivered/read/FAILED here; a failure carries the exact error code+title.
// GET = Meta's verification handshake; POST = status events (we just log them).
const STATUS_WEBHOOK_VERIFY_TOKEN = 'ajko-wa-status-7f3k9q2x';
exports.whatsappStatusWebhook = onRequest(async (req, res) => {
  if (req.method === 'GET') {
    const ok = req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === STATUS_WEBHOOK_VERIFY_TOKEN;
    if (ok) res.status(200).send(String(req.query['hub.challenge'] || ''));
    else res.status(403).send('verify token mismatch');
    return;
  }
  try {
    const entries = (req.body && req.body.entry) || [];
    entries.forEach((e) => (e.changes || []).forEach((c) => {
      const v = c.value || {};
      (v.statuses || []).forEach((s) => {
        const errs = (s.errors || [])
          .map((x) => `code=${x.code} "${x.title || ''}" ${(x.error_data && x.error_data.details) || x.message || ''}`)
          .join(' | ');
        logger.info(`WA STATUS → ${s.recipient_id}: ${s.status}${errs ? ` | FAIL: ${errs}` : ''} (msg ${s.id})`);
      });
    }));
  } catch (e) {
    logger.error('whatsappStatusWebhook parse error', e);
  }
  res.status(200).send('OK'); // always ack
});
