// THE single source of truth for stage colours across all of AJKO.
// Defined ONCE here and referenced everywhere (format.js stages, follow-up
// stages, grids, badges, strips, dots, stat boxes, card border/tint/glow).
// Never hardcode a stage colour anywhere else — import from here.
export const STAGE_COLORS = {
  new_order: '#2F7FE4',
  team_processed: '#E9B21E',
  vendor_processed: '#8A4FD6',
  vendor_ready: '#F0652F',
  shop_ready: '#00B3B3',
  ready_npd: '#2E9E3F', // green — used ONLY for Ready NPD
  order_fulfilled: '#C2255C', // raspberry — distinct from the amber Team-processed
  pk_order: '#06C4E0', // ferozi (reserved)
  on_hold: '#6B7280', // reserved
  customer_cancelled: '#B1382F', // reserved
  not_opened: '#D9D9D9', // grid: unopened / no colour
  // Internal order-pipeline-only stage (not part of the universal customer
  // palette above); centralised here so no colour is hardcoded per screen.
  rework: '#E07B1A',
};

// Build the CSS custom properties that drive the shared ".stage-glow" card
// treatment (the AJKO order card look: 2px stage border + light stage tint +
// pulsing stage glow). 8-digit hex alpha works on every browser we support.
export function stageGlowStyle(color) {
  const c = color || '#9ca3af';
  return {
    '--stage': c,
    '--stage-tint': `${c}14`, // ~8%  inner tint
    '--stage-border': `${c}99`, // ~60% border
    '--stage-glow': `${c}33`, // ~20% glow (rest)
    '--stage-glow2': `${c}73`, // ~45% glow (peak)
  };
}
