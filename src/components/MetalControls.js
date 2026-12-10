import { METAL_OPTIONS } from '../utils/format';

// Metal colours — shared by the create bar, the filter chips, and the form
// accent. `color` is the brand colour, `dark` a readable text tone, `soft` a
// light tint.
export const METAL_UI = {
  Gold: { color: '#C9A227', dark: '#8f6f12', soft: '#FBF4DE' },
  Silver: { color: '#9AA3AD', dark: '#5f6a75', soft: '#F1F3F5' },
  Diamond: { color: '#6FB6E8', dark: '#2E86C1', soft: '#EAF5FD' },
  Tamba: { color: '#B87333', dark: '#8a5320', soft: '#F6E9DC' }, // copper / bronze
};

// Segmented CREATE selector — the big coloured bar used in the new-order form
// and the manual Open-order form. value '' = none selected; tapping the active
// one clears it (metal stays optional).
export function MetalBar({ value, onChange }) {
  return (
    <div className="metal-bar">
      {METAL_OPTIONS.map((m) => {
        const c = METAL_UI[m];
        const on = value === m;
        return (
          <button key={m} type="button" className={`metal-seg ${on ? 'on' : ''}`}
            style={on
              ? { background: c.color, borderColor: c.color, color: '#fff', boxShadow: `0 6px 16px -6px ${c.color}` }
              : { borderColor: `${c.color}80`, color: c.dark }}
            onClick={() => onChange(on ? '' : m)}>
            <span className="metal-seg-dot" style={{ background: on ? '#fff' : c.color }} />{m}
          </button>
        );
      })}
    </div>
  );
}

// Compact outlined FILTER chips — reads as a filter (not a create selector).
// Used on the home screen and the tracker. value '' = all metals.
export function MetalFilter({ value, onChange }) {
  return (
    <div className="pill-row metal-filter">
      {METAL_OPTIONS.map((m) => {
        const c = METAL_UI[m];
        const on = value === m;
        return (
          <button key={m} type="button" className={`chip metal-chip ${on ? 'on' : ''}`}
            style={on
              ? { background: c.color, borderColor: c.color, color: '#fff' }
              : { borderColor: `${c.color}80`, color: c.dark }}
            onClick={() => onChange(on ? '' : m)}>
            <span className="metal-chip-dot" style={{ background: on ? '#fff' : c.color }} />{m}
          </button>
        );
      })}
    </div>
  );
}
