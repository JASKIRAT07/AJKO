import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { updatePassword } from 'firebase/auth';
import { doc, updateDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { initials } from '../utils/format';
import { RoleBadge } from '../components/Badges';
import BottomNav from '../components/BottomNav';
import { hasPin, isValidPin, verifyPin, setUserPin } from '../utils/pin';

export default function Profile() {
  const { profile, isVendor, role, logout } = useAuth();
  const nav = useNavigate();
  if (!profile) return null;

  return (
    <div className="app-shell">
      <div className="topbar"><h1>Profile</h1></div>
      <div className="screen screen-pad-bottom">
        <div className="center-col" style={{ marginBottom: 20 }}>
          <div className={`avatar lg ${isVendor ? '' : 'blue'}`}>{isVendor ? (profile.code?.split('-').pop() || initials(profile.name)) : initials(profile.name)}</div>
          <h2 style={{ margin: '12px 0 4px' }}>{isVendor ? profile.code : profile.name}</h2>
          <RoleBadge role={profile.role} />
          {isVendor && <div className="faint" style={{ marginTop: 6 }}>{profile.specialty || 'Karigar'}</div>}
        </div>

        <div className="card" style={{ marginBottom: 12 }}>
          <div className="section-title" style={{ marginTop: 0 }}>Account</div>
          <InfoRow k="Name" v={profile.name} />
          {profile.phone && <InfoRow k="Phone" v={profile.phone} />}
          {profile.email && !profile.email.endsWith('@ajko.app') && <InfoRow k="Email" v={profile.email} />}
          <InfoRow k="Code" v={profile.code} />
        </div>

        <EditProfile profile={profile} isVendor={isVendor} />
        {/* Team passwords are admin-managed only — no self-service change. */}
        {role !== 'team' && <ChangePassword />}
        {/* PIN lock — admin/team only (vendors never have a PIN). */}
        {!isVendor && <ChangePin profile={profile} />}

        <div className="card" style={{ marginBottom: 12 }}>
          <div className="row-between" onClick={() => nav('/notification-settings')} style={{ cursor: 'pointer' }}>
            <span style={{ fontWeight: 600 }}>🔔 Notifications</span><span className="faint">›</span>
          </div>
          <div className="divider" />
          <div className="row-between"><span style={{ fontWeight: 600 }}>🌐 Language</span><span className="faint">English ›</span></div>
        </div>

        <button className="btn btn-danger btn-block" onClick={logout}>Sign out</button>
      </div>
      <BottomNav />
    </div>
  );
}

function EditProfile({ profile, isVendor }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(profile.name || '');
  const [phone, setPhone] = useState(profile.phone || '');
  const [specialty, setSpecialty] = useState(profile.specialty || '');
  const [msg, setMsg] = useState('');
  const save = async () => {
    setMsg('');
    try {
      await updateDoc(doc(db, 'users', profile.id), { name, phone, specialty });
      setMsg('✓ Profile updated');
    } catch (e) { setMsg(e.message || 'Failed'); }
  };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="row-between" onClick={() => setOpen((o) => !o)} style={{ cursor: 'pointer' }}>
        <span style={{ fontWeight: 600 }}>✏️ Edit profile</span><span className="faint">{open ? '▾' : '›'}</span>
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          <div className="field"><label>Name</label><input className="input" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="field"><label>Phone</label><input className="input" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
          <div className="field" style={{ marginBottom: 8 }}><label>{isVendor ? 'Specialty' : 'Designation'}</label><input className="input" autoComplete="off" value={specialty} onChange={(e) => setSpecialty(e.target.value)} /></div>
          <button className="btn btn-primary btn-block" disabled={!name} onClick={save}>Save changes</button>
          {msg && <p style={{ fontSize: 13, marginBottom: 0, color: msg.startsWith('✓') ? 'var(--green)' : 'var(--red)' }}>{msg}</p>}
        </div>
      )}
    </div>
  );
}

function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState('');
  const save = async () => {
    setMsg('');
    try { await updatePassword(auth.currentUser, pw); setMsg('✓ Password updated'); setPw(''); }
    catch (e) { setMsg(e.code?.includes('recent-login') ? 'Please sign in again, then retry.' : (e.message || 'Failed')); }
  };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="row-between" onClick={() => setOpen((o) => !o)} style={{ cursor: 'pointer' }}>
        <span style={{ fontWeight: 600 }}>🔒 Change password</span><span className="faint">{open ? '▾' : '›'}</span>
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          <input className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="New password" />
          <button className="btn btn-primary btn-block" style={{ marginTop: 10 }} disabled={pw.length < 6} onClick={save}>Update password</button>
          {msg && <p style={{ fontSize: 13, marginBottom: 0, color: msg.startsWith('✓') ? 'var(--green)' : 'var(--red)' }}>{msg}</p>}
        </div>
      )}
    </div>
  );
}

// Change (or set) the user's own 4-digit PIN. Requires the old PIN if one exists.
function ChangePin({ profile }) {
  const [open, setOpen] = useState(false);
  const [oldPin, setOldPin] = useState('');
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const exists = hasPin(profile);
  const d = (s) => s.replace(/\D/g, '').slice(0, 4);
  const save = async () => {
    setMsg('');
    if (!isValidPin(p1)) { setMsg('New PIN must be 4 digits.'); return; }
    if (p1 !== p2) { setMsg('New PINs don’t match.'); return; }
    setBusy(true);
    try {
      if (exists) {
        const ok = await verifyPin(profile, oldPin);
        if (!ok) { setMsg('Current PIN is wrong.'); setBusy(false); return; }
      }
      await setUserPin(profile.id, p1);
      setMsg('✓ PIN updated'); setOldPin(''); setP1(''); setP2('');
    } catch (e) { setMsg(e.message || 'Failed'); }
    setBusy(false);
  };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="row-between" onClick={() => setOpen((o) => !o)} style={{ cursor: 'pointer' }}>
        <span style={{ fontWeight: 600 }}>🔢 {exists ? 'Change' : 'Set'} PIN</span><span className="faint">{open ? '▾' : '›'}</span>
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          {exists && (
            <input className="input" type="password" inputMode="numeric" autoComplete="off" value={oldPin}
              onChange={(e) => setOldPin(d(e.target.value))} placeholder="Current PIN" style={{ marginBottom: 8 }} />
          )}
          <input className="input" type="password" inputMode="numeric" autoComplete="off" value={p1}
            onChange={(e) => setP1(d(e.target.value))} placeholder="New 4-digit PIN" style={{ marginBottom: 8 }} />
          <input className="input" type="password" inputMode="numeric" autoComplete="off" value={p2}
            onChange={(e) => setP2(d(e.target.value))} placeholder="Confirm new PIN" />
          <button className="btn btn-primary btn-block" style={{ marginTop: 10 }} disabled={busy || !isValidPin(p1) || p1 !== p2 || (exists && oldPin.length !== 4)} onClick={save}>
            {busy ? 'Saving…' : (exists ? 'Update PIN' : 'Set PIN')}
          </button>
          {msg && <p style={{ fontSize: 13, marginBottom: 0, color: msg.startsWith('✓') ? 'var(--green)' : 'var(--red)' }}>{msg}</p>}
        </div>
      )}
    </div>
  );
}

export function InfoRow({ k, v }) {
  return (
    <div className="row-between" style={{ padding: '7px 0' }}>
      <span className="faint" style={{ fontSize: 13 }}>{k}</span>
      <span style={{ fontWeight: 600, fontSize: 14 }}>{v || '—'}</span>
    </div>
  );
}
