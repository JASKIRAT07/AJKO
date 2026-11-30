import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useUsersOnce, useDeleteRequests } from '../hooks/useCollections';
import { formatDateTime, formatDate, initials } from '../utils/format';
import {
  decorateFollowup, setFollowupAssignee, setFollowupNickname, setFollowupUrgent,
  toggleTask, taskDueSoon, deleteFollowupItem, updateManualItem, FU_CHANNELS,
  createDeleteRequest,
} from '../utils/followups';
import { STAGE_COLORS } from '../utils/stageColors';
import { FuChip, ActionModal } from '../components/FollowupCard';
import { MetalBadge } from '../components/Badges';
import { METAL_OPTIONS } from '../utils/format';
import { IcBack } from '../components/Icons';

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
  const assignable = users.filter((u) => u.role === 'team' || u.role === 'admin');
  // Resolve the current assignee to a selectable id even if only a name is
  // stored (e.g. the default "Harpreet" created before users loaded).
  const curAssigneeId = useMemo(() => {
    if (f && f.assigneeId) return f.assigneeId;
    if (f && f.assignee) { const u = assignable.find((x) => x.name === f.assignee); if (u) return u.id; }
    return '';
  }, [f, assignable]);
  const history = useMemo(() => [...((f && f.history) || [])].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)), [f]);
  const openTasks = useMemo(() => ((f && f.tasks) || []).filter((t) => !t.done), [f]);
  const doneTasks = useMemo(() => ((f && f.tasks) || []).filter((t) => t.done), [f]);
  // Item letters with a pending deletion request (staff → admin approval).
  const pendingDelete = useMemo(() => new Set(
    delReqs.filter((r) => r.followupId === fid && r.status === 'pending').map((r) => r.itemLetter),
  ), [delReqs, fid]);

  const onAssign = async (e) => {
    const u = assignable.find((x) => x.id === e.target.value);
    try { await setFollowupAssignee(fid, u ? { id: u.id, name: u.name } : { id: '', name: '' }); } catch { /* non-fatal */ }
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
    try { await updateManualItem(fid, letter, edit); setEditing(null); }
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

        {/* Tasks */}
        <div className="section-title">Tasks</div>
        {openTasks.length === 0 && doneTasks.length === 0 ? (
          <p className="faint" style={{ fontSize: 13 }}>No tasks. Add one from an item’s “Take action”.</p>
        ) : (
          <>
            {openTasks.map((t) => (
              <div key={t.id} className={`card card-tight fu-task ${taskDueSoon(t.dueDate) ? 'due' : ''}`} style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 11 }}>
                <button className="fu-task-check" title="Mark done" onClick={() => toggleTask(fid, t.id, true, profile)} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{t.note}</div>
                  <div className="fu-meta" style={{ marginTop: 3 }}>
                    {typeof t.dueDate === 'number' && (
                      <span style={{ color: taskDueSoon(t.dueDate) ? '#ef4444' : 'var(--ink-faint)', fontWeight: 700 }}>
                        {taskDueSoon(t.dueDate) ? 'Due · ' : ''}{formatDate(t.dueDate)}
                      </span>
                    )}
                    {t.by && <span>· {t.by}</span>}
                  </div>
                </div>
              </div>
            ))}
            {doneTasks.map((t) => (
              <div key={t.id} className="card card-tight" style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 11, opacity: 0.65 }}>
                <button className="fu-task-check done" title="Mark not done" onClick={() => toggleTask(fid, t.id, false, profile)}>✓</button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, textDecoration: 'line-through' }}>{t.note}</div>
                  <div className="fu-meta" style={{ marginTop: 3 }}>
                    <span>done</span>{t.doneBy && <span>· {t.doneBy}</span>}{t.doneAt && <span>· {formatDateTime(t.doneAt)}</span>}
                  </div>
                </div>
              </div>
            ))}
          </>
        )}

        {/* History */}
        <div className="section-title">History</div>
        {history.length === 0 && !f.createdAt ? (
          <p className="faint" style={{ fontSize: 13 }}>No actions logged yet.</p>
        ) : (
          <div className="fu-timeline">
            {history.map((h, i) => (
              <div key={i} className="fu-event">
                <div className="fu-event-head">
                  <span className="fu-event-action">{h.action || 'Note'}</span>
                  <span className="faint" style={{ fontSize: 13 }}>{formatDateTime(h.timestamp)}</span>
                </div>
                {h.result && <div className="fu-event-result">{h.result}</div>}
                <div className="fu-meta" style={{ marginTop: 4 }}>
                  <span>by {h.byName || h.by || '—'}</span>
                  {h.itemLetter && <span className="chip spec-chip">item {h.itemLetter}</span>}
                  {h.stageChange && <span className="chip spec-chip">{h.stageChange}</span>}
                </div>
              </div>
            ))}
            {f.createdAt && (
              <div className="fu-event">
                <div className="fu-event-head">
                  <span className="fu-event-action">Order opened</span>
                  <span className="faint" style={{ fontSize: 13 }}>{formatDateTime(f.createdAt)}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Nickname — kept visible, near the bottom */}
        <div className="section-title">Nickname</div>
        <div className="card card-tight" style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="input" style={{ flex: 1 }} autoComplete="off" value={nick}
              onChange={(e) => setNick(e.target.value)} placeholder="e.g. Sharma ji wedding" />
            {nick !== (f.nickname || '') && (
              <button className="btn btn-primary" style={{ flex: '0 0 auto' }}
                onClick={() => setFollowupNickname(fid, nick).catch((e) => alert(`Could not save: ${e.message || e}`))}>Save</button>
            )}
          </div>
          <button type="button" className={`fu-urgent-toggle ${f.urgent ? 'on' : ''}`} style={{ marginTop: 10 }}
            onClick={() => setFollowupUrgent(fid, !f.urgent).catch(() => {})}>
            ★ {f.urgent ? 'Urgent / Important' : 'Mark Urgent / Important'}
          </button>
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
