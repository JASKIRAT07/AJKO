import { memo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { formatDate } from '../utils/format';
import {
  fuStage, FU_ACTIONS, FU_ALL_STAGES, FU_CHANNELS, logAction, jewelCamId,
  setFollowupUrgent, istDayIndex, isToday,
} from '../utils/followups';
import { stageGlowStyle } from '../utils/stageColors';
import {
  avatarColor, avatarInitial, relDateTime, eventIcon, eventLabel,
} from '../utils/historyFormat';
import { useAuth } from '../context/AuthContext';
import { useUsers } from '../hooks/useCollections';
import { MetalBadge } from './Badges';
import ThumbImage from './ThumbImage';
import { NoteChip } from './NoteBlock';

// Small stage pill — used on sub-items and the detail view.
export function FuChip({ stageKey, small }) {
  const s = fuStage(stageKey);
  return (
    <span className="badge" style={{ background: `${s.color}1a`, color: s.color, ...(small ? { fontSize: 11, padding: '3px 8px' } : {}) }}>
      <span className="dot" style={{ background: s.color }} /> {s.label}
    </span>
  );
}

// Per-item unified "Log action" window. The item is already selected (no picker).
// Rendered via a PORTAL to <body> so its fixed overlay never resolves against a
// transformed ancestor card (which otherwise rendered it as a blank screen).
export function ActionModal({ followup, itemLetter, actor, onClose }) {
  const { data: users } = useUsers();
  const staff = (users || []).filter((u) => u.role === 'admin' || u.role === 'team');
  const item = (followup.items || []).find((it) => it.letter === itemLetter) || (followup.items || [])[0];
  const [action, setAction] = useState('');
  const [result, setResult] = useState('');
  const [newStage, setNewStage] = useState('');
  const [taskNote, setTaskNote] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [taskAsg, setTaskAsg] = useState(actor?.id || ''); // assignee defaults to creator
  const [busy, setBusy] = useState(false);
  // Moving a New-order item INTO a processed stage needs due date, where
  // processed and supplier code. We PRE-FILL from whatever the item already has
  // (e.g. filled earlier via Edit) and only ask if something is still missing.
  const [procDue, setProcDue] = useState(
    item && typeof item.dueDate === 'number' ? new Date(item.dueDate).toISOString().slice(0, 10) : '',
  );
  const [procChannel, setProcChannel] = useState((item && item.channel) || 'WhatsApp');
  const [procSupplier, setProcSupplier] = useState((item && item.supplierCode) || '');
  // A DIRECT move to a DONE stage (Order fulfilled / Customer cancelled) does
  // NOT need processing details — the order is delivered/cancelled, not being
  // processed. Where-processed + due date (+ supplier) stay OPTIONAL there; the
  // in-progress stages keep them compulsory.
  const DONE_STAGES_NO_DETAILS = ['order_fulfilled', 'customer_cancelled'];
  const movingToProcessed = !!item && item.stage === 'new_order' && !!newStage
    && newStage !== 'new_order' && !DONE_STAGES_NO_DETAILS.includes(newStage);
  // Already has all three? Then don't re-ask — the item is ready to process.
  const hasAllDetails = !!item
    && typeof item.dueDate === 'number'
    && !!(item.channel && String(item.channel).trim())
    && !!(item.supplierCode && String(item.supplierCode).trim());
  const needsDetails = movingToProcessed && !hasAllDetails;

  const save = async () => {
    if (!action || busy || !item) return;
    // "Added note" is the pure-note action — its result IS the note, so it must
    // carry some text. Other actions may have an empty result (a bare call).
    if (action === 'Added note' && !result.trim()) {
      alert('Type the note in “What happened?”.');
      return;
    }
    if (needsDetails && (!procDue || !procChannel.trim() || !procSupplier.trim())) {
      alert('Moving into a processed stage needs a due date, where processed, and supplier code.');
      return;
    }
    setBusy(true);
    try {
      const asg = staff.find((u) => u.id === taskAsg);
      await logAction(followup.id, {
        action,
        result: result.trim(),
        itemLetter: item.letter,
        newStage,
        task: taskNote.trim()
          ? { note: taskNote.trim(), dueDate: taskDue, assigneeId: asg ? asg.id : (actor?.id || ''), assigneeName: asg ? asg.name : (actor?.name || '') }
          : null,
        itemPatch: needsDetails
          ? { dueDate: new Date(procDue).getTime(), channel: procChannel, supplierCode: procSupplier.trim() }
          : null,
      }, actor);
      onClose();
    } catch (e) {
      alert(`Could not save: ${e.message || e}`);
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>Log action · {followup.jewelCamNumber} · item {item ? item.letter : itemLetter}</h3>
        {item && item.name && <p className="faint" style={{ marginTop: -6, fontSize: 13 }}>{item.name}</p>}

        <div className="section-title" style={{ marginTop: 4 }}>What did you do? <span className="req">*</span></div>
        <div className="pill-row" style={{ marginBottom: 6 }}>
          {FU_ACTIONS.map((a) => (
            <button key={a} type="button" className={`chip ${action === a ? 'chip-active' : ''}`} onClick={() => setAction(a)}>{a}</button>
          ))}
        </div>

        <div className="field" style={{ marginTop: 8 }}>
          <label>What happened? <span className="faint" style={{ fontWeight: 500 }}>(saved as the note)</span></label>
          <textarea className="textarea" autoComplete="off" value={result} onChange={(e) => setResult(e.target.value)} placeholder="e.g. Vendor says polish done, picking up tomorrow" />
        </div>

        <div className="field">
          <label>Move stage? <span className="faint" style={{ fontWeight: 500 }}>(optional)</span></label>
          <select className="select" value={newStage} onChange={(e) => setNewStage(e.target.value)}>
            <option value="">No change{item ? ` (now ${fuStage(item.stage).label})` : ''}</option>
            {FU_ALL_STAGES.map((s) => <option key={s.key} value={s.key} style={{ color: s.color }}>{s.label}</option>)}
          </select>
        </div>

        {needsDetails && (
          <div className="card card-tight" style={{ marginBottom: 12, background: 'var(--primary-soft)' }}>
            <div className="fu-filter-label" style={{ marginBottom: 8 }}>Processing details (required)</div>
            <div className="field"><label>Due date <span className="req">*</span></label>
              <input className="input" autoComplete="off" type="date" value={procDue} onChange={(e) => setProcDue(e.target.value)} /></div>
            <div className="row-2">
              <div className="field"><label>Where processed <span className="req">*</span></label>
                <select className="select" value={procChannel} onChange={(e) => setProcChannel(e.target.value)}>
                  {FU_CHANNELS.map((c) => <option key={c} value={c}>{c}</option>)}
                </select></div>
              <div className="field"><label>Supplier code <span className="req">*</span></label>
                <input className="input" autoComplete="off" value={procSupplier} onChange={(e) => setProcSupplier(e.target.value)} placeholder="e.g. THG" /></div>
            </div>
          </div>
        )}

        <div className="field">
          <label>Add a task? <span className="faint" style={{ fontWeight: 500 }}>(optional)</span></label>
          <input className="input" autoComplete="off" value={taskNote} onChange={(e) => setTaskNote(e.target.value)} placeholder="e.g. Karigar to send murki designs" />
          {taskNote.trim() && (
            <div className="row-2" style={{ marginTop: 8 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>Assign to</label>
                <select className="select" value={taskAsg} onChange={(e) => setTaskAsg(e.target.value)}>
                  {!staff.some((u) => u.id === actor?.id) && <option value={actor?.id || ''}>{actor?.name || 'Me'} (me)</option>}
                  {staff.map((u) => <option key={u.id} value={u.id}>{u.name}{u.id === actor?.id ? ' (me)' : ''}</option>)}
                </select>
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>Resurface on</label>
                <input className="input" autoComplete="off" type="date" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} />
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ flex: 1 }} disabled={!action || busy} onClick={save}>
            {busy ? 'Saving…' : 'Save & done'}
          </button>
        </div>
        <p className="faint" style={{ fontSize: 12, textAlign: 'center', margin: '10px 0 0' }}>Log an action on every order on your list, every day.</p>
      </div>
    </div>,
    document.body,
  );
}

// Mark-urgent popup — captures an optional short reason, then flags the order
// urgent (stored with the marker's name for "⭐ marked urgent by [name]").
function UrgentModal({ followup, actor, onClose }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try { await setFollowupUrgent(followup.id, true, actor, reason); onClose(); }
    catch (e) { alert(`Could not mark urgent: ${e.message || e}`); setBusy(false); }
  };
  return createPortal(
    <div className="modal-back" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>⭐ Mark urgent · {followup.jewelCamNumber}</h3>
        <p className="faint" style={{ marginTop: -6, fontSize: 13 }}>This puts the order on today’s list. Add a short reason (optional).</p>
        <div className="field">
          <label>Why is it urgent?</label>
          <input className="input" autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. customer called, needs it by Friday" autoFocus />
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button className="btn btn-ghost" style={{ flex: '0 0 auto' }} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ flex: 1 }} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Mark urgent'}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// Due date → { date, sub (days left / overdue / status), color }.
// Closed orders (fulfilled / Ready NPD / cancelled) aren't being worked, so they
// never show "overdue" or a countdown — just the date, neutrally.
function dueInfo(dueMs, closed) {
  if (typeof dueMs !== 'number') return null;
  if (closed) return { date: formatDate(dueMs), sub: null, color: 'var(--ink-soft)' };
  const diff = istDayIndex(dueMs) - istDayIndex(Date.now()); // IST calendar-day diff
  let sub; let color;
  if (diff < 0) { sub = `${Math.abs(diff)} day${Math.abs(diff) === 1 ? '' : 's'} overdue`; color = '#ef4444'; }
  else if (diff === 0) { sub = 'Due today'; color = '#f97316'; }
  else if (diff <= 3) { sub = `${diff} day${diff === 1 ? '' : 's'} left`; color = '#f59e0b'; }
  else { sub = `${diff} days left`; color = 'var(--ink-soft)'; }
  return { date: formatDate(dueMs), sub, color };
}

// Item-level card for the daily/critical toggle (one per qualifying AO item).
// Vendor-safe stage set is enforced by the caller; this just renders the item
// and raises the existing ITEM-scoped Log-action modal. Open → the item's order.
export function DailyItemCard({ f, item, actor, images = {} }) {
  const nav = useNavigate();
  const [showAction, setShowAction] = useState(false);
  const st = fuStage(item.stage);
  const img = (item.source === 'ajko' && item.orderId) ? images[item.orderId] : null;
  const d = typeof item.dueDate === 'number' ? istDayIndex(item.dueDate) - istDayIndex(Date.now()) : null;
  const overdue = d != null && d < 0;
  const daysTxt = d == null ? '' : (d < 0 ? `${-d}d overdue` : (d === 0 ? 'today' : `${d}d left`));
  const handled = (f.history || []).some((h) => isToday(h.timestamp) && (h.source === 'action' || (!h.source && h.action)) && h.itemLetter === item.letter);
  const go = () => nav(`/followups/${encodeURIComponent(jewelCamId(f.jewelCamNumber))}`);
  return (
    <div className="card" style={{ display: 'flex', gap: 12, padding: 11, marginBottom: 10, borderLeft: `5px solid ${st.color}` }}>
      <div onClick={go} style={{ flex: '0 0 auto', cursor: 'pointer' }}>
        {img ? <ThumbImage url={img} size="md" alt="" className="fu2-thumb" /> : <div style={{ width: 64, height: 64, borderRadius: 9, background: '#eee' }} />}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }} onClick={go}>
          <div style={{ minWidth: 0, cursor: 'pointer' }}>
            <div>
              <span style={{ fontWeight: 800, color: '#2F7FE4', fontSize: 15 }}>Jewelkam #{f.jewelCamNumber}</span>
              {' '}<span style={{ fontSize: 11, fontWeight: 800, color: '#888', background: '#f0efed', padding: '1px 6px', borderRadius: 6 }}>Item {item.letter}</span>
            </div>
            <div style={{ fontWeight: 600, fontSize: 13, marginTop: 2 }}>{item.name || '—'}</div>
          </div>
          <div style={{ textAlign: 'right', flex: '0 0 auto' }}>
            <div style={{ fontWeight: 800, fontSize: 14, color: overdue ? '#C0392B' : '#333' }}>{typeof item.dueDate === 'number' ? formatDate(item.dueDate) : '—'}</div>
            {daysTxt && <div style={{ fontSize: 11.5, fontWeight: 700, color: overdue ? '#C0392B' : '#777' }}>{daysTxt}</div>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 7 }}>
          {item.appOrderNo && <span style={{ fontWeight: 800, color: '#5a544f', fontSize: 12 }}>{item.appOrderNo}</span>}
          {item.supplierCode && <span className="badge" style={{ background: '#eef2ff', color: '#4f46e5' }}>{item.supplierCode}</span>}
          {item.metal && <MetalBadge metal={item.metal} small />}
          <FuChip stageKey={item.stage} small />
          <span className="badge" style={{ background: handled ? '#dcfce7' : '#fef3c7', color: handled ? '#166534' : '#92400e' }}>{handled ? '✓ Checked today' : '⏳ Pending'}</span>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <button type="button" className="btn btn-ghost" style={{ padding: '5px 10px', fontSize: 12.5 }} onClick={(e) => { e.stopPropagation(); setShowAction(true); }}>Log action</button>
          <button type="button" className="btn btn-ghost" style={{ padding: '5px 10px', fontSize: 12.5 }} onClick={go}>Open</button>
        </div>
      </div>
      {showAction && <ActionModal followup={f} itemLetter={item.letter} actor={actor} onClose={() => setShowAction(false)} />}
    </div>
  );
}

