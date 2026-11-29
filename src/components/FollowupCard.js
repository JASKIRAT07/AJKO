import { memo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { formatDate } from '../utils/format';
import {
  fuStage, FU_ACTIONS, FU_STAGES, logAction, jewelCamId,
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

function FollowupCard({ followup, actor }) {
  const nav = useNavigate();
  const [acting, setActing] = useState(null);
  const items = followup.items || [];
  const multi = items.length > 1;
  const stageColor = fuStage(followup.repStage).color;
  const checked = followup.checkedToday;
  const itemName = multi ? `${items.length} items` : (items[0]?.name || '');
  const aos = [...new Set(items.map((it) => it.appOrderNo).filter(Boolean))].join(', ');
  const suppliers = [...new Set(items.map((it) => it.supplierCode).filter(Boolean))].join(', ');
  const dueTxt = typeof followup.dueMs === 'number' ? formatDate(followup.dueMs) : '';
  const openTasks = followup.openTasks || [];

  const go = () => nav(`/followups/${encodeURIComponent(jewelCamId(followup.jewelCamNumber))}`);
  const onTakeAction = () => (items.length === 1 ? setActing(items[0].letter) : go());

  return (
    <div className={`card fu-card2 stage-glow ${followup.attention ? 'fu-attention' : ''}`} style={{ marginBottom: 10, ...stageGlowStyle(stageColor) }}>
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
          {dueTxt && <span className="fu2-due">{dueTxt}</span>}
        </div>
      </div>

      <div className="fu2-strip" style={{ background: stageColor }} onClick={go} />

      <div className="fu2-sub" onClick={go}>
        <span className="fu2-ao">{aos || '—'}</span>
        {suppliers && <span className="fu2-supplier">{suppliers}</span>}
        {openTasks.length > 0 && <span className={`fu-taskflag ${followup.attention ? 'due' : ''}`}>⚑ {openTasks.length}</span>}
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
