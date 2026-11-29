import { memo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { formatDate } from '../utils/format';
import {
  fuStage, FU_ACTIONS, FU_STAGES, FU_CHANNELS, logAction, jewelCamId,
} from '../utils/followups';
import { stageGlowStyle } from '../utils/stageColors';

// Small stage pill — used on sub-items and the detail view.
export function FuChip({ stageKey, small }) {
  const s = fuStage(stageKey);
  return (
    <span className="badge" style={{ background: `${s.color}1a`, color: s.color, ...(small ? { fontSize: 11, padding: '3px 8px' } : {}) }}>
      <span className="dot" style={{ background: s.color }} /> {s.label}
    </span>
  );
}

// Per-item "Take action" window. The item is already selected (no picker).
// Rendered via a PORTAL to <body> so its fixed overlay never resolves against a
// transformed ancestor card (which otherwise rendered it as a blank screen).
export function ActionModal({ followup, itemLetter, actor, onClose }) {
  const item = (followup.items || []).find((it) => it.letter === itemLetter) || (followup.items || [])[0];
  const [action, setAction] = useState('');
  const [result, setResult] = useState('');
  const [newStage, setNewStage] = useState('');
  const [taskNote, setTaskNote] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [busy, setBusy] = useState(false);
  // Moving a New-order item INTO a processed stage makes due date, where
  // processed and supplier code compulsory (item 6).
  const [procDue, setProcDue] = useState('');
  const [procChannel, setProcChannel] = useState('WhatsApp');
  const [procSupplier, setProcSupplier] = useState('');
  const movingToProcessed = !!item && item.stage === 'new_order' && !!newStage && newStage !== 'new_order';

  const save = async () => {
    if (!action || busy || !item) return;
    if (movingToProcessed && (!procDue || !procChannel.trim() || !procSupplier.trim())) {
      alert('Moving into a processed stage needs a due date, where processed, and supplier code.');
      return;
    }
    setBusy(true);
    try {
      await logAction(followup.id, {
        action,
        result: result.trim(),
        itemLetter: item.letter,
        newStage,
        task: taskNote.trim() ? { note: taskNote.trim(), dueDate: taskDue } : null,
        itemPatch: movingToProcessed
          ? { dueDate: new Date(procDue).getTime(), channel: procChannel, supplierCode: procSupplier.trim() }
          : null,
      }, actor);
      onClose();
    } catch (e) {
      alert(`Could not save: ${e.message || e}`);
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>Take action · {followup.jewelCamNumber} item {item ? item.letter : itemLetter}</h3>
        {item && item.name && <p className="faint" style={{ marginTop: -6, fontSize: 13 }}>{item.name}</p>}

        <div className="section-title" style={{ marginTop: 4 }}>What did you do?</div>
        <div className="pill-row" style={{ marginBottom: 6 }}>
          {FU_ACTIONS.map((a) => (
            <button key={a} type="button" className={`chip ${action === a ? 'chip-active' : ''}`} onClick={() => setAction(a)}>{a}</button>
          ))}
        </div>

        <div className="field" style={{ marginTop: 8 }}>
          <label>Result / note</label>
          <textarea className="textarea" autoComplete="off" value={result} onChange={(e) => setResult(e.target.value)} placeholder="e.g. Vendor says polish done, picking up tomorrow" />
        </div>

        <div className="field">
          <label>Update stage (optional)</label>
          <select className="select" value={newStage} onChange={(e) => setNewStage(e.target.value)}>
            <option value="">No change{item ? ` (now ${fuStage(item.stage).label})` : ''}</option>
            {FU_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </div>

        {movingToProcessed && (
          <div className="card card-tight" style={{ marginBottom: 12, background: 'var(--primary-soft)' }}>
            <div className="fu-filter-label" style={{ marginBottom: 8 }}>Processing details (required)</div>
            <div className="field"><label>Due date <span className="req">*</span></label>
              <input className="input" autoComplete="off" type="date" value={procDue} onChange={(e) => setProcDue(e.target.value)} /></div>
            <div className="row-2">
              <div className="field"><label>Where processed <span className="req">*</span></label>
                <select className="select" value={procChannel} onChange={(e) => setProcChannel(e.target.value)}>
                  {FU_CHANNELS.map((c) => <option key={c} value={c}>{c}</option>)}
                </select></div>
              <div className="field"><label>Supplier code <span className="req">*</span></label>
                <input className="input" autoComplete="off" value={procSupplier} onChange={(e) => setProcSupplier(e.target.value)} placeholder="e.g. THG" /></div>
            </div>
          </div>
        )}

        <div className="field">
          <label>Create follow-up task (optional)</label>
          <input className="input" autoComplete="off" value={taskNote} onChange={(e) => setTaskNote(e.target.value)} placeholder="e.g. Karigar to send murki designs" />
          {taskNote.trim() && (
            <div style={{ marginTop: 8 }}>
              <label style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>Resurface on</label>
              <input className="input" autoComplete="off" type="date" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} />
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ flex: 1 }} disabled={!action || busy} onClick={save}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// Due date → { date, sub (days left / overdue / status), color }.
function dueInfo(dueMs) {
  if (typeof dueMs !== 'number') return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((new Date(dueMs).setHours(0, 0, 0, 0) - today.getTime()) / 86400000);
  let sub; let color;
  if (diff < 0) { sub = `${Math.abs(diff)} day${Math.abs(diff) === 1 ? '' : 's'} overdue`; color = '#ef4444'; }
  else if (diff === 0) { sub = 'Due today'; color = '#f97316'; }
  else if (diff <= 3) { sub = `${diff} day${diff === 1 ? '' : 's'} left`; color = '#f59e0b'; }
  else { sub = `${diff} days left`; color = 'var(--ink-soft)'; }
  return { date: formatDate(dueMs), sub, color };
}

function FollowupCard({ followup, actor }) {
  const nav = useNavigate();
  const [acting, setActing] = useState(null);
  const items = followup.activeItems || followup.items || [];
  const multi = items.length > 1;
  const stage = fuStage(followup.repStage);
  const stageColor = stage.color;
  const checked = followup.checkedToday;
  const itemName = multi ? `${items.length} items` : (items[0]?.name || '');
  // Per-item channel + supplier (AJKO → "AO-xxx · supplier"; else "channel · SP").
  const itemLines = items.map((it) => ({
    letter: it.letter,
    text: (it.source === 'ajko'
      ? [it.appOrderNo, it.supplierCode].filter(Boolean).join(' · ')
      : [it.channel, it.supplierCode].filter(Boolean).join(' · ')) || '—',
  }));
  const di = dueInfo(followup.dueMs);
  const openTasks = followup.openTasks || [];

  const go = () => nav(`/followups/${encodeURIComponent(jewelCamId(followup.jewelCamNumber))}`);
  const onTakeAction = () => (items.length === 1 ? setActing(items[0].letter) : go());

  return (
    <div className={`card fu-card2 stage-glow-plain ${followup.attention ? 'fu-attention' : ''}`} style={{ marginBottom: 10, ...stageGlowStyle(stageColor) }}>
      <div className="fu2-head" onClick={go}>
        <div className="fu2-head-l">
          <div className="fu2-jk">
            <span className="fu2-jk-label">Jewelkam order ·</span>
            <span className="fu2-num">{followup.jewelCamNumber}</span>
            {itemName && <span className="fu2-item">{itemName}</span>}
            {followup.urgent && <span className="fu-urgent-tag">★ Urgent</span>}
          </div>
          {followup.nickname && <div className="fu2-nick">{followup.nickname}</div>}
        </div>
        <div className="fu2-head-r">
          {followup.status === 'complete'
            ? <span className="fu2-check done">Complete · Ready NPD</span>
            : <span className={`fu2-check ${checked ? 'done' : 'pending'}`}>Today’s check · {checked ? 'Done' : 'Pending'}</span>}
          {di && (
            <div className="fu2-duebox">
              <div className="fu2-duerow"><span className="fu2-duelabel">Due date</span><span className="fu2-due">{di.date}</span></div>
              <div className="fu2-duesub" style={{ color: di.color }}>{di.sub}</div>
            </div>
          )}
        </div>
      </div>

      {/* Stage NAME on the strip, like the AJKO order cards */}
      <div className="fu2-stagebar" style={{ background: `${stageColor}1a`, color: stageColor }} onClick={go}>
        <span className="dot" style={{ background: stageColor }} /> {stage.label}
      </div>

      {/* Channel + supplier — per item for multi-item orders */}
      <div className="fu2-sub" onClick={go}>
        {multi ? (
          <div className="fu2-itemlines">
            {itemLines.map((il) => (
              <div key={il.letter} className="fu2-itemline"><span className="fu2-itemtag">Item {il.letter}</span> <span className="fu2-ao">{il.text}</span></div>
            ))}
          </div>
        ) : (
          <span className="fu2-ao">{itemLines[0] ? itemLines[0].text : '—'}</span>
        )}
        {openTasks.length > 0 && <span className={`fu-taskflag ${followup.attention ? 'due' : ''}`} style={{ marginLeft: 'auto' }}>⚑ {openTasks.length}</span>}
      </div>

      <div className="fu2-actions">
        <button className="btn fu2-take" onClick={onTakeAction}>Take action</button>
        <button className="btn fu2-open" onClick={go}>Open</button>
      </div>

      {acting && <ActionModal followup={followup} itemLetter={acting} actor={actor} onClose={() => setActing(null)} />}
    </div>
  );
}

export default memo(FollowupCard);