function FollowupCard({ followup, todayReason: reason, dailyFlag = null, images = {} }) {
  const nav = useNavigate();
  const { profile, isAdmin } = useAuth();
  const items = followup.activeItems || followup.items || [];
  const multi = items.length > 1;
  const stage = fuStage(followup.repStage);
  const stageColor = stage.color;
  const checked = followup.checkedToday;
  const lastEntry = followup.lastEntry;
  const lastBy = lastEntry ? (lastEntry.byName || lastEntry.by || 'System') : '';
  const [showAction, setShowAction] = useState(false);
  const [showUrgent, setShowUrgent] = useState(false);
  const [busyUrg, setBusyUrg] = useState(false);

  // Marking urgent is open to any member (opens a reason popup). Un-marking is
  // ADMIN-only; a non-admin tap just shows who marked it.
  const onUrgentClick = async (e) => {
    e.stopPropagation();
    if (busyUrg) return;
    if (!followup.urgent) { setShowUrgent(true); return; }
    if (!isAdmin) {
      alert(`⭐ Marked urgent by ${followup.urgentBy || '—'}${followup.urgentNote ? `: ${followup.urgentNote}` : ''}.\nOnly an admin can remove urgent.`);
      return;
    }
    setBusyUrg(true);
    try { await setFollowupUrgent(followup.id, false, { ...profile, isAdmin }); }
    catch (err) { alert(`Could not update: ${err.message || err}`); }
    setBusyUrg(false);
  };
  const logCall = (e) => {
    e.stopPropagation();
    if (multi) { nav(`/followups/${encodeURIComponent(jewelCamId(followup.jewelCamNumber))}`); return; }
    setShowAction(true); // single item → quick inline Log action
  };
  // Per-item channel + supplier (AJKO → "AO-xxx · supplier"; else "channel · SP").
  // The metal badge rides at the END of each item's own line (item-wise).
  const itemLines = items.map((it) => ({
    letter: it.letter,
    metal: it.metal,
    imgUrl: (it.source === 'ajko' && it.orderId) ? images[it.orderId] : null,
    text: (it.source === 'ajko'
      ? [it.appOrderNo, it.supplierCode].filter(Boolean).join(' · ')
      : [it.channel, it.supplierCode].filter(Boolean).join(' · ')) || '—',
  }));
  // Item name(s) — shown in black just below the order number.
  const itemNamesLine = items.map((it) => it.name).filter(Boolean).join(', ') || '—';
  // AO/SP (AJKO app details) shown below the stage strip, item-wise.
  const singleAoSp = itemLines[0] ? itemLines[0].text : '—';
  const singleMetal = items[0] ? items[0].metal : '';
  const di = dueInfo(followup.dueMs, followup.closed);
  const openTasks = followup.openTasks || [];

  const go = () => nav(`/followups/${encodeURIComponent(jewelCamId(followup.jewelCamNumber))}`);

  return (
    <div className={`card fu-card2 stage-glow-plain ${followup.attention ? 'fu-attention' : ''}`} style={{ marginBottom: 10, ...stageGlowStyle(stageColor) }}>
      <div className="fu2-head" onClick={go}>
        <div className="fu2-head-l">
          <div className="fu2-jk">
            <span className="fu2-jk-label">Jewelkam order ·</span>
            <span className="fu2-num">{followup.jewelCamNumber}</span>
            {followup.urgent && <span className="fu-urgent-tag">★ Urgent</span>}
          </div>
          <div className="fu2-itemname">{itemNamesLine}</div>
          {followup.nickname && <div className="fu2-nick">{followup.nickname}</div>}
          {followup.urgent && (
            <div className="fu-urgent-by">⭐ marked urgent by {followup.urgentBy || '—'}{followup.urgentNote ? `: ${followup.urgentNote}` : ''}</div>
          )}
          {reason && <span className={`today-pill today-pill--${reason.tone}`}>{reason.reason}</span>}
          {dailyFlag === 'risk' && <span className="daily-flag daily-flag--risk">⚠ Needs action</span>}
          {dailyFlag === 'done' && <span className="daily-flag daily-flag--done">✓ Handled today</span>}
          {dailyFlag === 'open' && <span className="daily-flag daily-flag--open">• Open · has a plan</span>}
        </div>
        <div className="fu2-head-r">
          {followup.status === 'complete'
            ? <span className="fu2-check done">Complete · {stage.label}</span>
            : <span className={`fu2-check ${checked ? 'done' : 'pending'}`}>Today’s check · {checked ? 'Done' : 'Pending'}</span>}
          {di && (
            <div className="fu2-duebox">
              <div className="fu2-duerow"><span className="fu2-duelabel">Due date</span><span className="fu2-due">{di.date}</span></div>
              {di.sub && <div className="fu2-duesub" style={{ color: di.color }}>{di.sub}</div>}
            </div>
          )}
        </div>
      </div>

      {/* Stage NAME on the strip, like the AJKO order cards */}
      <div className="fu2-stagebar" style={{ background: `${stageColor}1a`, color: stageColor }} onClick={go}>
        <span className="dot" style={{ background: stageColor }} /> {stage.label}
      </div>

      {/* Item name + channel + supplier, with a small Open button on the same row */}
      <div className="fu2-sub" onClick={go}>
        {multi ? (
          <div className="fu2-itemlines">
            {itemLines.map((il) => (
              <div key={il.letter} className="fu2-itemline" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {il.imgUrl && <ThumbImage url={il.imgUrl} size="md" alt="" className="fu2-thumb" />}
                <span className="fu2-itemtag">Item {il.letter}</span> <span className="fu2-ao">{il.text}</span>
                {il.metal && <MetalBadge metal={il.metal} small />}
              </div>
            ))}
          </div>
        ) : (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {itemLines[0] && itemLines[0].imgUrl && <ThumbImage url={itemLines[0].imgUrl} size="md" alt="" className="fu2-thumb" />}
            <span className="fu2-ao">{singleAoSp}</span>
            {singleMetal && <MetalBadge metal={singleMetal} small />}
          </span>
        )}
        {openTasks.length > 0 && <span className={`fu-taskflag ${followup.attention ? 'due' : ''}`}>⚑ {openTasks.length}</span>}
      </div>

      {/* Last update — most-recent history entry, matching the detail timeline
          (who · action chip · item · stage→stage in colour · result · time). */}
      {lastEntry && (
        <div className="fu2-hist" onClick={go}>
          <div className="fu2-hist-label">Last update</div>
          <div className="fu2-hist-entry">
            <span className="fu2-hist-dot" style={{ background: avatarColor(lastBy) }}>{avatarInitial(lastBy)}</span>
            <div className="fu2-hist-main">
              <div className="fu2-hist-top">
                <span className={`fu2-hist-chip ${lastEntry.source === 'action' || (!lastEntry.source && lastEntry.action) ? 'act' : 'sys'}`}>{eventIcon(lastEntry)} {eventLabel(lastEntry)}</span>
                {lastEntry.itemLetter && <span className="fu2-hist-isub">· Item {lastEntry.itemLetter}{lastEntry.itemName ? ` (${lastEntry.itemName})` : ''}</span>}
                <b className="fu2-hist-who">{lastBy}</b>
                <span className="fu2-hist-time">{relDateTime(lastEntry.timestamp)}</span>
              </div>
              {lastEntry.toStage && (
                <div className="fu2-hist-move">
                  {lastEntry.fromStage && (
                    <>
                      <span className="fu2-hist-stage" style={{ color: fuStage(lastEntry.fromStage).color }}>{fuStage(lastEntry.fromStage).label}</span>
                      <span className="fu2-hist-arrow">→</span>
                    </>
                  )}
                  <span className="fu2-hist-stage" style={{ color: fuStage(lastEntry.toStage).color }}>{fuStage(lastEntry.toStage).label}</span>
                </div>
              )}
              {lastEntry.result ? <p className="fu2-hist-note">“{lastEntry.result}”</p> : null}
            </div>
          </div>
        </div>
      )}

      {/* Sleek button row: Urgent · Log action (orange) · Open */}
      <div className="fu2-btnrow" onClick={(e) => e.stopPropagation()}>
        {!followup.closed && (
          <button type="button" className={`fu2-btn fu2-btn--urgent ${followup.urgent ? 'on' : ''}`} aria-pressed={followup.urgent} disabled={busyUrg} onClick={onUrgentClick}>
            {followup.urgent ? '★ Urgent' : '☆ Urgent'}
          </button>
        )}
        {/* Log action stays available on a CLOSED (fulfilled / Ready NPD /
            cancelled) order — it is the only way to move a stage BACK from the
            list. Urgent above remains hidden when closed. */}
        <button type="button" className="fu2-btn fu2-btn--take" onClick={logCall}
          title={multi ? 'Opens the order to pick an item' : 'Log an action on this item'}>
          {multi ? '📝 Log action →' : '📝 Log action'}
        </button>
        <button type="button" className="fu2-btn fu2-btn--open" onClick={(e) => { e.stopPropagation(); go(); }}>Open →</button>
      </div>

      {/* Per-item notes — one sticky-note chip per item that has a note. */}
      {Object.entries(followup.notesByLetter || {}).map(([letter, note]) => {
        const it = (followup.items || []).find((x) => x.letter === letter);
        const label = `${letter}${it && it.name ? ` · ${it.name}` : ''}`;
        return <NoteChip key={letter} note={note} itemLabel={label} onClick={go} />;
      })}

      {showAction && items[0] && (
        <ActionModal followup={followup} itemLetter={items[0].letter} actor={profile} onClose={() => setShowAction(false)} />
      )}
      {showUrgent && (
        <UrgentModal followup={followup} actor={{ ...profile, isAdmin }} onClose={() => setShowUrgent(false)} />
      )}
    </div>
  );
}

export default memo(FollowupCard);
