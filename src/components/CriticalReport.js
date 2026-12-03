import { useMemo } from 'react';
import { criticalSegments, fuStage } from '../utils/followups';
import { formatDate } from '../utils/format';
import ThumbImage from './ThumbImage';

// Printable "Critical orders" report. Same source as the tracker's daily-check
// list (criticalSegments): OPEN orders that are overdue ≤2 days / due today /
// due in the next 2 days, OR urgent-flagged. Completed (fulfilled/cancelled)
// orders are already excluded by criticalSegments. Each order is placed in ONE
// section by priority so nothing is listed twice; urgency is still marked with
// ⭐ wherever the order sits. Print via the browser (Save as PDF).
const SECTIONS = [
  { key: 'overdue', label: '⚠️ Overdue (≤2 days)' },
  { key: 'due_today', label: '📅 Due today' },
  { key: 'due_soon', label: '🔜 Due in next 2 days' },
  { key: 'urgent', label: '⭐ Urgent' },
];
const PRIORITY = ['overdue', 'due_today', 'due_soon', 'urgent'];

function primarySegment(segs) {
  return PRIORITY.find((p) => segs.includes(p)) || null;
}

function ReportRow({ f, images }) {
  const items = f.activeItems || [];
  const firstWithImg = items.find((it) => it.orderId && images[it.orderId]);
  const imgUrl = firstWithImg ? images[firstWithImg.orderId] : null;
  const names = items.map((it) => it.name).filter(Boolean).join(', ') || '—';
  const details = items
    .map((it) => [it.appOrderNo, it.supplierCode].filter(Boolean).join(' · '))
    .filter(Boolean)
    .join('  |  ');
  const stage = fuStage(f.repStage);
  return (
    <div className="rep-row">
      <div className="rep-thumb">
        {imgUrl ? <ThumbImage url={imgUrl} size="sm" alt="" className="rep-img" /> : <div className="rep-img rep-img-none">—</div>}
      </div>
      <div className="rep-body">
        <div className="rep-line1">
          <span className="rep-num">Jewelkam {f.jewelCamNumber}</span>
          {f.urgent && <span className="rep-urgent">⭐ Urgent</span>}
          <span className="rep-stage" style={{ color: stage.color }}>● {stage.label}</span>
        </div>
        <div className="rep-name">{names}</div>
        <div className="rep-meta">
          {details && <span>{details}</span>}
          <span className="rep-due">Due: {typeof f.dueMs === 'number' ? formatDate(f.dueMs) : '—'}</span>
          {f.nickname && <span className="rep-nick">“{f.nickname}”</span>}
        </div>
      </div>
    </div>
  );
}

export default function CriticalReport({ followups = [], images = {}, onClose }) {
  const grouped = useMemo(() => {
    const now = new Date();
    const g = { overdue: [], due_today: [], due_soon: [], urgent: [] };
    followups.forEach((f) => {
      const segs = criticalSegments(f, now);
      const seg = primarySegment(segs);
      if (seg) g[seg].push(f);
    });
    // Within a section, soonest due first, then by number.
    const byDue = (a, b) => (a.dueMs == null ? Infinity : a.dueMs) - (b.dueMs == null ? Infinity : b.dueMs);
    Object.values(g).forEach((arr) => arr.sort(byDue));
    return g;
  }, [followups]);

  const total = SECTIONS.reduce((n, s) => n + grouped[s.key].length, 0);
  const now = new Date();
  const stamp = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  return (
    <div className="report-overlay">
      <div className="report-bar report-noprint">
        <button type="button" className="btn btn-ghost" onClick={onClose}>← Close</button>
        <span className="report-bar-title">Critical report · {total} order{total === 1 ? '' : 's'}</span>
        <button type="button" className="btn btn-primary" onClick={() => window.print()}>🖨️ Print / Save PDF</button>
      </div>

      <div className="report-sheet">
        <div className="rep-head">
          <h1>Critical Orders</h1>
          <div className="rep-sub">{stamp} IST · {total} order{total === 1 ? '' : 's'} · overdue ≤2d · due today · due in 2d · urgent</div>
        </div>

        {total === 0 && <div className="rep-empty">Nothing critical or urgent right now.</div>}

        {SECTIONS.map((s) => {
          const rows = grouped[s.key];
          if (!rows.length) return null;
          return (
            <section key={s.key} className="rep-section">
              <h2 className="rep-section-h">{s.label} <span className="rep-count">({rows.length})</span></h2>
              {rows.map((f) => <ReportRow key={f.id} f={f} images={images} />)}
            </section>
          );
        })}
      </div>
    </div>
  );
}
