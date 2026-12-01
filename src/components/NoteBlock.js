import { avatarColor, avatarInitial, relDateTime } from '../utils/historyFormat';

// Shared "sticky note" renderer so the diary note looks identical everywhere it
// appears — order cards (compact chip), order detail, and the notes list (full).
// Amber block + coloured left border + 📝 icon; the author avatar uses that
// user's assigned colour. Dark-mode tint handled in theme.css.
//
// Reads note metadata written by setFollowupNote:
//   note, noteBy, noteAt (created), noteEditedBy, noteEditedAt (last edit)
// Old notes with no recorded author still render (text only, no "by").

// Compact chip for cards: truncated text + "who · when".
export function NoteChip({ followup, onClick }) {
  const text = String(followup?.note || '').trim();
  if (!text) return null;
  const who = followup.noteBy || '';
  const when = followup.noteAt || followup.noteEditedAt;
  return (
    <div className="note-chip" onClick={onClick} role={onClick ? 'button' : undefined}>
      <span className="note-chip-ic">📝</span>
      <div className="note-chip-body">
        <span className="note-chip-text">{text}</span>
        {(who || when) && (
          <span className="note-chip-meta">
            {who ? <b style={{ color: avatarColor(who) }}>{who}</b> : null}
            {who && when ? ' · ' : ''}
            {when ? relDateTime(when) : ''}
            {followup.noteEditedAt ? ' · edited' : ''}
          </span>
        )}
      </div>
    </div>
  );
}

// Full block for detail / notes list: full text + author avatar + created time +
// edit info.
export function NoteBlockFull({ followup }) {
  const text = String(followup?.note || '').trim();
  if (!text) return null;
  const who = followup.noteBy || '';
  const createdAt = followup.noteAt;
  const editedBy = followup.noteEditedBy || '';
  const editedAt = followup.noteEditedAt;
  return (
    <div className="note-full">
      <div className="note-full-head">
        <span className="note-full-ic">📝</span>
        <span className="note-full-label">Note</span>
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
