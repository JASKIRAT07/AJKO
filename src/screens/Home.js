import { useMemo, useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useOrders, useUsersOnce, useChannels, useCalls, decorateOrders } from '../hooks/useCollections';
import { initials } from '../utils/format';
import { RoleBadge } from '../components/Badges';
import OrderCard from '../components/OrderCard';
import { MetalFilter } from '../components/MetalControls';
import GreetingMascot from '../components/GreetingMascot';
import BottomNav from '../components/BottomNav';
import { IcSearch, IcBell, IcPlus, IcDiamond } from '../components/Icons';

export default function Home() {
  const { profile, isVendor } = useAuth();
  if (!profile) return null;
  return isVendor ? <VendorHome /> : <DashboardHome />;
}

function DashboardHome() {
  const { profile, build, isAdmin } = useAuth();
  const nav = useNavigate();
  const { data: rawOrders } = useOrders(profile);
  const { data: users } = useUsersOnce();
  const { data: channels } = useChannels(profile);
  // Upset-call flag (admin only; hidden until an upset call exists).
  const { data: calls } = useCalls(isAdmin);
  const upsetCall = isAdmin ? calls.find((c) => c.upset) : null;
  const upsetName = upsetCall ? (users.find((u) => u.id === upsetCall.vendorId)?.code || users.find((u) => u.id === upsetCall.vendorId)?.name || 'A vendor') : '';
  const orders = useMemo(() => decorateOrders(rawOrders), [rawOrders]);
  const channelCode = (id) => channels.find((c) => c.id === id)?.code || '';
  const creatorName = (id) => users.find((u) => u.id === id)?.name || 'Unknown';

  // Remember the dashboard's selected channel so returning here (e.g. Back from
  // an order) lands on the same channel, not reset to "All channels".
  const [channelFilter, setChannelFilter] = useState(() => sessionStorage.getItem('ajko_dash_channel') || 'all');
  useEffect(() => { sessionStorage.setItem('ajko_dash_channel', channelFilter); }, [channelFilter]);
  const [metalFilter, setMetalFilter] = useState(() => sessionStorage.getItem('ajko_dash_metal') || '');
  useEffect(() => { sessionStorage.setItem('ajko_dash_metal', metalFilter); }, [metalFilter]);

  // Render only a page of cards at a time; resets when the channel changes.
  const [shown, setShown] = useState(20);
  useEffect(() => { setShown(20); }, [channelFilter, metalFilter]);

  // Left-side channel-search entry point (an additional way to jump to a channel;
  // reuses the existing setChannelFilter — no selection-logic change).
  const [chanSearch, setChanSearch] = useState(false);
  const [chanQuery, setChanQuery] = useState('');
  const chanMatches = channels.filter((c) => {
    const q = chanQuery.trim().toLowerCase();
    return !q || `${c.code} ${c.name || ''}`.toLowerCase().includes(q);
  });
  // Fresh channel SELECTION starts the list at the top. (Back-navigation scroll
  // restore is separate — it runs on POP via ScrollManager, not here — so it's
  // unaffected.)
  const selectChannel = (id) => { setChannelFilter(id); window.scrollTo({ top: 0 }); };

  // Keep the selected channel visible in the horizontal bar on return (the bar's
  // own scrollLeft resets to 0 on remount). Scrolls ONLY the bar horizontally —
  // never the page — so the vertical order-list restoration is untouched.
  const channelBarRef = useRef(null);
  const activeChipRef = useRef(null);
  useEffect(() => {
    if (channelFilter === 'all') return;
    const bar = channelBarRef.current;
    const chip = activeChipRef.current;
    if (!bar || !chip) return;
    const barRect = bar.getBoundingClientRect();
    const chipRect = chip.getBoundingClientRect();
    const delta = (chipRect.left - barRect.left) - (bar.clientWidth / 2) + (chipRect.width / 2);
    bar.scrollLeft = Math.max(0, bar.scrollLeft + delta);
  }, [channelFilter, channels.length]);

  const filtered = orders.filter((o) => (channelFilter === 'all' || o.channelId === channelFilter)
    && (!metalFilter || o.metal === metalFilter));

  return (
    <div className="app-shell">
      <div className="faint" style={{ textAlign: 'center', fontSize: 10, padding: '4px 0 0', opacity: 0.6 }}>build {build}</div>
      <div className="topbar">
        <div className="logo-mark" style={{ width: 38, height: 38, borderRadius: 12, animation: 'none' }}><IcDiamond size={20} color="#fff" /></div>
        <h1>AJKO</h1>
        <button className="icon-btn" onClick={() => nav('/search')}><IcSearch size={18} /></button>
        <button className="icon-btn" onClick={() => nav('/notifications')}><IcBell size={18} /></button>
      </div>

      <div className="screen screen-pad-bottom">
        {upsetCall && (
          <div className="aic-homeflag" onClick={() => nav(`/ai-calls/${upsetCall.id}`)}>
            <div className="ic">⚠️</div>
            <div style={{ flex: 1 }}>
              <div className="t">{upsetName} got upset on a call</div>
              <div className="s">AI calls paused. Tap to hear the call &amp; smooth it over.</div>
            </div>
            <div className="go">›</div>
          </div>
        )}
        <div className="row-between" style={{ marginBottom: 16 }}>
          <GreetingMascot profile={profile} orders={orders} />
          <RoleBadge role={profile.role} />
        </div>

        {/* Metal filter — above the channel filter */}
        <div style={{ marginTop: 16 }}>
          <MetalFilter value={metalFilter} onChange={setMetalFilter} />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
          <button className="icon-btn" style={{ flexShrink: 0 }} aria-label="Search channels" onClick={() => { setChanQuery(''); setChanSearch(true); }}><IcSearch size={18} /></button>
          <div className="pill-row channel-bar" style={{ flex: 1 }} ref={channelBarRef}>
            <button className={`chip ${channelFilter === 'all' ? 'chip-active' : ''}`} onClick={() => selectChannel('all')}>All channels</button>
            {channels.map((c) => (
              <button key={c.id} ref={channelFilter === c.id ? activeChipRef : null} className={`chip ${channelFilter === c.id ? 'chip-active' : ''}`} onClick={() => selectChannel(c.id)}>{c.code}</button>
            ))}
          </div>
        </div>

        <div className="section-title">{channelFilter !== 'all' ? `${filtered.length} order${filtered.length === 1 ? '' : 's'}` : 'Recent orders'}</div>
        {filtered.length === 0 ? (
          <div className="empty"><div className="big">📦</div>No orders yet</div>
        ) : (
          <>
            {filtered.slice(0, shown).map((o) => (
              <OrderCard key={o.id} order={o} channelCode={channelCode(o.channelId)} createdByName={profile.role === 'team' ? creatorName(o.createdBy) : null} />
            ))}
            {filtered.length > shown && (
              <button className="btn btn-ghost btn-block" style={{ marginTop: 4 }} onClick={() => setShown((n) => n + 20)}>
                Load more ({filtered.length - shown} more)
              </button>
            )}
          </>
        )}
      </div>

      {chanSearch && (
        <div className="modal-back" onClick={() => setChanSearch(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Find a channel</h3>
            <input className="input" autoComplete="off" value={chanQuery} onChange={(e) => setChanQuery(e.target.value)} placeholder="Type a channel code or name…" />
            <div style={{ marginTop: 12, maxHeight: '50vh', overflowY: 'auto' }}>
              <button className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start', marginBottom: 6 }} onClick={() => { selectChannel('all'); setChanSearch(false); }}>All channels</button>
              {chanMatches.map((c) => (
                <button key={c.id} className="btn btn-ghost btn-block" style={{ justifyContent: 'flex-start', marginBottom: 6, color: channelFilter === c.id ? 'var(--primary)' : undefined }} onClick={() => { selectChannel(c.id); setChanSearch(false); }}>
                  {c.code}{c.name && c.name !== c.code ? ` · ${c.name}` : ''}
                </button>
              ))}
              {chanMatches.length === 0 && <div className="muted" style={{ fontSize: 13, padding: '8px 2px' }}>No channels match.</div>}
            </div>
            <button className="btn btn-ghost btn-block" style={{ marginTop: 8 }} onClick={() => setChanSearch(false)}>Close</button>
          </div>
        </div>
      )}

      <button className="fab" onClick={() => nav('/create')}><IcPlus size={26} /></button>
      <BottomNav />
    </div>
  );
}

function VendorHome() {
  const { profile, build } = useAuth();
  const nav = useNavigate();
  const { data: rawOrders } = useOrders(profile);
  const { data: channels } = useChannels(profile);
  const orders = useMemo(() => decorateOrders(rawOrders), [rawOrders]);

  return (
    <div className="app-shell">
      <div className="faint" style={{ textAlign: 'center', fontSize: 10, padding: '4px 0 0', opacity: 0.6 }}>build {build}</div>
      <div className="topbar">
        <div className="avatar" style={{ width: 38, height: 38, fontSize: 13 }}>{profile.code?.split('-').pop() || initials(profile.name)}</div>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 800 }}>{profile.code}</div>
          <div className="faint" style={{ fontSize: 12 }}>{profile.specialty || 'Karigar'}</div>
        </div>
        <button className="icon-btn" onClick={() => nav('/notifications')}><IcBell size={18} /></button>
      </div>

      <div className="screen screen-pad-bottom">
        <div style={{ marginBottom: 16 }}>
          <GreetingMascot profile={profile} orders={orders} />
        </div>

        <div className="section-title">My channels</div>
        {channels.length === 0 ? (
          <div className="empty"><div className="big">💬</div>No channels assigned yet</div>
        ) : (
          channels.map((c) => {
            const cOrders = orders.filter((o) => o.channelId === c.id);
            const cOverdue = cOrders.filter((o) => o.isOverdue).length;
            return (
              <div key={c.id} className="card" style={{ marginBottom: 12, display: 'flex', gap: 12, alignItems: 'center' }}>
                <div className="avatar" style={{ fontSize: 13 }}>{c.code}</div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700 }}>{c.code}{c.name && c.name !== c.code ? <span className="faint" style={{ fontWeight: 500 }}> · {c.name}</span> : null}</div>
                  <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>{cOrders.length} orders</div>
                </div>
                {cOverdue > 0 && <span className="badge" style={{ background: '#fde8e8', color: 'var(--red)' }}>{cOverdue} overdue</span>}
              </div>
            );
          })
        )}

        <div className="section-title">Recent orders</div>
        {orders.slice(0, 20).map((o) => <OrderCard key={o.id} order={o} />)}
      </div>
      <BottomNav />
    </div>
  );
}
