import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useOrders, useChannels, useFollowups } from '../hooks/useCollections';
import {
  decorateFollowup, ensureAjkoFollowups, unopenedAjkoCount, addManualItem,
  FU_OPEN_STAGES, FU_DONE, FU_CHANNELS, fuStage,
} from '../utils/followups';
import FollowupCard from '../components/FollowupCard';
import BottomNav from '../components/BottomNav';
import { IcSearch, IcPlus } from '../components/Icons';

const VIEWS = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Pending' },
  { key: 'checked', label: 'Checked' },
];

export default function Followups() {
  const { profile, isAdmin, isTeam } = useAuth();
  const enabled = isAdmin || isTeam;
  const { data: rawOrders } = useOrders(profile);
  const { data: channels } = useChannels(profile);
  const { data: rawFollowups } = useFollowups(enabled);

  const supplierCodeOf = useMemo(() => {
    const map = {};
    channels.forEach((c) => { map[c.id] = c.code; });
    return (cid) => map[cid] || '';
  }, [channels]);

  const followups = useMemo(() => rawFollowups.map(decorateFollowup), [rawFollowups]);
  const followupMap = useMemo(() => {
    const m = {};
    rawFollowups.forEach((f) => { m[f.id] = f; });
    return m;
  }, [rawFollowups]);

  // Auto-open: mirror every open AJKO order into orderFollowups. Idempotent —
  // creates missing docs / appends missing items, never clobbers progress.
  const syncingRef = useRef(false);
  const syncedIdsRef = useRef(new Set());
  useEffect(() => {
    if (!enabled || syncingRef.current || !rawOrders.length) return;
    syncingRef.current = true;
    ensureAjkoFollowups(rawOrders, followupMap, supplierCodeOf, syncedIdsRef.current)
      .catch((e) => console.error('Follow-up auto-open failed', e))
      .finally(() => { syncingRef.current = false; });
  }, [enabled, rawOrders, followupMap, supplierCodeOf]);

  const [view, setView] = useState('all');
  const [stageKey, setStageKey] = useState('');
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [sort, setSort] = useState('latest'); // 'latest' (by order no) | 'due'
  const [urgentOnly, setUrgentOnly] = useState(false);

  const stageCounts = useMemo(() => {
    const c = {};
    followups.forEach((f) => {
      if (f.status === 'complete') return;
      c[f.repStage] = (c[f.repStage] || 0) + 1;
    });
    return c;
  }, [followups]);

  const openList = followups.filter((f) => f.status === 'open');
  const checkedToday = openList.filter((f) => f.checkedToday).length;

  const list = useMemo(() => {
    let out = followups;
    if (urgentOnly) out = out.filter((f) => f.urgent);
    if (stageKey) {
      out = out.filter((f) => (stageKey === FU_DONE
        ? f.status === 'complete'
        : f.status !== 'complete' && f.repStage === stageKey));
    }
    // Pending surfaces anything that still needs a look today: unchecked OR with
    // a task due/overdue (so task reminders pull it back even if checked).
    if (view === 'pending') out = out.filter((f) => f.status === 'open' && (!f.checkedToday || f.attention));
    if (view === 'checked') out = out.filter((f) => f.checkedToday && !f.attention);
    const q = search.trim().toLowerCase();
    if (q) {
      out = out.filter((f) => String(f.jewelCamNumber || '').toLowerCase().includes(q)
        || String(f.nickname || '').toLowerCase().includes(q));
    }
    // Needs-attention first, then open, then checked, then complete.
    const rank = (f) => {
      if (f.status === 'complete') return 3;
      if (f.attention) return 0;
      return f.checkedToday ? 2 : 1;
    };
    const dueAsc = (a, b) => (a.dueMs == null ? Infinity : a.dueMs) - (b.dueMs == null ? Infinity : b.dueMs);
    const byNumberDesc = (a, b) => {
      const an = parseFloat(a.jewelCamNumber); const bn = parseFloat(b.jewelCamNumber);
      if (!Number.isNaN(an) && !Number.isNaN(bn)) return bn - an;
      return String(b.jewelCamNumber).localeCompare(String(a.jewelCamNumber));
    };
    // Urgent filter is always ordered by nearest due date.
    const cmp = (urgentOnly || sort === 'due') ? dueAsc : byNumberDesc;
    return out.slice().sort((a, b) => rank(a) - rank(b) || cmp(a, b));
  }, [followups, view, stageKey, search, sort, urgentOnly]);

  const unopened = unopenedAjkoCount(rawOrders, rawFollowups);

  return (
    <div className="app-shell">
      <div className="topbar">
        <h1>Order Follow-up</h1>
      </div>

      <div className="screen screen-pad-bottom">
        {/* Five stage-count boxes */}
        <div className="fu-stat-row">
          {FU_OPEN_STAGES.map((s) => {
            const active = stageKey === s.key;
            return (
              <button key={s.key} type="button" className={`fu-stat ${active ? 'on' : ''}`}
                style={{ '--c': s.color }} onClick={() => setStageKey(active ? '' : s.key)}>
                <span className="fu-stat-n">{stageCounts[s.key] || 0}</span>
                <span className="fu-stat-l">{s.label}</span>
              </button>
            );
          })}
        </div>

        {/* Checked today X of Y */}
        <div className="fu-progress-wrap">
          <div className="fu-progress-head">
            <span>Checked today</span>
            <span><b>{checkedToday}</b> of {openList.length}</span>
          </div>
          <div className="fu-progress"><div className="fu-progress-fill" style={{ width: `${openList.length ? (checkedToday / openList.length) * 100 : 0}%` }} /></div>
        </div>

        {/* Filter area — neat, labelled, evenly spaced */}
        <div className="fu-filters">
          {/* 1 · Check status */}
          <div className="fu-filter-block">
            <div className="fu-filter-label">Check status</div>
            <div className="fu-seg fu-seg--full">
              {VIEWS.map((v) => (
                <button key={v.key} type="button" className={view === v.key ? 'on' : ''} onClick={() => setView(v.key)}>{v.label}</button>
              ))}
            </div>
          </div>

          {/* 2 · Urgency */}
          <div className="fu-filter-block">
            <div className="fu-filter-label">Urgency</div>
            <button type="button" className={`fu-urgent-btn ${urgentOnly ? 'on' : ''}`} aria-pressed={urgentOnly} onClick={() => setUrgentOnly((u) => !u)}>★ Urgent</button>
          </div>

          {/* 3 · Due date (label left, sort right) */}
          <div className="fu-filter-block fu-filter-inline">
            <div className="fu-filter-label" style={{ marginBottom: 0 }}>Due date</div>
            <div className="fu-seg">
              <button type="button" className={sort === 'latest' ? 'on' : ''} onClick={() => setSort('latest')}>Latest first</button>
              <button type="button" className={sort === 'due' ? 'on' : ''} onClick={() => setSort('due')}>Due date</button>
            </div>
          </div>

          {/* 4 · Stage filter chips */}
          <div className="pill-row fu-stage-chips">
            <button className={`chip ${!stageKey ? 'chip-active' : ''}`} onClick={() => setStageKey('')}>All stages</button>
            {[...FU_OPEN_STAGES, fuStage(FU_DONE)].map((s) => (
              <button key={s.key} className={`chip ${stageKey === s.key ? 'chip-active' : ''}`}
                style={stageKey === s.key ? { background: s.color, borderColor: s.color, color: '#fff' } : {}}
                onClick={() => setStageKey(stageKey === s.key ? '' : s.key)}>{s.label}</button>
            ))}
          </div>
        </div>

        {/* Search + Open a new order */}
        <div style={{ display: 'flex', gap: 8, margin: '12px 0' }}>
          <div className="fu-searchbox">
            <IcSearch size={16} />
            <input className="input" style={{ border: 'none', padding: '8px 4px', background: 'transparent' }}
              autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search order number…" />
          </div>
          <button className="btn btn-primary" style={{ flex: '0 0 auto', gap: 6 }} onClick={() => setShowNew(true)}>
            <IcPlus size={16} /> Open order{unopened > 0 && <span className="fu-badge-count">{unopened}</span>}
          </button>
        </div>

        {list.length === 0 ? (
          <div className="empty"><div className="big">📋</div>Nothing here{search || stageKey || view !== 'all' ? ' for this filter' : ' yet'}</div>
        ) : (
          list.map((f) => <FollowupCard key={f.id} followup={f} actor={profile} />)
        )}
      </div>

      {showNew && <NewOrderModal onClose={() => setShowNew(false)} />}
      <BottomNav />
    </div>
  );
}

