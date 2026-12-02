import { useState, useCallback, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { hasPin, verifyPin, setUserPin } from '../utils/pin';

// Gate the app behind a 4-digit PIN for ADMIN + TEAM only. Vendors pass straight
// through (their experience is unchanged). The gate sits ON TOP of the already
// completed login — it never touches authentication. It locks on every fresh app
// load (state is not persisted), and stays unlocked while navigating in-session.
export default function PinGate({ children }) {
  const { profile, isVendor, logout } = useAuth();
  const [unlocked, setUnlocked] = useState(false);

  // No profile yet, or a vendor → no PIN gate at all.
  if (!profile || isVendor) return children;
  if (unlocked) return children;

  return <PinScreen profile={profile} onUnlock={() => setUnlocked(true)} onSignOut={logout} />;
}

function Dots({ n }) {
  return (
    <div className="pin-dots">
      {[0, 1, 2, 3].map((i) => <span key={i} className={`pin-dot ${i < n ? 'on' : ''}`} />)}
    </div>
  );
}

function Keypad({ onDigit, onBack, disabled }) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'];
  return (
    <div className="pin-pad">
      {keys.map((k, i) => {
        if (k === '') return <span key={i} />;
        if (k === '⌫') return <button key={i} type="button" className="pin-key pin-key--back" disabled={disabled} onClick={onBack}>⌫</button>;
        return <button key={i} type="button" className="pin-key" disabled={disabled} onClick={() => onDigit(k)}>{k}</button>;
      })}
    </div>
  );
}

function PinScreen({ profile, onUnlock, onSignOut }) {
  const setupMode = !hasPin(profile); // no PIN yet → first-time setup
  const [phase, setPhase] = useState(setupMode ? 'new' : 'enter'); // new | confirm | enter
  const [first, setFirst] = useState('');
  const [entry, setEntry] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = useCallback(async (code) => {
    if (phase === 'new') {
      setFirst(code); setEntry(''); setErr(''); setPhase('confirm'); return;
    }
    if (phase === 'confirm') {
      if (code !== first) { setErr('PINs didn’t match — start again.'); setFirst(''); setEntry(''); setPhase('new'); return; }
      setBusy(true);
      try { await setUserPin(profile.id, code); onUnlock(); }
      catch (e) { setErr(`Could not save PIN: ${e.message || e}`); setEntry(''); setBusy(false); }
      return;
    }
    // enter
    setBusy(true);
    const ok = await verifyPin(profile, code);
    if (ok) { onUnlock(); return; }
    setErr('Wrong PIN — try again.'); setEntry(''); setBusy(false);
  }, [phase, first, profile, onUnlock]);

  const onDigit = (d) => {
    if (busy || entry.length >= 4) return;
    const next = entry + d;
    setEntry(next);
    setErr('');
    if (next.length === 4) submit(next);
  };
  const onBack = () => { if (!busy) setEntry((e) => e.slice(0, -1)); };

  // Desktop: type the PIN on the physical keyboard (digits + Backspace).
  useEffect(() => {
    const onKey = (e) => {
      if (busy) return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        if (entry.length >= 4) return;
        const next = entry + e.key;
        setEntry(next); setErr('');
        if (next.length === 4) submit(next);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setEntry((v) => v.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, entry, submit]);

  const title = phase === 'new' ? 'Set a 4-digit PIN'
    : phase === 'confirm' ? 'Confirm your PIN'
      : 'Enter your PIN';
  const sub = phase === 'enter'
    ? `Locked · ${profile.name || ''}`
    : setupMode ? 'First time — choose a PIN to lock this screen' : '';

  return (
    <div className="pin-screen">
      <div className="pin-box">
        <div className="pin-logo">💎</div>
        <h2 className="pin-title">{title}</h2>
        {sub && <p className="pin-sub">{sub}</p>}
        <Dots n={entry.length} />
        {err && <div className="pin-err">{err}</div>}
        <Keypad onDigit={onDigit} onBack={onBack} disabled={busy} />
        <button type="button" className="pin-signout" onClick={onSignOut}>Sign out instead</button>
      </div>
    </div>
  );
}
