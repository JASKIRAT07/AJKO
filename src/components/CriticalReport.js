import { useEffect, useMemo, useState } from 'react';
import { formatDate } from '../utils/format';
import { DUE_SOON_WINDOW_DAYS } from '../utils/followups';
import {
  groupReport, buildReportPdf, dueDaysInfo, dueLabel,
} from '../utils/criticalPdf';

function Card({ c, images, variant }) {
  const { overdue } = dueDaysInfo(c.dueMs);
  const img = c.imgOrderId ? images[c.imgOrderId] : null;
  const dl = dueLabel(c.dueMs, variant);
  return (
    <div style={{
      display: 'flex', gap: 14, padding: 13, marginBottom: 12, background: '#fffdfc',
      border: '1px solid #f0e3dd', borderLeft: `5px solid ${c.stageColor}`, borderRadius: 12, breakInside: 'avoid',
    }}>
      <div style={{ flex: '0 0 auto' }}>
        {img ? (
          <img src={img} alt="" style={{ width: 164, height: 164, objectFit: 'cover', borderRadius: 12, display: 'block' }} />
        ) : (
          <div style={{ width: 164, height: 164, borderRadius: 12, background: '#eee', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#aaa', fontSize: 12 }}>no image</div>
        )}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <p style={{ margin: 0, fontSize: 19, fontWeight: 800, color: '#2F7FE4' }}>
              Jewelkam #{c.number}
              {' '}
              <span style={{ color: '#333', fontWeight: 600, fontSize: 15 }}>· {c.name}</span>
            </p>
            {variant === 'daily' && (
              <p style={{ margin: '6px 0 0', fontSize: 15 }}>
                <span style={{ fontWeight: 800, color: '#C65A2E' }}>{c.vendor === 'No vendor' ? '—' : c.vendor}</span>
                {c.ao && <span style={{ color: '#5a544f', fontWeight: 800 }}> · {c.ao}</span>}
                {c.chip && <span style={{ background: '#FBF0D8', color: '#9a7b1a', padding: '2px 10px', borderRadius: 999, fontSize: 12.5, fontWeight: 700, marginLeft: 8, whiteSpace: 'nowrap' }}>◆ {c.chip}</span>}
              </p>
            )}
            {variant === 'stch' && (c.ao || c.chip) && (
              <p style={{ margin: '6px 0 0', fontSize: 14 }}>
                {c.ao && <span style={{ color: '#5a544f', fontWeight: 800 }}>{c.ao}</span>}
                {c.chip && <span style={{ background: '#FBF0D8', color: '#9a7b1a', padding: '2px 10px', borderRadius: 999, fontWeight: 700, fontSize: 13, marginLeft: c.ao ? 8 : 0, whiteSpace: 'nowrap' }}>◆ {c.chip}</span>}
              </p>
            )}
            <span style={{ display: 'inline-block', marginTop: 9, fontSize: 13, background: c.stageColor, color: '#fff', padding: '4px 14px', borderRadius: 999, fontWeight: 700 }}>{c.stageLabel}</span>
            {variant === 'daily' && c.urgent && <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 800, color: '#b45309' }}>⭐ Urgent</span>}
          </div>
          <div style={{ textAlign: 'right', flex: '0 0 auto', paddingLeft: 10 }}>
            <p style={{ margin: 0, fontSize: 11, color: '#aaa', fontWeight: 700 }}>DUE</p>
            <p style={{ margin: '2px 0 0', fontSize: 20, fontWeight: 800, color: '#333' }}>{typeof c.dueMs === 'number' ? formatDate(c.dueMs) : '—'}</p>
            {dl && <p style={{ margin: '2px 0 0', fontSize: 14, fontWeight: 800, color: overdue ? '#C0392B' : '#777' }}>{dl}</p>}
          </div>
        </div>
        {variant === 'daily' && c.history.length > 0 && (
          <div style={{ marginTop: 9, borderTop: '1px dashed #eee', paddingTop: 6, fontSize: 10.5, color: '#666', lineHeight: 1.55 }}>
            {c.history.map((h, i) => (
              <div key={i}>
                {h.emoji} <b>{h.who}</b> · {h.date}{h.result ? ` — "${h.result}"` : ''}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function CriticalReport({
  followups = [], images = {}, orders = {}, variant = 'daily', vendor = 'STCH', onClose,
}) {
  const grouped = useMemo(
    () => groupReport(followups, { orders, images, variant, vendor }),
    [followups, orders, images, variant, vendor],
  );
  const total = grouped.total;

  const [pct, setPct] = useState(0);
  const [pdf, setPdf] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    setPct(0); setPdf(null); setErr('');
    (async () => {
      try {
        const blob = await buildReportPdf(followups, images, orders, { variant, vendor, onProgress: (p) => { if (alive) setPct(p); } });
        if (alive) setPdf(blob);
      } catch (e) {
        if (alive) setErr('Could not build the PDF. You can still print from here.');
      }
    })();
    return () => { alive = false; };
  }, [followups, images, orders, variant, vendor]);

  const now = new Date();
  const base = variant === 'stch' ? `${vendor.toLowerCase()}-orders` : 'critical-orders';
  const fileName = `${base}-${now.toLocaleDateString('en-CA')}.pdf`;
  const dateStr = now.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  const timeStr = now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
  const title = variant === 'stch' ? `${vendor} report` : 'Critical report';

  const share = () => {
    if (!pdf) return;
    const file = new File([pdf], fileName, { type: 'application/pdf' });
    if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
      navigator.share({ files: [file], title, text: `${title} · ${dateStr}` })
        .catch((e) => { if (e && e.name !== 'AbortError') openPdf(); });
    } else {
      openPdf();
    }
  };
  const download = () => {
    if (!pdf) return;
    const url = URL.createObjectURL(pdf);
    const a = document.createElement('a');
    a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  };
  const openPdf = () => {
    if (!pdf) return;
    const url = URL.createObjectURL(pdf);
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const ready = !!pdf;
  const canShare = typeof navigator !== 'undefined' && !!navigator.share;

  // Same four critical-window pills for BOTH reports now.
  const pills = [
    ['⚠ Overdue', grouped.counts.overdue, '#C0392B'],
    ['📅 Today', grouped.counts.due_today, '#B7791F'],
    [`🔜 ${DUE_SOON_WINDOW_DAYS} days`, grouped.counts.due_soon, '#1B6FB3'],
    ['⭐ Urgent', grouped.counts.urgent, '#8A4FD6'],
  ];

  return (
    <div className="report-overlay">
      <div className="report-bar report-noprint">
        <button type="button" className="btn btn-ghost" onClick={onClose}>← Close</button>
        <span className="report-bar-title">{title} · {total} order{total === 1 ? '' : 's'}</span>
        <div className="report-actions">
          {!ready && !err && <span className="report-prog"><span className="report-prog-fill" style={{ width: `${pct}%` }} /><span className="report-prog-txt">Preparing PDF… {pct}%</span></span>}
          {ready && canShare && <button type="button" className="btn btn-primary" onClick={share}>📤 Share PDF</button>}
          {ready && <button type="button" className={`btn ${canShare ? 'btn-ghost' : 'btn-primary'}`} onClick={openPdf}>📄 Open PDF</button>}
          {ready && <button type="button" className="btn btn-ghost" onClick={download}>⬇︎ Save</button>}
          {err && <button type="button" className="btn btn-primary" onClick={() => window.print()}>🖨️ Print</button>}
        </div>
      </div>

      <div className="report-sheet" style={{ padding: 0, maxWidth: 600 }}>
        {/* Warm header (soft orange, never black) — matches the mockup */}
        <div style={{ padding: '18px 22px', background: 'linear-gradient(120deg,#FFF1E8,#FFE4D3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <p style={{ margin: 0, fontSize: variant === 'stch' ? 24 : 20, fontWeight: variant === 'stch' ? 800 : 700, color: '#C65A2E', letterSpacing: variant === 'stch' ? 0.5 : 0 }}>
                {variant === 'stch' ? `${vendor} · Pending Orders` : '💎 Critical Orders'}
              </p>
              <p style={{ margin: '3px 0 0', fontSize: 12, color: '#A66' }}>{variant === 'stch' ? 'Arjun Jewellers' : "Arjun Jewellers · today's priorities"}</p>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: '#A66', textAlign: 'right', fontWeight: 600 }}>
              {dateStr}{variant !== 'stch' && <><br />{timeStr}</>}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            {pills.map(([lab, n, col]) => (
              <span key={lab} style={{ fontSize: 11, background: '#fff', color: col, padding: '4px 11px', borderRadius: 999, fontWeight: 600 }}>{lab} {n}</span>
            ))}
          </div>
        </div>

        <div style={{ padding: '16px 20px 24px' }}>
          {total === 0 && (
            <div className="rep-empty">{variant === 'stch' ? `No open ${vendor} orders right now.` : 'Nothing critical or urgent right now.'}</div>
          )}

          {grouped.sections.map((s) => (
            <section key={s.key} style={{ marginBottom: 6 }}>
              <p style={{ margin: '0 0 12px', fontSize: 18, fontWeight: 800, color: s.color }}>
                {s.emoji} {s.label.toUpperCase()} · {s.count}
              </p>
              {variant === 'stch'
                ? s.rows.map((c) => <Card key={c.key} c={c} images={images} variant={variant} />)
                : s.vendors.map((v) => (
                  <div key={v.vendor}>
                    <p style={{ margin: '0 0 8px', fontSize: 11, fontWeight: 700, color: '#999', letterSpacing: 0.5 }}>{String(v.vendor).toUpperCase()}</p>
                    {v.rows.map((c) => <Card key={c.key} c={c} images={images} variant={variant} />)}
                  </div>
                ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
