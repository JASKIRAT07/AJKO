// Shared formatting + business-logic helpers for AJKO
import { STAGE_COLORS } from './stageColors';

// Display labels match the Follow-up screen's stage names. The KEYS are
// unchanged, so existing orders keep their stored stage exactly — only the text
// shown to users changed. `ready_npd` is a NEW final stage (bright green),
// appended after Shop ready (handedover). No existing order is auto-moved.
export const STAGES = {
  new: { key: 'new', label: 'Team processed', color: STAGE_COLORS.team_processed, glow: 'glow-new' },
  newedited: { key: 'newedited', label: 'Team processed (Edited)', color: STAGE_COLORS.team_processed, glow: 'glow-new' },
  inprogress: { key: 'inprogress', label: 'Vendor processed', color: STAGE_COLORS.vendor_processed, glow: 'glow-blue' },
  ready: { key: 'ready', label: 'Vendor ready', color: STAGE_COLORS.vendor_ready, glow: 'glow-green' },
  handedover: { key: 'handedover', label: 'Shop ready', color: STAGE_COLORS.shop_ready, glow: 'glow-teal' },
  ready_npd: { key: 'ready_npd', label: 'Ready NPD', color: STAGE_COLORS.ready_npd, glow: 'glow-green' },
  order_fulfilled: { key: 'order_fulfilled', label: 'Order fulfilled', color: STAGE_COLORS.order_fulfilled, glow: 'glow-green' },
};

// Linear pipeline (newedited is off-path, handled separately).
// Vendors only ever see/act up to handedover (Shop ready); the rest is team/admin.
export const STAGE_ORDER = ['new', 'inprogress', 'ready', 'handedover', 'ready_npd', 'order_fulfilled'];
// How far a vendor's pipeline/actions go (Shop ready). Team/admin see all.
export const VENDOR_LAST_STAGE = 'handedover';

// Cap the stage a VENDOR is shown. A vendor must never see past Shop ready, so
// Ready NPD / Order fulfilled (and anything later) are frozen to Shop ready in
// the vendor's VIEW only. The REAL stage stays untouched in the data — this
// changes nothing but what the vendor reads. No-op for team/admin.
export function vendorVisibleStage(stage, isVendor = true) {
  if (!isVendor) return stage;
  const cap = STAGE_ORDER.indexOf(VENDOR_LAST_STAGE);
  const i = STAGE_ORDER.indexOf(stage);
  return i > cap ? VENDOR_LAST_STAGE : stage; // newedited/other (-1) pass through
}
// A history/stage value is beyond what a vendor may see (strictly past the cap).
export function vendorBeyondCap(stage) {
  const cap = STAGE_ORDER.indexOf(VENDOR_LAST_STAGE);
  const i = STAGE_ORDER.indexOf(stage);
  return i > cap;
}

// "New (Edited)" rolls up into New for filtering/counting. A vendor progresses
// it forward exactly like a fresh New order.
export function matchesStageFilter(stage, key) {
  if (key === 'new') return stage === 'new' || stage === 'newedited';
  return stage === key;
}

// Allowed stage moves per current stage, scoped by role. TEAM + ADMIN have full
// freedom to move any stage, any direction. VENDORS are limited: only up to
// Vendor ready and the move-backs — never Shop ready or beyond. Every move is
// recorded in the order's stageHistory (who/when/what).
export const STAGE_TRANSITIONS = {
  new: [
    { to: 'inprogress', label: 'Start work', kind: 'primary', roles: ['vendor', 'team', 'admin'] },
  ],
  // Edited orders progress forward exactly like New.
  newedited: [
    { to: 'inprogress', label: 'Start work', kind: 'primary', roles: ['vendor', 'team', 'admin'] },
  ],
  inprogress: [
    { to: 'ready', label: 'Mark ready', kind: 'primary', roles: ['vendor', 'team', 'admin'] },
    { to: 'new', label: 'Move back', kind: 'ghost', roles: ['vendor', 'team', 'admin'] },
  ],
  ready: [
    // Shop ready = team/admin only (they physically receive the item). NOT vendor.
    { to: 'handedover', label: 'Hand over', kind: 'primary', roles: ['team', 'admin'] },
    { to: 'inprogress', label: 'Move back', kind: 'ghost', roles: ['vendor', 'team', 'admin'] },
  ],
  handedover: [
    { to: 'ready_npd', label: 'Mark Ready NPD', kind: 'primary', roles: ['team', 'admin'] },
    { to: 'ready', label: 'Move back', kind: 'ghost', roles: ['team', 'admin'] },
  ],
  // Final stages — shop-side, so team/admin only (vendor isn't involved once the
  // goods are with the shop).
  ready_npd: [
    { to: 'order_fulfilled', label: 'Mark fulfilled', kind: 'primary', roles: ['team', 'admin'] },
    { to: 'handedover', label: 'Move back', kind: 'ghost', roles: ['team', 'admin'] },
  ],
  // A fulfilled order can be reopened to ANY earlier stage (team/admin only —
  // never a vendor). Every move is recorded in stageHistory with direction
  // 'back', and leaving 'order_fulfilled' also takes the order out of the
  // 7-day auto-delete sweep, which only ever targets fulfilled orders.
  order_fulfilled: [
    { to: 'ready_npd', label: 'Move back', kind: 'ghost', roles: ['team', 'admin'] },
    { to: 'handedover', label: 'Back to Shop ready', kind: 'ghost', roles: ['team', 'admin'] },
    { to: 'ready', label: 'Back to Vendor ready', kind: 'ghost', roles: ['team', 'admin'] },
    { to: 'inprogress', label: 'Back to Vendor processed', kind: 'ghost', roles: ['team', 'admin'] },
    { to: 'new', label: 'Back to Team processed', kind: 'ghost', roles: ['team', 'admin'] },
  ],
};

