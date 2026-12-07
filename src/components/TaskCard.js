import { useState } from 'react';
import {
  toggleTask, editTask, deleteTask, taskDueSoon, canManageTask,
} from '../utils/followups';
import { formatDate } from '../utils/format';
import { avatarColor, avatarInitial, relDateTime } from '../utils/historyFormat';
import { FuChip } from './FollowupCard';

const HIST_LABEL = {
  created: 'Created', assigned: 'Assigned', reassigned: 'Reassigned',
  edited: 'Edited', done: 'Completed', reopened: 'Reopened',
};

// One task — shared by the order-detail Tasks section and the Tasks view.
// Shows text, order (optional) + nickname + stage, created-by, due, state,
// completed-by/time, and an expandable full per-task history. No assignee shown
// (hidden, not wiped). Anyone with Tasks access can complete/reopen (no lock);
// edit/delete stay creator/admin.
export default function TaskCard({
  task, followupId, actor, showOrder = false,
  orderNo, nickname, repStage, onOpenOrder,
}) {
  const [editing, setEditing] = useState(false);
  const [showHist, setShowHist] = useState(false);
  const [eNote, setENote] = useState(task.note || '');
  const [eDue, setEDue] = useState(task.dueDate ? new Date(task.dueDate).toISOString().slice(0, 10) : '');
  const [busy, setBusy] = useState(false);

  const due = typeof task.dueDate === 'number';
  const over = due && taskDueSoon(task.dueDate) && !task.done;
  const canManage = canManageTask(task, actor);
  const hist = task.taskHistory || [];

  const complete = async () => {
    if (!window.confirm(`Mark this task done?\n\n“${task.note}”`)) return;
    try { await toggleTask(followupId, task.id, true, actor); } catch (e) { window.alert(e.message || e); }
  };
  const reopen = async () => { try { await toggleTask(followupId, task.id, false, actor); } catch (e) { window.alert(e.message || e); } };
  const saveEdit = async () => {
    setBusy(true);
    try { await editTask(followupId, task.id, { note: eNote, dueDate: eDue || null }, actor); setEditing(false); }
    catch (e) { window.alert(e.message || e); }
    setBusy(false);
  };
  const remove = async () => {
    if (!window.confirm(`Delete this task?\n\n“${task.note}”\n\nThe order history keeps a record that it was deleted.`)) return;
    try { await deleteTask(followupId, task.id, actor); } catch (e) { window.alert(e.message || e); }
  };

  const creator = task.byName || task.by || '—';

  return (
    <div className={`card card-tight task-card ${task.done ? 'done' : ''} ${over ? 'over' : ''}`}>
      <div className="task-card-main">
        <button
          className={`fu-task-check ${task.done ? 'done' : ''}`}
          title={task.done ? 'Reopen' : 'Mark done'}
          onClick={() => (task.done ? reopen() : complete())}
        >{task.done ? '✓' : ''}</button>

        <div className="task-card-body">
          <div className={`task-card-text ${task.done ? 'struck' : ''}`}>{task.note}</div>

          {(showOrder || nickname || task.itemLetter) && (
            <div className="task-card-order" onClick={() => onOpenOrder && onOpenOrder(orderNo)} role={onOpenOrder ? 'button' : undefined}>
              {showOrder && <span className="task-row-order">Jewelkam · {orderNo}</span>}
              {task.itemLetter && <span className="task-item-tag">Item {task.itemLetter}{task.itemName ? ` · ${task.itemName}` : ''}</span>}
              {nickname && <span className="task-row-nick">{nickname}</span>}
              {repStage && <FuChip stageKey={repStage} small />}
            </div>
          )}

          <div className="task-card-people">
            <span className="task-chip-person" title="Created by">
              <span className="task-av" style={{ background: avatarColor(creator) }}>{avatarInitial(creator)}</span>
              by {creator}
            </span>
          </div>

          <div className="task-card-sub">
            {due && <span className={`task-due-pill ${over ? 'over' : ''}`}>{over ? '⚠ Due' : '📅'} {formatDate(task.dueDate)}</span>}
            {task.done
              ? <span className="task-state done">✓ Done{task.doneBy ? ` · ${task.doneBy}` : ''}{task.doneAt ? ` · ${relDateTime(task.doneAt)}` : ''}</span>
              : <span className="task-state open">Open · {relDateTime(task.createdAt)}</span>}
          </div>

          {/* Controls */}
          {!editing && (
            <div className="task-card-actions">
              {onOpenOrder && orderNo != null && (
                <button type="button" className="task-open-order" onClick={() => onOpenOrder(orderNo)}>Open order →</button>
              )}
              {canManage && !task.done && <button type="button" onClick={() => setEditing(true)}>Edit</button>}
              {canManage && <button type="button" className="danger" onClick={remove}>Delete</button>}
              {hist.length > 0 && <button type="button" onClick={() => setShowHist((v) => !v)}>{showHist ? 'Hide history' : `History (${hist.length})`}</button>}
            </div>
          )}

          {/* Inline edit */}
          {editing && (
            <div className="task-edit">
              <input className="input" value={eNote} onChange={(e) => setENote(e.target.value)} placeholder="Task" />
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <input className="input" type="date" value={eDue} onChange={(e) => setEDue(e.target.value)} style={{ flex: 1 }} />
                <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={() => { setEditing(false); setENote(task.note || ''); }}>Cancel</button>
                <button className="btn btn-primary" style={{ flex: '0 0 auto' }} disabled={busy || !eNote.trim()} onClick={saveEdit}>Save</button>
              </div>
            </div>
          )}

          {/* Full per-task history */}
          {showHist && hist.length > 0 && (
            <div className="task-hist">
              {hist.slice().reverse().map((h, i) => (
                <div key={i} className="task-hist-row">
                  <span className="task-av sm" style={{ background: avatarColor(h.byName || h.by) }}>{avatarInitial(h.byName || h.by)}</span>
                  <span className="task-hist-label">{HIST_LABEL[h.action] || h.action}</span>
                  {h.detail && <span className="task-hist-detail">{h.detail}</span>}
                  <span className="task-hist-who">{h.byName || h.by}</span>
                  <span className="task-hist-time">{relDateTime(h.at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
