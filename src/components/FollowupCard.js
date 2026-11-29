import { memo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { initials, formatDate } from '../utils/format';
import {
  fuStage, FU_ACTIONS, FU_STAGES, logAction, jewelCamId,
} from '../utils/followups';

// Small stage pill — used on cards, sub-items and the detail view.
export function FuChip({ stageKey, small }) {
  const s = fuStage(stageKey);
  return (
    <span className="badge" style={{ background: `${s.color}1a`, color: s.color, ...(small ? { fontSize: 10.5, padding: '3px 8px' } : {}) }}>
      <span className="dot" style={{ background: s.color }} /> {s.label}
    </span>
  );
}

// Per-item "Take action" window. The item is already selected (no picker) — the
// window is opened from that item's own button. Rendered via a PORTAL to
// <body> so its position:fixed overlay never resolves against a transformed
// ancestor card (which previously made it render as a blank/white screen).
export function ActionModal({ followup, itemLetter, actor, onClose }) {
  const item = (followup.items || []).find((it) => it.letter === itemLetter) || (followup.items || [])[0];
  const [action, setAction] = useState('');
  const [result, setResult] = useState('');
  const [newStage, setNewStage] = useState(''); // '' = no change
  const [taskNote, setTaskNote] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!action || busy || !item) return;
    setBusy(true);
    try {
      await logAction(followup.id, {
        action,
        result: result.trim(),
        itemLetter: item.letter,
        newStage,
        task: taskNote.trim() ? { note: taskNote.trim(), dueDate: taskDue } : null,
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
        {item && <p className="faint" style={{ marginTop: -6, fontSize: 12.5 }}>{item.name}</p>}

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

function dueLabel(dueMs) {
  if (typeof dueMs !== 'number') return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((new Date(dueMs).setHours(0, 0, 0, 0) - today.getTime()) / 86400000);
  if (diff < 0) return { text: `${Math.abs(diff)}d overdue`, color: '#ef4444' };
  if (diff === 0) return { text: 'Due today', color: '#f97316' };
  if (diff <= 3) return { text: `${diff}d left`, color: '#f59e0b' };
  return { text: formatDate(dueMs), color: 'var(--ink-faint)' };
}

function FollowupCard({ followup, actor }) {
  const nav = useNavigate();
  const [acting, setActing] = useState(null); // itemLetter being acted on
  const items = followup.items || [];
  const multi = items.length > 1;
  const headline = followup.nickname || (multi ? `${items.length} items` : (items[0]?.name || '—'));
  const due = dueLabel(followup.dueMs);
  const openTasks = followup.openTasks || [];
  const go = () => nav(`/followups/${encodeURIComponent(jewelCamId(followup.jewelCamNumber))}`);
  // Single-item orders act directly; multi-item orders open detail (per-item
  // action buttons live there — no whole-order action that hits every item).
  const onTakeAction = () => (items.length === 1 ? setActing(items[0].letter) : go());

  return (
    <div className={`card fu-card fu-card--${followup.repStage} ${followup.attention ? 'fu-attention' : ''}`} style={{ marginBottom: 10 }}>
      <div onClick={go} style={{ cursor: 'pointer' }}>
        <div className="fu-card-top">
          <span className="fu-title">
            {followup.jewelCamNumber}
            <span className="fu-title-sub"> · {headline}</span>
          </span>
          {followup.urgent && <span className="fu-urgent-tag">★ Urgent</span>}
          {followup.status === 'complete'
            ? <span className="badge" style={{ background: '#22c55e1a', color: '#22c55e' }}><span className="dot" style={{ background: '#22c55e' }} /> Complete</span>
            : <span className={`badge ${followup.checkedToday ? 'fu-checked' : 'fu-pending'}`}>{followup.checkedToday ? '✓ Checked' : 'Pending'}</span>}
        </div>

        <div className="fu-meta">
          <span>Store #{followup.jewelCamNumber}</span>
          {followup.nickname && !multi && items[0] && <span>{items[0].name}</span>}
          {followup.assignee && (
            <span className="fu-assignee" title={followup.assignee}>{initials(followup.assignee)}</span>
          )}
          {due && <span style={{ color: due.color, fontWeight: 700 }}>{due.text}</span>}
          {openTasks.length > 0 && (
            <span className={`fu-taskflag ${followup.attention ? 'due' : ''}`}>⚑ {openTasks.length} task{openTasks.length > 1 ? 's' : ''}</span>
          )}
        </div>

        {multi ? (
          <div className="fu-subitems">
            {items.map((it) => (
              <div key={it.letter} className="fu-subitem">
                <span className="fu-letter">{it.letter}</span>
                <span className="fu-subname">{it.name}</span>
                <FuChip stageKey={it.stage} small />
              </div>
            ))}
          </div>
        ) : (
          <div style={{ marginTop: 10 }}><FuChip stageKey={items[0]?.stage || 'new_order'} /></div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={go}>Open →</button>
        <button className="btn btn-primary" style={{ flex: 1 }} onClick={onTakeAction}>Take action</button>
      </div>

      {acting && <ActionModal followup={followup} itemLetter={acting} actor={actor} onClose={() => setActing(null)} />}
    </div>
  );
}

export default memo(FollowupCard);
