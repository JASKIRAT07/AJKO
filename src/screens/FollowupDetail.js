import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useUsersOnce, useDeleteRequests } from '../hooks/useCollections';
import { formatDateTime, formatDate, initials } from '../utils/format';
import {
  decorateFollowup, setFollowupAssignee, setFollowupNickname, setFollowupUrgent,
  toggleTask, addTask, taskDueSoon, deleteFollowupItem, updateManualItem, FU_CHANNELS,
  createDeleteRequest, fuStage, FU_STAGES, setFollowupNote, setFollowupPutAside,
} from '../utils/followups';
import { STAGE_COLORS } from '../utils/stageColors';
import { FuChip, ActionModal } from '../components/FollowupCard';
import { NoteBlockFull } from '../components/NoteBlock';
import { MetalBadge } from '../components/Badges';
import { METAL_OPTIONS } from '../utils/format';
import { IcBack } from '../components/Icons';
import {
  avatarColor, avatarInitial, relDateTime, eventIcon,
} from '../utils/historyFormat';

export default function FollowupDetail() {
  const { id } = useParams();
  const fid = decodeURIComponent(id);
  const { profile, isAdmin } = useAuth();
  const nav = useNavigate();
  const { data: users } = useUsersOnce();
  const { data: delReqs } = useDeleteRequests(!!profile);

  const [raw, setRaw] = useState(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(null); // itemLetter being acted on
  const [editing, setEditing] = useState(null); // manual itemLetter being edited
  const [edit, setEdit] = useState({ name: '', channel: 'WhatsApp', supplierCode: '', dueDate: '', metal: '' });
  const [nick, setNick] = useState('');
  const [note, setNote] = useState('');
  const [taskText, setTaskText] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [taskBusy, setTaskBusy] = useState(false);
  const [showDoneTasks, setShowDoneTasks] = useState(false);

  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'orderFollowups', fid), (snap) => {
      setRaw(snap.exists() ? { id: snap.id, ...snap.data() } : null);
      setLoading(false);
    }, (e) => { console.error('Follow-up load failed', e); setLoading(false); });
    return unsub;
  }, [fid]);

  const f = useMemo(() => (raw ? decorateFollowup(raw) : null), [raw]);
  const storedNick = (f && f.nickname) || '';
  // Keep the nickname input in sync with the stored value (incl. after a save).
  useEffect(() => { setNick(storedNick); }, [storedNick]);
  const storedNote = (f && f.note) || '';
  useEffect(() => { setNote(storedNote); }, [storedNote]);
  const assignable = users.filter((u) => u.role === 'team' || u.role === 'admin');
  // Resolve the current assignee to a selectable id even if only a name is
  // stored (e.g. the default "Harpreet" created before users loaded).
  const curAssigneeId = useMemo(() => {
    if (f && f.assigneeId) return f.assigneeId;
    if (f && f.assignee) { const u = assignable.find((x) => x.name === f.assignee); if (u) return u.id; }
    return '';
  }, [f, assignable]);
  const history = useMemo(() => [...((f && f.history) || [])].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)), [f]);
  // Rich timeline (DISPLAY-ONLY, derived — stores nothing). Walk history ascending
  // to reconstruct each stage move's FROM stage (the item's prior stage), since
  // only the TO stage is stored. Then enrich each entry with from/to keys + item
  // name. Newest-first for render.
  const timeline = useMemo(() => {
    const itemsByLetter = {};
    ((f && f.items) || []).forEach((it) => { itemsByLetter[it.letter] = it; });
    const toKeyOf = (label) => {
      const s = FU_STAGES.find((x) => x.label === String(label || '').trim());
      return s ? s.key : null;
    };
    const asc = [...history].reverse();
    const running = {}; // itemLetter -> current stage key
    const enriched = asc.map((h) => {
      let fromKey = null;
      let toKey = null;
      // Prefer the explicitly-captured stage keys (newer entries store these).
      if (h.toStage) toKey = h.toStage;
      if (h.fromStage) fromKey = h.fromStage;
      // ajko-sync result is "FromLabel → ToLabel" — both stages available.
      if (toKey == null && h.result && h.result.includes('→') && h.source === 'ajko-sync') {
        const [fl, tl] = h.result.split('→').map((s) => s.trim());
        fromKey = toKeyOf(fl);
        toKey = toKeyOf(tl);
      }
      // Otherwise the to-stage is the tail of stageChange ("A → ToLabel").
      if (toKey == null && h.stageChange && h.stageChange.includes('→')) {
        toKey = toKeyOf(h.stageChange.split('→').pop());
      }
      if (toKey != null) {
        const lt = h.itemLetter;
        if (fromKey == null && lt != null && running[lt] != null) fromKey = running[lt];
        if (lt != null) running[lt] = toKey;
      }
      const it = h.itemLetter != null ? itemsByLetter[h.itemLetter] : null;
      // Prefer the name captured at the time of the action (item may be renamed/removed since).
      return {
        ...h, fromKey, toKey, itemName: h.itemName || (it ? it.name : ''),
      };
    });
    return enriched.reverse(); // newest first
  }, [f, history]);
  const openTasks = useMemo(() => ((f && f.tasks) || []).filter((t) => !t.done), [f]);
  const doneTasks = useMemo(() => ((f && f.tasks) || []).filter((t) => t.done), [f]);
  // Item letters with a pending deletion request (staff → admin approval).
  const pendingDelete = useMemo(() => new Set(
    delReqs.filter((r) => r.followupId === fid && r.status === 'pending').map((r) => r.itemLetter),
  ), [delReqs, fid]);

  const onAddTask = async () => {
    if (!taskText.trim()) return;
    setTaskBusy(true);
    try { await addTask(fid, { note: taskText, dueDate: taskDue || null }, profile); setTaskText(''); setTaskDue(''); }
    catch (e) { alert(`Could not add task: ${e.message || e}`); }
    setTaskBusy(false);
  };
  const onCompleteTask = async (t) => {
    if (!window.confirm(`Mark this task done?\n\n“${t.note}”`)) return;
    try { await toggleTask(fid, t.id, true, profile); }
    catch (e) { alert(`Could not update task: ${e.message || e}`); }
  };
  const onReopenTask = async (t) => {
    try { await toggleTask(fid, t.id, false, profile); }
    catch (e) { alert(`Could not update task: ${e.message || e}`); }
  };

  const onAssign = async (e) => {
    const u = assignable.find((x) => x.id === e.target.value);
    try { await setFollowupAssignee(fid, u ? { id: u.id, name: u.name } : { id: '', name: '' }, profile); } catch { /* non-fatal */ }
  };

  const onDeleteItem = async (it) => {
    const linked = it.source === 'ajko' && it.orderId;
    const msg = linked
      ? `This will ALSO delete the linked AJKO entry for order ${f.jewelCamNumber} item ${it.letter}${it.appOrderNo ? ` (${it.appOrderNo})` : ''}.\n\nDelete both?`
      : `Delete item ${it.letter}${it.name ? ` (${it.name})` : ''} from order ${f.jewelCamNumber}?`;
    if (!window.confirm(msg)) return;
    try { await deleteFollowupItem(fid, it.letter, profile); }
    catch (e) { alert(`Could not delete: ${e.message || e}`); }
  };

  // Staff can't delete directly — they raise a request for admin approval.
  const onRequestDelete = async (it) => {
    if (!window.confirm(`Request deletion of item ${it.letter}${it.name ? ` (${it.name})` : ''} from order ${f.jewelCamNumber}?\n\nAn admin will review and approve it.`)) return;
    try { await createDeleteRequest(f, it, profile); alert('Deletion request sent for admin approval.'); }
    catch (e) { alert(`Could not send request: ${e.message || e}`); }
  };

  const startEdit = (it) => {
    setEditing(it.letter);
    setEdit({
      name: it.name || '',
      channel: it.channel || 'WhatsApp',
      supplierCode: it.supplierCode || '',
      dueDate: typeof it.dueDate === 'number' ? new Date(it.dueDate).toISOString().slice(0, 10) : '',
      metal: it.metal || '',
    });
  };
  const saveEdit = async (letter) => {
    try { await updateManualItem(fid, letter, edit, profile); setEditing(null); }
    catch (e) { alert(`Could not save: ${e.message || e}`); }
  };

  if (loading) {
    return (
      <div className="app-shell">
        <div className="topbar"><button className="icon-btn" onClick={() => nav(-1)}><IcBack size={18} /></button><h1>Order Tracker</h1></div>
        <div className="full-center" style={{ minHeight: '60vh' }}><div className="spinner" /></div>
      </div>
    );
  }
  if (!f) {
    return (
      <div className="app-shell">
        <div className="topbar"><button className="icon-btn" onClick={() => nav(-1)}><IcBack size={18} /></button><h1>Order Tracker</h1></div>
        <div className="empty"><div className="big">🔍</div>This order no longer exists.</div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <div className="topbar">
        <button className="icon-btn" onClick={() => nav(-1)}><IcBack size={18} /></button>
        <h1 style={{ flex: 1, minWidth: 0 }}>Order {f.jewelCamNumber}</h1>
        {f.urgent && <span className="fu-urgent-tag">★ Urgent</span>}
        {f.status === 'complete'
          ? <span className="badge" style={{ background: `${STAGE_COLORS.ready_npd}1a`, color: STAGE_COLORS.ready_npd }}><span className="dot" style={{ background: STAGE_COLORS.ready_npd }} /> Complete</span>
          : <span className={`badge ${f.checkedToday ? 'fu-checked' : 'fu-pending'}`}>{f.checkedToday ? '✓ Checked' : 'Pending'}</span>}
      </div>

      <div className="screen screen-pad-bottom">
        {/* Items at the TOP — each has its own Take action button */}
        <div className="section-title">Items</div>
        {f.items.map((it) => {
          const gone = it.removed || it.deleted;
          return (
            <div key={it.letter} className="card card-tight" style={{ marginBottom: 8, opacity: gone ? 0.55 : 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="fu-letter">{it.letter}</span>
                <span style={{ flex: 1, fontWeight: 700, textDecoration: gone ? 'line-through' : 'none' }}>{it.name || (gone ? 'Deleted' : '')}</span>
                {!gone && <MetalBadge metal={it.metal} small />}
                {gone
                  ? <span className="badge" style={{ background: `${STAGE_COLORS.customer_cancelled}1a`, color: STAGE_COLORS.customer_cancelled }}><span className="dot" style={{ background: STAGE_COLORS.customer_cancelled }} /> {it.deleted ? 'Deleted' : 'Removed'}</span>
                  : <FuChip stageKey={it.stage} small />}
                {!gone && it.source !== 'ajko' && (
                  <button className="fu-del-btn" title="Edit details" onClick={() => startEdit(it)}>✏️</button>
                )}
                {!gone && (pendingDelete.has(it.letter)
                  ? <span className="badge" style={{ background: '#f59e0b1a', color: '#b45309', fontSize: 10.5 }}>⏳ Requested</span>
                  : <button className="fu-del-btn" title={isAdmin ? `Delete item ${it.letter}` : 'Request deletion'} onClick={() => (isAdmin ? onDeleteItem(it) : onRequestDelete(it))}>🗑</button>
                )}
              </div>
              <div className="fu-meta" style={{ marginTop: 6 }}>
                <span className="chip spec-chip">{it.source === 'ajko' ? 'AJKO' : `${it.channel || '—'} · manual`}</span>
                {it.appOrderNo && <span>{it.appOrderNo}</span>}
                {it.supplierCode && <span>Supplier {it.supplierCode}</span>}
                {gone ? <span>{it.deleted ? 'Deleted' : 'Deleted in AJKO'}</span> : (it.lastCheckedDate && <span>Checked {formatDateTime(it.lastCheckedDate)}</span>)}
              </div>
              {editing === it.letter && (
                <div className="card card-tight" style={{ marginTop: 8, background: 'var(--primary-soft)' }}>
                  <div className="field"><label>Item name</label>
                    <input className="input" autoComplete="off" value={edit.name} onChange={(e) => setEdit((x) => ({ ...x, name: e.target.value }))} placeholder="Tikka, Passa, Set…" /></div>
                  <div className="row-2">
                    <div className="field"><label>Due date</label>
                      <input className="input" autoComplete="off" type="date" value={edit.dueDate} onChange={(e) => setEdit((x) => ({ ...x, dueDate: e.target.value }))} /></div>
                    <div className="field"><label>Metal</label>
                      <select className="select" value={edit.metal} onChange={(e) => setEdit((x) => ({ ...x, metal: e.target.value }))}>
                        <option value="">Not set</option>
                        {METAL_OPTIONS.map((m) => <option key={m} value={m}>{m}</option>)}
                      </select></div>
                  </div>
                  <div className="row-2">
                    <div className="field"><label>Where processed</label>
                      <select className="select" value={edit.channel} onChange={(e) => setEdit((x) => ({ ...x, channel: e.target.value }))}>
                        {FU_CHANNELS.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select></div>
                    <div className="field"><label>Supplier code</label>
                      <input className="input" autoComplete="off" value={edit.supplierCode} onChange={(e) => setEdit((x) => ({ ...x, supplierCode: e.target.value }))} placeholder="e.g. THG" /></div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
                    <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={() => setEditing(null)}>Cancel</button>
                    <button className="btn btn-primary" style={{ flex: 1 }} onClick={() => saveEdit(it.letter)}>Save</button>
                  </div>
                </div>
              )}
              {!gone && (
                <button className="btn btn-primary btn-block" style={{ marginTop: 10 }} onClick={() => setActing(it.letter)}>
                  Take action · item {it.letter}
                </button>
              )}
              {!gone && it.source === 'ajko' && it.orderId && (
                <button className="btn btn-ghost btn-block" style={{ marginTop: 8 }} onClick={() => nav(`/order/${it.orderId}`)}>
                  View AJKO order {it.appOrderNo || ''} →
                </button>
              )}
            </div>
          );
        })}

        {/* Tasks — distinct from action results and the diary note. Add here
            (optional date), tick to complete (with confirm), done kept below. */}
        <div className="section-title">Tasks {openTasks.length > 0 && <span className="faint" style={{ fontWeight: 600, fontSize: 13 }}>({openTasks.length} open)</span>}</div>

        <div className="card card-tight fu-taskadd" style={{ marginBottom: 10 }}>
          <input className="input" autoComplete="off" value={taskText} onChange={(e) => setTaskText(e.target.value)}
            placeholder="New task — e.g. ask Papaji if saman reached shop"
            onKeyDown={(e) => { if (e.key === 'Enter') onAddTask(); }} />
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <input className="input" type="date" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} style={{ flex: 1 }} title="Optional due date" />
            <button className="btn btn-primary" style={{ flex: '0 0 auto' }} disabled={taskBusy || !taskText.trim()} onClick={onAddTask}>
              {taskBusy ? 'Adding…' : '+ Add task'}
            </button>
          </div>
        </div>

        {openTasks.length === 0 && doneTasks.length === 0 ? (
          <p className="faint" style={{ fontSize: 13 }}>No tasks yet — add one above, or from an item’s “Take action”.</p>
        ) : (
          <>
            {openTasks.map((t) => {
              const due = taskDueSoon(t.dueDate);
              const who = t.byName || t.by || '';
              return (
                <div key={t.id} className={`card card-tight fu-task ${due ? 'due' : ''}`} style={{ marginBottom: 8, display: 'flex', alignItems: 'flex-start', gap: 11 }}>
                  <button className="fu-task-check" title="Mark done" onClick={() => onCompleteTask(t)} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{t.note}</div>
                    <div className="fu-meta" style={{ marginTop: 3, display: 'flex', flexWrap: 'wrap', gap: '2px 8px' }}>
                      {typeof t.dueDate === 'number' && (
                        <span className={`fu-task-due ${due ? 'over' : ''}`}>
                          {due ? '⚠ Due · ' : '📅 '}{formatDate(t.dueDate)}
                        </span>
                      )}
                      {who && <span>· {who}</span>}
                      {t.createdAt && <span>· {relDateTime(t.createdAt)}</span>}
                    </div>
                  </div>
                </div>
              );
            })}

            {doneTasks.length > 0 && (
              <button className="fu-task-donehead" onClick={() => setShowDoneTasks((v) => !v)}>
                {showDoneTasks ? '▾' : '▸'} Done ({doneTasks.length})
              </button>
            )}
            {showDoneTasks && doneTasks.map((t) => (
              <div key={t.id} className="card card-tight" style={{ marginBottom: 8, display: 'flex', alignItems: 'flex-start', gap: 11, opacity: 0.7 }}>
                <button className="fu-task-check done" title="Reopen task" onClick={() => onReopenTask(t)}>✓</button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, textDecoration: 'line-through' }}>{t.note}</div>
                  <div className="fu-meta" style={{ marginTop: 3 }}>
                    <span>Done</span>{(t.doneBy) && <span>· {t.doneBy}</span>}{t.doneAt && <span>· {relDateTime(t.doneAt)}</span>}
                  </div>
                </div>
              </div>
            ))}
          </>
        )}

        {/* History — vertical timeline (display only; reads existing fields).
            EVERY entry shows who + avatar, action chip, item, from→to (coloured),
            result, time, and any extra stored field (task set). The "Opened"
            entry also shows its actor + the order's due date. */}
        <div className="section-title">History</div>
        {timeline.length === 0 && !f.createdAt ? (
          <p className="faint" style={{ fontSize: 13 }}>No actions logged yet.</p>
        ) : (
          <div className="htl">
            {timeline.map((h, i) => {
              const who = h.byName || h.by || 'System';
              const to = h.toKey ? fuStage(h.toKey) : null;
              const from = h.fromKey ? fuStage(h.fromKey) : null;
              const isAction = h.source === 'action' || (!h.source && h.action);
              const showResult = h.result && h.source !== 'ajko-sync';
              const label = h.action || (h.source === 'ajko-sync' ? 'Stage updated' : 'Note');
              return (
                <div key={i} className="htl-entry">
                  <span className="htl-dot" style={{ background: avatarColor(who) }} title={who}>{avatarInitial(who)}</span>
                  <div className="htl-head">
                    <span className="htl-name">{who}</span>
                    <span className="htl-time">{relDateTime(h.timestamp)}</span>
                  </div>
                  <div className="htl-act">
                    <span className={`htl-chip ${isAction ? 'htl-chip--action' : 'htl-chip--sys'}`}>{eventIcon(h)} {label}</span>
                    {h.itemLetter && <span className="htl-sub">· Item {h.itemLetter}{h.itemName ? ` (${h.itemName})` : ''}</span>}
                  </div>
                  {to && (
                    <div className="htl-move">
                      {from && (
                        <>
                          <span className="htl-stage" style={{ color: from.color }}>{from.label}</span>
                          <span className="htl-arrow">→</span>
                        </>
                      )}
                      <span className="htl-stage" style={{ color: to.color }}>{to.label}</span>
                    </div>
                  )}
                  {h.task && <p className="htl-extra">📌 Follow-up task set: {h.task}</p>}
                  {showResult && <p className="htl-note">“{h.result}”</p>}
                </div>
              );
            })}
            {f.createdAt && (() => {
              const openedBy = f.createdByName || f.createdBy || 'System';
              return (
                <div className="htl-entry">
                  <span className="htl-dot" style={{ background: avatarColor(openedBy) }} title={openedBy}>{avatarInitial(openedBy)}</span>
                  <div className="htl-head">
                    <span className="htl-name">{openedBy}</span>
                    <span className="htl-time">{relDateTime(f.createdAt)}</span>
                  </div>
                  <div className="htl-act">
                    <span className="htl-chip htl-chip--opened">Opened</span>
                    <span className="htl-sub">· order created for tracking</span>
                  </div>
                  {typeof f.dueMs === 'number' && <p className="htl-extra">Due {formatDate(f.dueMs)}</p>}
                </div>
              );
            })()}
          </div>
        )}

        {/* Diary note — a standing free-text note about this order (one per order) */}
        <div className="section-title">Note (diary)</div>
        {f.note && <NoteBlockFull followup={f} />}
        <div className="card card-tight" style={{ marginBottom: 12 }}>
          <textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} style={{ minHeight: 68 }}
            placeholder="Standing note about this order — e.g. ask Papaji about the stone, customer wants before Diwali" />
          {note.trim() !== storedNote && (
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={() => setNote(storedNote)}>Cancel</button>
              <button className="btn btn-primary" style={{ flex: 1 }}
                onClick={() => setFollowupNote(fid, note, profile).catch((e) => alert(`Could not save: ${e.message || e}`))}>Save note</button>
            </div>
          )}
        </div>

        {/* Nickname — kept visible, near the bottom */}
        <div className="section-title">Nickname</div>
        <div className="card card-tight" style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="input" style={{ flex: 1 }} autoComplete="off" value={nick}
              onChange={(e) => setNick(e.target.value)} placeholder="e.g. Sharma ji wedding" />
            {nick !== (f.nickname || '') && (
              <button className="btn btn-primary" style={{ flex: '0 0 auto' }}
                onClick={() => setFollowupNickname(fid, nick, profile).catch((e) => alert(`Could not save: ${e.message || e}`))}>Save</button>
            )}
          </div>
          <button type="button" className={`fu-urgent-toggle ${f.urgent ? 'on' : ''}`} style={{ marginTop: 10 }}
            onClick={async () => {
              try {
                if (!f.urgent) {
                  const reason = window.prompt('Why is it urgent? (optional)');
                  if (reason === null) return; // cancelled
                  await setFollowupUrgent(fid, true, { ...profile, isAdmin }, reason);
                } else if (isAdmin) {
                  await setFollowupUrgent(fid, false, { ...profile, isAdmin });
                } else {
                  alert(`⭐ Marked urgent by ${f.urgentBy || '—'}${f.urgentNote ? `: ${f.urgentNote}` : ''}.\nOnly an admin can remove urgent.`);
                }
              } catch (e) { alert(`Could not update: ${e.message || e}`); }
            }}>
            ★ {f.urgent ? 'Urgent / Important' : 'Mark Urgent / Important'}
          </button>
          {f.urgent && (
            <div className="fu-urgent-by" style={{ marginTop: 6 }}>⭐ marked urgent by {f.urgentBy || '—'}{f.urgentNote ? `: ${f.urgentNote}` : ''}</div>
          )}
          {/* Admin-only Put aside (parks the order out of active/overdue/Today) */}
          {isAdmin && (
            <button type="button" className="fu-urgent-toggle" style={{ marginTop: 10, borderColor: '#64748b', color: f.putAside ? '#fff' : '#64748b', background: f.putAside ? '#64748b' : undefined }}
              onClick={() => setFollowupPutAside(fid, !f.putAside, { ...profile, isAdmin }).catch((e) => alert(`Could not update: ${e.message || e}`))}>
              🅿️ {f.putAside ? 'Put aside — tap to bring back' : 'Put aside (park for later)'}
            </button>
          )}
        </div>

        {/* Assigned to — at the BOTTOM */}
        <div className="section-title">Assigned to</div>
        <div className="card card-tight">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="fu-assignee" style={{ width: 34, height: 34, fontSize: 13 }}>{initials(f.assignee || '?')}</span>
            <div style={{ flex: 1, minWidth: 0, fontWeight: 800, fontSize: 15 }}>{f.assignee || 'Unassigned'}</div>
          </div>
          <select className="select" style={{ marginTop: 10 }} value={curAssigneeId} onChange={onAssign}>
            <option value="">Unassigned</option>
            {assignable.map((u) => <option key={u.id} value={u.id}>{u.name}{u.code ? ` · ${u.code}` : ''}</option>)}
          </select>
        </div>
      </div>

      {acting && <ActionModal followup={f} itemLetter={acting} actor={profile} onClose={() => setActing(null)} />}
    </div>
  );
}