export function allowedTransitions(stage, role) {
  return (STAGE_TRANSITIONS[stage] || []).filter((t) => t.roles.includes(role));
}

// Stages that count as "finished" (no urgency pressure). Ready NPD / Order
// fulfilled are terminal.
export const DONE_STAGES = ['ready', 'handedover', 'ready_npd', 'order_fulfilled'];
export const isDone = (stage) => DONE_STAGES.includes(stage);

export const PURITY_OPTIONS = ['9kt', '10kt', '14kt', '18kt', '20kt', '22kt', '24kt'];
export const LOOK_OPTIONS = ['Antique', 'Golden', 'Patiala antique', 'Goldenish antique'];

// Metal of the piece — purely additive. Optional on every order/item; an order
// with no metal set simply shows no metal badge. Kept separate from stage so the
// two are never confused (metal = a small labelled pill, not the stage strip).
// Tamba (copper) is a STANDARD metal — it behaves exactly like Gold/Silver
// (normal weight field, full purity list), never like Diamond (no colour/carat).
export const METAL_OPTIONS = ['Gold', 'Silver', 'Diamond', 'Tamba'];

// Purity narrows by metal. Gold (and "not set") keep the full PURITY_OPTIONS
// above — UNCHANGED. Diamond is limited to 18kt/14kt; Silver has its own single
// value. These only control WHICH options the form shows, never stored data.
export const DIAMOND_PURITY_OPTIONS = ['18kt', '14kt'];
// Diamond gold-tone options (shown only for Diamond orders).
export const DIAMOND_COLORS = ['Rose gold', 'Yellow', 'White'];
export const SILVER_PURITY_OPTIONS = ['Silver'];
// Tamba (copper) has its own single purity value, mirroring Silver.
export const TAMBA_PURITY_OPTIONS = ['Tamba'];
export function purityOptionsForMetal(metal) {
  if (metal === 'Diamond') return DIAMOND_PURITY_OPTIONS;
  if (metal === 'Silver') return SILVER_PURITY_OPTIONS;
  if (metal === 'Tamba') return TAMBA_PURITY_OPTIONS;
  return PURITY_OPTIONS; // Gold or not-set → existing full list
}

// Order "Type" — stored as a stable key, shown with a friendly label.
export const TYPE_OPTIONS = [
  { value: 'dandi', label: 'Dandi' },
  { value: 'peech', label: 'Peech' },
  { value: 'not_applicable', label: 'Not Applicable' },
];
export function typeLabel(v) {
  const o = TYPE_OPTIONS.find((t) => t.value === v);
  return o ? o.label : '—';
}

export function stageInfo(stage) {
  return STAGES[stage] || STAGES.new;
}

// Returns urgency descriptor based on dueDate + stage.
export function getUrgency(dueDate, stage) {
  if (isDone(stage)) {
    return { key: 'done', label: stageInfo(stage).label, color: stageInfo(stage).color, glow: '', overdue: false };
  }
  if (!dueDate) {
    return { key: 'ontrack', label: 'On track', color: '#22c55e', glow: '', overdue: false };
  }
  const now = new Date();
  const due = toDate(dueDate);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate());
  const diffDays = Math.round((dueDay - today) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) return { key: 'overdue', label: 'Overdue', color: '#ef4444', glow: 'glow-red', overdue: true };
  if (diffDays === 0) return { key: 'today', label: 'Due today', color: '#f97316', glow: 'glow-orange', overdue: false };
  if (diffDays === 1) return { key: 'd1', label: 'Due in 1 day', color: '#f59e0b', glow: '', overdue: false };
  if (diffDays === 2) return { key: 'd2', label: 'Due in 2 days', color: '#eab308', glow: '', overdue: false };
  if (diffDays === 3) return { key: 'd3', label: 'Due in 3 days', color: '#84cc16', glow: '', overdue: false };
  return { key: 'ontrack', label: 'On track', color: '#22c55e', glow: '', overdue: false };
}

