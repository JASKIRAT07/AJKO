import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  useOrders, useChannels, useFollowups, useUsersOnce,
} from '../hooks/useCollections';
import {
  decorateFollowup, ensureAjkoFollowups, unopenedAjkoCount, addManualItem,
  FU_OPEN_STAGES, FU_DONE, FU_STAGES, FU_CHANNELS, fuStage, jewelCamId,
  FU_CONFIG_ID, readConfig, setLatestJewelCam, planAutoOpen, autoOpenMissing,
  openSeriesNumber, numOf, DEFAULT_ASSIGNEE_NAME,
} from '../utils/followups';
import { STAGE_COLORS } from '../utils/stageColors';
import FollowupCard from '../components/FollowupCard';
import BottomNav from '../components/BottomNav';
import { IcSearch, IcPlus } from '../components/Icons';

const VIEWS = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Pending' },
  { key: 'checked', label: 'Checked' },
];
const GRID_CAP = 3000; // max tiles rendered (keeps the grid snappy)

export default function Followups() {
  const { profile, isAdmin, isTeam } = useAuth();
  const enabled = isAdmin || isTeam;
  const nav = useNavigate();
  const { data: rawOrders } = useOrders(profile);
  const { data: channels } = useChannels(profile);
  const { data: rawFollowupsAll } = useFollowups(enabled);
  const { data: users } = useUsersOnce();

  // Default owner (Harpreet), resolved to a real user id where possible.
  const defaultAssignee = useMemo(() => {
    const h = users.find((u) => (u.role === 'team' || u.role === 'admin') && /harpreet/i.test(u.name || ''));
    return h ? { id: h.id, name: h.name } : { id: '', name: DEFAULT_ASSIGNEE_NAME };
  }, [users]);

  // The reserved config doc is NOT a real order.
  const rawFollowups = useMemo(() => rawFollowupsAll.filter((f) => f.id !== FU_CONFIG_ID), [rawFollowupsAll]);
  const config = useMemo(() => readConfig(rawFollowupsAll), [rawFollowupsAll]);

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

  // Auto-open / sync AJKO orders (idempotent). Default owner = Harpreet.
  const syncingRef = useRef(false);
  const syncedIdsRef = useRef(new Set());
  useEffect(() => {
    if (!enabled || syncingRef.current || !rawOrders.length) return;
    syncingRef.current = true;
    ensureAjkoFollowups(rawOrders, followupMap, supplierCodeOf, syncedIdsRef.current, defaultAssignee)
      .catch((e) => console.error('Follow-up auto-open failed', e))
      .finally(() => { syncingRef.current = false; });
  }, [enabled, rawOrders, followupMap, supplierCodeOf, defaultAssignee]);

  const [mode, setMode] = useState('list'); // 'list' | 'map'
  const [view, setView] = useState('all');
  const [stageKey, setStageKey] = useState('');
  const [search, setSearch] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [sort, setSort] = useState('latest');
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
    if (view === 'pending') out = out.filter((f) => f.status === 'open' && (!f.checkedToday || f.attention));
    if (view === 'checked') out = out.filter((f) => f.checkedToday && !f.attention);
    const q = search.trim().toLowerCase();
    if (q) {
      out = out.filter((f) => String(f.jewelCamNumber || '').toLowerCase().includes(q)
        || String(f.nickname || '').toLowerCase().includes(q));
    }
    const rank = (f) => {
      if (f.status === 'complete') return 3;
      if (f.attention) return 0;
      return f.checkedToday ? 2 : 1;
    };
    const dueAsc = (a, b) => (a.dueMs == null ? Infinity : a.dueMs) - (b.dueMs == null ? Infinity : b.dueMs);
    const byNumberDesc = (a, b) => {
      const an = numOf(a.jewelCamNumber); const bn = numOf(b.jewelCamNumber);
      if (!Number.isNaN(an) && !Number.isNaN(bn)) return bn - an;
      return String(b.jewelCamNumber).localeCompare(String(a.jewelCamNumber));
    };
    const cmp = (urgentOnly || sort === 'due') ? dueAsc : byNumberDesc;
    return out.slice().sort((a, b) => rank(a) - rank(b) || cmp(a, b));
  }, [followups, view, stageKey, search, sort, urgentOnly]);

  const unopened = unopenedAjkoCount(rawOrders, rawFollowups);

  // ---- Feature 1: latest Jewel Cam number + auto-open ----
  const [latestInput, setLatestInput] = useState('');
  const [savingLatest, setSavingLatest] = useState(false);
  const [opening, setOpening] = useState(false);
  const plan = useMemo(() => planAutoOpen(followups, config.latestJewelCam), [followups, config.latestJewelCam]);

  const saveLatest = async () => {
    if (!latestInput.trim() || savingLatest) return;
    setSavingLatest(true);
    try { await setLatestJewelCam(latestInput, profile); setLatestInput(''); }
    catch (e) { alert(e.message || 'Could not save.'); }
    finally { setSavingLatest(false); }
  };
  const openMissing = async () => {
    if (!plan.toOpen.length || opening) return;
    if (!window.confirm(`Open ${plan.toOpen.length} new order${plan.toOpen.length > 1 ? 's' : ''} (New order, assigned ${defaultAssignee.name})?\n${plan.skipped} already exist and will be skipped.`)) return;
    setOpening(true);
    try {
      const res = await autoOpenMissing(plan.toOpen, defaultAssignee);
      alert(`Opened ${res.opened} order${res.opened === 1 ? '' : 's'}. Skipped ${res.skipped} already-existing.`);
    } catch (e) { alert(`Could not open: ${e.message || e}`); }
    finally { setOpening(false); }
  };

  // ---- Feature 3: order map grid ----
  const byNum = useMemo(() => {
    const m = {};
    followups.forEach((f) => { const n = numOf(f.jewelCamNumber); if (Number.isFinite(n)) m[n] = f; });
    return m;
  }, [followups]);
  const grid = useMemo(() => {
    const nums = Object.keys(byNum).map(Number);
    const max = config.latestJewelCam || (nums.length ? Math.max(...nums) : 0);
    let min = nums.length ? Math.min(...nums) : max;
    if (max - min + 1 > GRID_CAP) min = max - GRID_CAP + 1; // cap render count
    const range = [];
    for (let n = max; n >= min && n > 0; n -= 1) range.push(n); // newest first
    return { min, max, range, capped: (config.latestJewelCam || (nums.length ? Math.max(...nums) : 0)) - (nums.length ? Math.min(...nums) : 0) + 1 > GRID_CAP };
  }, [byNum, config.latestJewelCam]);

  const openTile = async (n) => {
    const f = byNum[n];
    const id = jewelCamId(String(n));
    if (!f) { try { await openSeriesNumber(n, defaultAssignee); } catch (e) { /* non-fatal */ } }
    nav(`/followups/${encodeURIComponent(id)}`);
  };

  return (
    <div className="app-shell">
      <div className="topbar">
        <h1 style={{ flex: 1 }}>Order Follow-up</h1>
        <div className="fu-seg" style={{ padding: 2 }}>
          <button type="button" className={mode === 'list' ? 'on' : ''} onClick={() => setMode('list')} style={{ padding: '7px 12px' }}>List</button>
          <button type="button" className={mode === 'map' ? 'on' : ''} onClick={() => setMode('map')} style={{ padding: '7px 12px' }}>Map</button>
        </div>
      </div>

      <div className="screen screen-pad-bottom">
        {/* Five stage-count boxes */}
        <div className="fu-stat-row">
          {FU_OPEN_STAGES.map((s) => {
            const active = stageKey === s.key && mode === 'list';
            return (
              <button key={s.key} type="button" className={`fu-stat ${active ? 'on' : ''}`}
                style={{ '--c': s.color }} onClick={() => { setMode('list'); setStageKey(active ? '' : s.key); }}>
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

        {/* Feature 1 — latest Jewel Cam number (admin), updated morning & evening */}
        {isAdmin && (
          <div className="card card-tight" style={{ marginTop: 12 }}>
            <div className="fu-filter-label">Latest Jewel Cam number</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <input className="input" inputMode="numeric" autoComplete="off" style={{ flex: 1 }}
                value={latestInput} onChange={(e) => setLatestInput(e.target.value)}
                placeholder={config.latestJewelCam ? `current: ${config.latestJewelCam}` : 'e.g. 1900'} />
              <button className="btn btn-primary" style={{ flex: '0 0 auto' }} disabled={savingLatest} onClick={saveLatest}>{savingLatest ? '…' : 'Set'}</button>
            </div>
            {config.latestJewelCam != null && (
              <div className="faint" style={{ fontSize: 12.5, marginTop: 8 }}>
                Up to <b>{config.latestJewelCam}</b> · {plan.toOpen.length} to open · {plan.skipped} already exist
              </div>
            )}
            {plan.toOpen.length > 0 && (
              <button className="btn btn-ghost btn-block" style={{ marginTop: 8 }} disabled={opening} onClick={openMissing}>
                {opening ? 'Opening…' : `Open ${plan.toOpen.length} missing order${plan.toOpen.length > 1 ? 's' : ''}`}
              </button>
            )}
          </div>
        )}

        {mode === 'map' ? (
          <MapGrid grid={grid} byNum={byNum} onTile={openTile} />
        ) : (
          <>
            {/* Filter area */}
            <div className="fu-filters">
              <div className="fu-filter-block">
                <div className="fu-filter-label">Check status</div>
                <div className="fu-seg fu-seg--full">
                  {VIEWS.map((v) => (
                    <button key={v.key} type="button" className={view === v.key ? 'on' : ''} onClick={() => setView(v.key)}>{v.label}</button>
                  ))}
                </div>
              </div>
              <div className="fu-filter-block">
                <div className="fu-filter-label">Urgency</div>
                <button type="button" className={`fu-urgent-btn ${urgentOnly ? 'on' : ''}`} aria-pressed={urgentOnly} onClick={() => setUrgentOnly((u) => !u)}>★ Urgent</button>
              </div>
              <div className="fu-filter-block fu-filter-inline">
                <div className="fu-filter-label" style={{ marginBottom: 0 }}>Due date</div>
                <div className="fu-seg">
                  <button type="button" className={sort === 'latest' ? 'on' : ''} onClick={() => setSort('latest')}>Latest first</button>
                  <button type="button" className={sort === 'due' ? 'on' : ''} onClick={() => setSort('due')}>Due date</button>
                </div>
              </div>
              <div className="pill-row fu-stage-chips">
                <button className={`chip ${!stageKey ? 'chip-active' : ''}`} onClick={() => setStageKey('')}>All stages</button>
                {[...FU_OPEN_STAGES, fuStage(FU_DONE)].map((s) => (
                  <button key={s.key} className={`chip ${stageKey === s.key ? 'chip-active' : ''}`}
                    style={stageKey === s.key ? { background: s.color, borderColor: s.color, color: '#fff' } : {}}
                    onClick={() => setStageKey(stageKey === s.key ? '' : s.key)}>{s.label}</button>
                ))}
              </div>
            </div>

            {/* Search + Open order */}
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
          </>
        )}
      </div>

      {showNew && <NewOrderModal onClose={() => setShowNew(false)} assignee={defaultAssignee} />}
      <BottomNav />
    </div>
  );
}

function MapGrid({ grid, byNum, onTile }) {
  if (!grid.range.length) {
    return <div className="empty"><div className="big">🗺️</div>Set a latest Jewel Cam number to see the order map.</div>;
  }
  return (
    <div style={{ marginTop: 14 }}>
      <div className="fu-grid-head">
        <span>Orders <b>{grid.min}</b>–<b>{grid.max}</b></span>
        {grid.capped && <span className="faint" style={{ fontSize: 11.5 }}>showing latest {grid.range.length}</span>}
      </div>
      <div className="fu-grid">
        {grid.range.map((n) => {
          const f = byNum[n];
          const color = f ? (f.status === 'complete' ? STAGE_COLORS.ready_npd : fuStage(f.repStage).color) : STAGE_COLORS.not_opened;
          return (
            <button key={n} type="button" className="fu-tile" style={{ background: color, color: f ? '#fff' : '#57534e' }} title={String(n)} onClick={() => onTile(n)}>
              {n}
            </button>
          );
        })}
      </div>
      <div className="fu-legend">
        <span className="fu-leg"><span className="fu-leg-dot" style={{ background: STAGE_COLORS.not_opened }} />Unopened</span>
        {FU_OPEN_STAGES.map((s) => <span key={s.key} className="fu-leg"><span className="fu-leg-dot" style={{ background: s.color }} />{s.label}</span>)}
        <span className="fu-leg"><span className="fu-leg-dot" style={{ background: STAGE_COLORS.ready_npd }} />Done · NPD</span>
      </div>
    </div>
  );
}

function NewOrderModal({ onClose, assignee }) {
  const [form, setForm] = useState({
    jewelCamNumber: '', itemName: '', dueDate: '', stage: 'new_order',
    nickname: '', channel: 'WhatsApp', supplierCode: '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const needsProc = form.stage !== 'new_order';
  const valid = form.jewelCamNumber.trim() && form.itemName.trim() && form.dueDate
    && (!needsProc || (form.supplierCode.trim() && form.channel.trim()));

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await addManualItem({ ...form, assignee });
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

        <div className="field"><label>Jewel Cam order number <span className="req">*</span></label>
          <input className="input" autoComplete="off" value={form.jewelCamNumber} onChange={(e) => set('jewelCamNumber', e.target.value)} placeholder="e.g. 1900" /></div>
        <div className="field"><label>Item name <span className="req">*</span></label>
          <input className="input" autoComplete="off" value={form.itemName} onChange={(e) => set('itemName', e.target.value)} placeholder="Tikka, Passa, Set…" /></div>
        <div className="field"><label>Due date <span className="req">*</span></label>
          <input className="input" autoComplete="off" type="date" value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} /></div>

        <div className="field"><label>Stage</label>
          <select className="select" value={form.stage} onChange={(e) => set('stage', e.target.value)}>
            {FU_STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select></div>

        {needsProc && (
          <div className="row-2">
            <div className="field"><label>Where processed <span className="req">*</span></label>
              <select className="select" value={form.channel} onChange={(e) => set('channel', e.target.value)}>
                {FU_CHANNELS.map((c) => <option key={c} value={c}>{c}</option>)}
              </select></div>
            <div className="field"><label>Supplier code <span className="req">*</span></label>
              <input className="input" autoComplete="off" value={form.supplierCode} onChange={(e) => set('supplierCode', e.target.value)} placeholder="e.g. THG" /></div>
          </div>
        )}

        <div className="field"><label>Nickname (optional)</label>
          <input className="input" autoComplete="off" value={form.nickname} onChange={(e) => set('nickname', e.target.value)} placeholder="e.g. Sharma ji wedding" /></div>

        <p className="faint" style={{ fontSize: 12, marginTop: -2 }}>Assigned to {assignee.name} by default — change it inside the order.</p>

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
