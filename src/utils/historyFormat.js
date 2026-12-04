// Shared formatting for a single history entry — used by the FollowupDetail
// timeline AND the card's "last action" summary so they look identical.

export const ACTION_ICON = {
  Called: '📞', Messaged: '💬', 'Checked Jewelkam': '🔎',
  'Asked Jaskirat': '🙋', 'Asked Gurlal Singh': '🙋', 'Added note': '📝', Visited: '📍',
  'Order fulfilled': '🏆', 'Ready NPD': '🟢', 'Stage updated': '🔄',
  'Marked urgent': '⭐', 'Removed urgent': '☆', 'Details edited': '✏️',
  'Nickname set': '🏷️', Assigned: '👤', 'Note updated': '📝',
  'Note added': '📝', 'Note edited': '📝', 'Note cleared': '📝', Opened: '📂',
  'Task added': '✅', 'Task done': '☑️', 'Task reopened': '🔲',
  'Task edited': '✏️', 'Task reassigned': '🔁', 'Task deleted': '🗑️',
  'Put aside': '🅿️', 'Brought back': '↩️', Deleted: '🗑️', Removed: '🚫',
};

const AVATAR_COLORS = ['#2F7FE4', '#8A4FD6', '#E9B21E', '#00B3B3', '#F0652F', '#2E9E3F', '#06C4E0', '#854D0E', '#EC4899', '#6366F1'];
export function avatarColor(name) {
  const s = String(name || '?');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
export function avatarInitial(name) {
  return String(name || '?').trim().charAt(0).toUpperCase() || '?';
}

export function tsToMs(ts) {
  if (ts == null) return null;
  if (typeof ts === 'number') return ts;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (ts.seconds != null) return ts.seconds * 1000;
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

export function relDateTime(ts) {
  const ms = tsToMs(ts);
  if (ms == null) return '';
  const d = new Date(ms);
  const now = new Date();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  if (d.toDateString() === now.toDateString()) return `Today · ${time}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday · ${time}`;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} · ${time}`;
}

export function eventIcon(h) {
  if (!h) return '•';
  if (h.source === 'ajko-sync') return ACTION_ICON['Stage updated'];
  if (h.source === 'ajko-delete' || h.source === 'delete') return ACTION_ICON.Deleted;
  return ACTION_ICON[h.action] || '•';
}

export function eventLabel(h) {
  if (!h) return '';
  return h.action || (h.source === 'ajko-sync' ? 'Stage updated' : 'Note');
}
