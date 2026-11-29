import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useDeleteRequests } from '../hooks/useCollections';
import { approveDeleteRequest, rejectDeleteRequest } from '../utils/followups';
import { formatDateTime } from '../utils/format';
import BottomNav from '../components/BottomNav';
import { IcBack } from '../components/Icons';

export default function Approvals() {
  const { profile } = useAuth();
  const nav = useNavigate();
  const { data: requests } = useDeleteRequests(true);
  const [busy, setBusy] = useState('');

  const pending = useMemo(() => requests.filter((r) => r.status === 'pending'), [requests]);
  const reviewed = useMemo(() => requests.filter((r) => r.status !== 'pending').slice(0, 20), [requests]);

  const approve = async (r) => {
    const warn = `⚠️ APPROVE DELETION\n\nOrder ${r.jewelCamNumber} · item ${r.itemLetter}${r.appOrderNo ? ` (${r.appOrderNo})` : ''}\nRequested by ${r.requestedBy}.\n\n${r.source === 'ajko' ? 'This will ALSO delete the linked AJKO order.\n' : ''}The item is removed from all active views (the record is kept for recovery).\n\nApprove and delete?`;
    if (!window.confirm(warn)) return;
    setBusy(r.id);
    try { await approveDeleteRequest(r.id, r, profile); }
    catch (e) { alert(`Could not approve: ${e.message || e}`); }
    finally { setBusy(''); }
  };
  const reject = async (r) => {
    if (!window.confirm(`Reject the deletion request for order ${r.jewelCamNumber} item ${r.itemLetter}?`)) return;
    setBusy(r.id);
    try { await rejectDeleteRequest(r.id, profile); }
    catch (e) { alert(`Could not reject: ${e.message || e}`); }
    finally { setBusy(''); }
  };

  return (
    <div className="app-shell">
      <div className="topbar">
        <button className="icon-btn" onClick={() => nav(-1)}><IcBack size={18} /></button>
        <h1 style={{ flex: 1 }}>Approvals</h1>
        {pending.length > 0 && <span className="badge" style={{ background: '#ef44441a', color: '#dc2626' }}>{pending.length} pending</span>}
      </div>

      <div className="screen screen-pad-bottom">
        <div className="section-title">Pending deletions</div>
        {pending.length === 0 ? (
          <div className="empty"><div className="big">✅</div>No pending requests</div>
        ) : pending.map((r) => (
          <div key={r.id} className="card card-tight" style={{ marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 15 }}>Order {r.jewelCamNumber} · item {r.itemLetter}</div>
            <div className="fu-meta" style={{ marginTop: 4 }}>
              {r.itemName && <span>{r.itemName}</span>}
              <span className="chip spec-chip">{r.source === 'ajko' ? `AJKO ${r.appOrderNo || ''}` : 'Manual'}</span>
            </div>
            <div className="faint" style={{ fontSize: 12.5, marginTop: 6 }}>Requested by <b>{r.requestedBy}</b> · {formatDateTime(r.requestedAt)}</div>
            {r.source === 'ajko' && <div style={{ color: '#dc2626', fontSize: 12, fontWeight: 700, marginTop: 4 }}>⚠️ Also deletes the linked AJKO order</div>}
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button className="btn btn-ghost" style={{ flex: 1 }} disabled={busy === r.id} onClick={() => reject(r)}>Reject</button>
              <button className="btn btn-danger" style={{ flex: 1 }} disabled={busy === r.id} onClick={() => approve(r)}>{busy === r.id ? '…' : 'Approve & delete'}</button>
            </div>
          </div>
        ))}

        {reviewed.length > 0 && (
          <>
            <div className="section-title" style={{ marginTop: 18 }}>Recently reviewed</div>
            {reviewed.map((r) => (
              <div key={r.id} className="card card-tight" style={{ marginBottom: 8, opacity: 0.8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ flex: 1, fontWeight: 700 }}>Order {r.jewelCamNumber} · item {r.itemLetter}</span>
                  <span className="badge" style={r.status === 'approved' ? { background: '#ef44441a', color: '#dc2626' } : { background: '#6B72801a', color: '#6B7280' }}>{r.status === 'approved' ? 'Deleted' : 'Rejected'}</span>
                </div>
                <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>{r.requestedBy} → {r.reviewedBy || 'Admin'} · {formatDateTime(r.reviewedAt)}</div>
              </div>
            ))}
          </>
        )}
      </div>
      <BottomNav />
    </div>
  );
}