function NewOrderModal({ onClose }) {
  const [form, setForm] = useState({
    jewelCamNumber: '', itemName: '', channel: 'WhatsApp', supplierCode: '', dueDate: '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const valid = form.jewelCamNumber.trim() && form.itemName.trim();

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await addManualItem(form);
      onClose();
    } catch (e) {
      alert(`Could not open order: ${e.message || e}`);
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>Open a new order</h3>
        <p className="faint" style={{ marginTop: -4, fontSize: 12.5 }}>For orders not placed through AJKO. AJKO orders appear here automatically.</p>

        <div className="field"><label>Jewel Cam order number <span className="req">*</span></label>
          <input className="input" autoComplete="off" value={form.jewelCamNumber} onChange={(e) => set('jewelCamNumber', e.target.value)} placeholder="e.g. 4821" /></div>
        <div className="field"><label>Item name <span className="req">*</span></label>
          <input className="input" autoComplete="off" value={form.itemName} onChange={(e) => set('itemName', e.target.value)} placeholder="Tikka, Passa, Set…" /></div>
        <div className="row-2">
          <div className="field"><label>Where processed</label>
            <select className="select" value={form.channel} onChange={(e) => set('channel', e.target.value)}>
              {FU_CHANNELS.map((c) => <option key={c} value={c}>{c}</option>)}
            </select></div>
          <div className="field"><label>Supplier code</label>
            <input className="input" autoComplete="off" value={form.supplierCode} onChange={(e) => set('supplierCode', e.target.value)} placeholder="—" /></div>
        </div>
        <div className="field"><label>Due date</label>
          <input className="input" autoComplete="off" type="date" value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} /></div>

        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ flex: 1 }} disabled={!valid || busy} onClick={save}>
            {busy ? 'Opening…' : 'Open order'}
          </button>
        </div>
      </div>
    </div>
  );
}
