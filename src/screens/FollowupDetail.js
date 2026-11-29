import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useUsersOnce } from '../hooks/useCollections';
import { formatDateTime, initials } from '../utils/format';
import { decorateFollowup, setFollowupAssignee } from '../utils/followups';
import { FuChip, LogActionModal } from '../components/FollowupCard';
import { IcBack } from '../components/Icons';

export default function FollowupDetail() {
  const { id } = useParams();
  const fid = decodeURIComponent(id);
  const { profile } = useAuth();
  const nav = useNavigate();
  const { data: users } = useUsersOnce();

  const [raw, setRaw] = useState(null);
  const [loading, setLoading] = useState(true);
  const [logging, setLogging] = useState(false);

  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'orderFollowups', fid), (snap) => {
      setRaw(snap.exists() ? { id: snap.id, ...snap.data() } : null);
      setLoading(false);
    }, (e) => { console.error('Follow-up load failed', e); setLoading(false); });
    return unsub;
  }, [fid]);

  const f = useMemo(() => (raw ? decorateFollowup(raw) : null), [raw]);
  const assignable = users.filter((u) => u.role === 'team' || u.role === 'admin');
  const history = useMemo(() => [...((f && f.history) || [])].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)), [f]);

  const onAssign = async (e) => {
    const u = assignable.find((x) => x.id === e.target.value);
    try { await setFollowupAssignee(fid, u ? { id: u.id, name: u.name } : { id: '', name: '' }); } catch { /* non-fatal */ }
  };

  if (loading) {
    return (
      <div className="app-shell">
        <div className="topbar"><button className="icon-btn" onClick={() => nav(-1)}><IcBack size={18} /></button><h1>Follow-up</h1></div>
        <div className="full-center" style={{ minHeight: '60vh' }}><div className="spinner" /></div>
      </div>
    );
  }
  if (!f) {
    return (
      <div className="app-shell">
        <div className="topbar"><button className="icon-btn" onClick={() => nav(-1)}><IcBack size={18} /></button><h1>Follow-up</h1></div>
        <div className="empty"><div className="big">🔍</div>This follow-up no longer exists.</div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <div className="topbar">
        <button className="icon-btn" onClick={() => nav(-1)}><IcBack size={18} /></button>
        <h1>Order {f.jewelCamNumber}</h1>
        {f.status === 'complete'
          ? <span className="badge" style={{ background: '#22c55e1a', color: '#22c55e' }}><span className="dot" style={{ background: '#22c55e' }} /> Complete</span>
          : <span className={`badge ${f.checkedToday ? 'fu-checked' : 'fu-pending'}`}>{f.checkedToday ? '✓ Checked today' : 'Pending'}</span>}
      </div>

      <div className="screen screen-pad-bottom">
        {/* Assignee */}
        <div className="card card-tight" style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          {f.assignee && <span className="fu-assignee" style={{ width: 30, height: 30 }}>{initials(f.assignee)}</span>}
          <select className="select" style={{ flex: 1 }} value={f.assigneeId || ''} onChange={onAssign}>
            <option value="">Unassigned</option>
            {assignable.map((u) => <option key={u.id} value={u.id}>{u.name}{u.code ? ` · ${u.code}` : ''}</option>)}
          </select>
        </div>

        {/* Items */}
        <div className="section-title">Items</div>
        {f.items.map((it) => (
          <div key={it.letter} className="card card-tight" style={{ marginBottom: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="fu-letter">{it.letter}</span>
              <span style={{ flex: 1, fontWeight: 700 }}>{it.name}</span>
              <FuChip stageKey={it.stage} small />
            </div>
            <div className="fu-meta" style={{ marginTop: 6 }}>
              <span className="chip spec-chip">{it.channel}{it.source === 'ajko' ? '' : ' · manual'}</span>
              {it.appOrderNo && <span>{it.appOrderNo}</span>}
              {it.supplierCode && <span>Supplier {it.supplierCode}</span>}
              {it.lastCheckedDate && <span>Checked {formatDateTime(it.lastCheckedDate)}</span>}
            </div>
          </div>
        ))}

        <button className="btn btn-primary btn-block" style={{ margin: '14px 0' }} onClick={() => setLogging(true)}>Log action</button>

        {/* History */}
        <div className="section-title">History</div>
        {history.length === 0 ? (
          <p className="faint" style={{ fontSize: 13 }}>No actions logged yet.</p>
        ) : (
          <div className="fu-timeline">
            {history.map((h, i) => (
              <div key={i} className="fu-event">
                <div className="fu-event-head">
                  <span className="fu-event-action">{h.action || 'Note'}</span>
                  <span className="faint" style={{ fontSize: 11.5 }}>{formatDateTime(h.timestamp)}</span>
                </div>
                {h.result && <div className="fu-event-result">{h.result}</div>}
                <div className="fu-meta" style={{ marginTop: 4 }}>
                  <span>by {h.by || '—'}</span>
                  {h.stageChange && <span className="chip spec-chip">{h.stageChange}</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {logging && <LogActionModal followup={f} actor={profile} onClose={() => setLogging(false)} />}
    </div>
  );
}
