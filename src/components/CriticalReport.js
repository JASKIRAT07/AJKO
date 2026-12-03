import { useEffect, useMemo, useState } from 'react';
import { fuStage } from '../utils/followups';
import { formatDate } from '../utils/format';
import { SECTIONS, groupCritical, buildCriticalPdf } from '../utils/criticalPdf';
import ThumbImage from './ThumbImage';

// Nicer on-screen labels (the PDF uses ASCII-safe variants internally).
const HTML_LABEL = {
  overdue: '⚠️ Overdue (≤2 days)',
  due_today: '📅 Due today',
  due_soon: '🔜 Due in next 2 days',
  urgent: '⭐ Urgent',
};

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
  const grouped = useMemo(() => groupCritical(followups), [followups]);
  const total = grouped.total;

  // Build the PDF as soon as the report opens, so Share fires instantly (and on
  // iOS, synchronously inside the tap) and the user watches a progress bar — not
  // a blank screen. The HTML preview below renders immediately meanwhile.
  const [pct, setPct] = useState(0);
  const [pdf, setPdf] = useState(null); // Blob
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    setPct(0); setPdf(null); setErr('');
    (async () => {
      try {
        const blob = await buildCriticalPdf(followups, images, (p) => { if (alive) setPct(p); });
        if (alive) setPdf(blob);
      } catch (e) {
        if (alive) setErr('Could not build the PDF. You can still print from here.');
      }
    })();
    return () => { alive = false; };
  }, [followups, images]);

  const now = new Date();
  const fileName = `critical-orders-${now.toLocaleDateString('en-CA')}.pdf`;
  const stamp = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  const canShareFiles = () => {
    if (!navigator.share || !pdf) return false;
    try {
      const f = new File([pdf], fileName, { type: 'application/pdf' });
      return !navigator.canShare || navigator.canShare({ files: [f] });
    } catch (e) { return false; }
  };

  // Share must stay synchronous after the tap (iOS) — the blob is already built.
  const share = () => {
    if (!pdf) return;
    const file = new File([pdf], fileName, { type: 'application/pdf' });
    if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
      navigator.share({ files: [file], title: 'Critical Orders', text: `Critical orders report · ${stamp} IST` })
        .catch((e) => { if (e && e.name !== 'AbortError') download(); });
    } else {
      // Desktop / no file-share: open the PDF so they can save or print it.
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
  const shareFiles = canShareFiles();

  return (
    <div className="report-overlay">
      <div className="report-bar report-noprint">
        <button type="button" className="btn btn-ghost" onClick={onClose}>← Close</button>
        <span className="report-bar-title">Critical report · {total} order{total === 1 ? '' : 's'}</span>
        <div className="report-actions">
          {!ready && !err && <span className="report-prog"><span className="report-prog-fill" style={{ width: `${pct}%` }} /><span className="report-prog-txt">Preparing PDF… {pct}%</span></span>}
          {ready && shareFiles && <button type="button" className="btn btn-primary" onClick={share}>📤 Share PDF</button>}
          {ready && <button type="button" className="btn btn-ghost" onClick={download}>⬇︎ Save</button>}
          {ready && !shareFiles && <button type="button" className="btn btn-primary" onClick={openPdf}>📄 Open PDF</button>}
          {err && <button type="button" className="btn btn-primary" onClick={() => window.print()}>🖨️ Print</button>}
        </div>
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
              <h2 className="rep-section-h">{HTML_LABEL[s.key]} <span className="rep-count">({rows.length})</span></h2>
              {rows.map((f) => <ReportRow key={f.id} f={f} images={images} />)}
            </section>
          );
        })}
      </div>
    </div>
  );
}
