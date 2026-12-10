import { stageInfo } from '../utils/format';

export function StageBadge({ stage }) {
  const s = stageInfo(stage);
  return (
    <span className="badge" style={{ background: `${s.color}1a`, color: s.color }}>
      <span className="dot" style={{ background: s.color }} /> {s.label}
    </span>
  );
}

export function UrgencyBadge({ urgency }) {
  if (!urgency) return null;
  return (
    <span className="badge" style={{ background: `${urgency.color}1a`, color: urgency.color }}>
      <span className="dot" style={{ background: urgency.color }} /> {urgency.label}
    </span>
  );
}

// Permanent marker once an order has ever had a material field edited.
export function EditedBadge() {
  return (
    <span className="badge" style={{ background: '#8a5a2b1a', color: '#8a5a2b' }}>
      <span className="dot" style={{ background: '#8a5a2b' }} /> Edited
    </span>
  );
}

// Metal of the piece — Gold / Silver / Diamond / Tamba. A distinct metallic pill,
// kept visually separate from the STAGE colours so the two are never confused.
// Renders NOTHING when no metal is set (existing orders stay graceful).
export function MetalBadge({ metal, small }) {
  const M = {
    Gold: { label: 'GOLD', bg: 'linear-gradient(135deg,#D9A62B,#9A6A12)', fg: '#fff', ring: '#7a5410' },
    Silver: { label: 'SILVER', bg: 'linear-gradient(135deg,#AEB6BF,#6B7681)', fg: '#fff', ring: '#59626c' },
    Diamond: { label: 'DIAMOND', bg: 'linear-gradient(135deg,#EAF4FF,#C2E2FF)', fg: '#15558f', ring: '#9cc9f5' },
    Tamba: { label: 'TAMBA', bg: 'linear-gradient(135deg,#C8843C,#8A5320)', fg: '#fff', ring: '#6e3f17' },
  }[metal];
  if (!M) return null;
  return (
    <span className={`metal-badge ${small ? 'sm' : ''}`} style={{ background: M.bg, color: M.fg, '--metal-ring': M.ring }}>
      <span className="metal-gem" aria-hidden>◆</span>{M.label}
    </span>
  );
}

export function RoleBadge({ role }) {
  if (role === 'admin') return <span className="badge badge-admin">Admin</span>;
  if (role === 'team') return <span className="badge badge-team">Team member</span>;
  if (role === 'vendor') return <span className="badge badge-vendor">Vendor</span>;
  return null;
}
