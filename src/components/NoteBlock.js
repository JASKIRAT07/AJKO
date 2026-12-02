import { avatarColor, avatarInitial, relDateTime } from '../utils/historyFormat';

// Shared "sticky note" renderer — identical look everywhere a note appears
// (cards, order detail, Notes view). Amber block + gold left border + 📝; the
// author avatar uses that user's assigned colour. Dark-mode tint in theme.css.
//
// Takes a note OBJECT (per item): { text, byName, at, editedBy, editedAt }.
// `itemLabel` (e.g. "A · Tikka") ties the note to its item.

// Compact chip for cards: truncated text + item + "who · when".
export function NoteChip({ note, itemLabel, onClick }) {
  const text = String(note?.text || '').trim();
  if (!text) return null;
  const who = note.byName || '';
  const when = note.at || note.editedAt;
  return (
    <div className="note-chip" onClick={onClick} role={onClick ? 'button' : undefined}>
      <span className="note-chip-ic">📝</span>
      <div className="note-chip-body">
        {itemLabel && <span className="note-chip-item">{itemLabel}</span>}
        <span className="note-chip-text">{text}</span>
        {(who || when) && (
          <span className="note-chip-meta">
            {who ? <b style={{ color: avatarColor(who) }}>{who}</b> : null}
            {who && when ? ' · ' : ''}
            {when ? relDateTime(when) : ''}
            {note.editedAt ? ' · edited' : ''}
          </span>
        )}
      </div>
    </div>
  );
}

// Full block for detail / Notes view: full text + item + author + created + edit.
export function NoteBlockFull({ note, itemLabel }) {
  const text = String(note?.text || '').trim();
  if (!text) return null;
  const who = note.byName || '';
  const createdAt = note.at;
  const editedBy = note.editedBy || '';
  const editedAt = note.editedAt;
  return (
    <div className="note-full">
      <div className="note-full-head">
        <span className="note-full-ic">📝</span>
        <span className="note-full-label">Note{itemLabel ? ` · ${itemLabel}` : ''}</span>
      </div>
      <div className="note-full-text">{text}</div>
      <div className="note-full-meta">
        {who ? (
          <span className="note-full-who">
            <span className="note-full-av" style={{ background: avatarColor(who) }}>{avatarInitial(who)}</span>
            <b>{who}</b>
            {createdAt ? <span className="note-full-time"> · created {relDateTime(createdAt)}</span> : null}
          </span>
        ) : (
          <span className="note-full-who"><i>author not recorded</i></span>
        )}
        <span className="note-full-edit">
          {editedAt ? `edited ${relDateTime(editedAt)}${editedBy && editedBy !== who ? ` by ${editedBy}` : ''}` : 'not edited'}
        </span>
      </div>
    </div>
  );
}

export default NoteBlockFull;