export function countdownLabel(dueDate) {
  if (!dueDate) return '';
  const now = new Date();
  const due = toDate(dueDate);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate());
  const diffDays = Math.round((dueDay - today) / (1000 * 60 * 60 * 24));
  if (diffDays < 0) return `${Math.abs(diffDays)} day${Math.abs(diffDays) === 1 ? '' : 's'} overdue`;
  if (diffDays === 0) return 'Due today';
  if (diffDays === 1) return '1 day left';
  return `${diffDays} days left`;
}

export function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value.toDate === 'function') return value.toDate(); // Firestore Timestamp
  if (typeof value === 'number') return new Date(value);
  return new Date(value);
}

export function formatDate(value) {
  const d = toDate(value);
  if (!d) return '';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(value) {
  const d = toDate(value);
  if (!d) return '';
  return d.toLocaleString('en-IN', {
    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  });
}

export function formatTime(value) {
  const d = toDate(value);
  if (!d) return '';
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

export function dayKey(value) {
  const d = toDate(value);
  if (!d) return '';
  return d.toDateString();
}

export function dayDivider(value) {
  const d = toDate(value);
  if (!d) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today';
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return formatDate(d);
}

export function greeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

export function todayLong() {
  return new Date().toLocaleDateString('en-IN', {
    weekday: 'long', day: 'numeric', month: 'long',
  });
}

export function initials(name) {
  if (!name) return '?';
  return name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
}

// Formats an app order number from a counter value, e.g. 1 -> AO-001
export function formatAppOrderNo(seq) {
  return `AO-${String(seq || 0).padStart(3, '0')}`;
}

// Builds the WhatsApp share message for an order. Images attach as real files
// via the share sheet, so no media URLs are included by default.
export function whatsappMessage(order, { withLinks = false } = {}) {
  const images = order.images || [];
  const lines = [
    `🔔 New Order — ${order.appOrderNo || ''}`,
    `📋 Store ref: ${order.storeOrderNo || '—'}`,
    `💍 Item: ${order.itemName || '—'}`,
    `⚠️ Max weight: ${order.weight ? `${order.weight} gms` : '—'}`,
    `✨ Purity: ${order.purity || '—'}`,
    `🎨 Look: ${order.look || '—'}`,
    `🏷️ Type: ${typeLabel(order.type)}`,
  ];
  if (order.pieces) lines.push(`🔢 Pieces: ${order.pieces}`);
  if (order.size) lines.push(`📐 Size: ${order.size}`);
  if (order.width) lines.push(`📏 Width: ${order.width}`);
  lines.push(`📅 Due: ${order.dueDate ? formatDate(order.dueDate) : '—'}`);
  if (order.designDetails) lines.push(`📝 Design details: ${order.designDetails}`);
  if (order.extraDetails) lines.push(`🗒️ Extra details: ${order.extraDetails}`);
  lines.push(`🧪 Sample taken: ${order.sampleTaken ? 'Yes' : 'No'}`);
  if (images.length) lines.push(`📎 ${images.length} image${images.length === 1 ? '' : 's'} attached`);
  if (withLinks && images.length) {
    lines.push('', '🖼️ Media:');
    images.forEach((m) => lines.push(typeof m === 'string' ? m : m.url));
  }
  // ONE combined media-page link per order when it has video and/or voice.
  // Text depends on what's present. Needs the order's doc id (saved orders).
  const hasVideo = !!(order.videos && order.videos.length);
  const hasVoice = !!order.voiceNote;
  if (order.id && (hasVideo || hasVoice)) {
    let mediaLine;
    if (hasVideo && hasVoice) mediaLine = '🎥 *वीडियो देखो* और 🎤 *वॉइस नोट सुनो*, नीचे दिए गए लिंक पर 👇';
    else if (hasVideo) mediaLine = '🎥 *वीडियो देखो, नीचे दिए गए लिंक पर* 👇';
    else mediaLine = '🎤 *वॉइस नोट सुनो, नीचे दिए गए लिंक पर* 👇';
    lines.push('', mediaLine, `https://ajko.pages.dev/watch/${order.id}`);
  }
  lines.push('', '— AJKO');
  return lines.join('\n');
}

export function whatsappUrl(order, phone) {
  const text = encodeURIComponent(whatsappMessage(order));
  const base = phone ? `https://wa.me/${String(phone).replace(/\D/g, '')}` : 'https://wa.me/';
  return `${base}?text=${text}`;
}
