import { useEffect, useState } from 'react';
import { thumbUrl } from '../utils/upload';

// Resolve each image's thumbnail URL ONCE and remember it, so lists don't re-ask.
const cache = new Map();

// Lazy, cached thumbnail <img>. Loads the SMALL variant (sm=100px / md=400px) of
// the SAME image — derived from that image's own path — and gracefully falls
// back to the original url if a thumbnail isn't available. Never loads the
// full-size image for display.
export default function ThumbImage({
  url, size = 'md', alt = '', className, style, onClick, onError,
}) {
  const key = `${size}:${url}`;
  const [src, setSrc] = useState(() => cache.get(key) || null);

  useEffect(() => {
    if (!url) { setSrc(null); return undefined; }
    const cached = cache.get(key);
    if (cached) { setSrc(cached); return undefined; }
    let alive = true;
    thumbUrl(url, size)
      .then((u) => { cache.set(key, u); if (alive) setSrc(u); })
      .catch(() => { cache.set(key, url); if (alive) setSrc(url); });
    return () => { alive = false; };
  }, [key, url, size]);

  return (
    <img
      src={src || undefined}
      alt={alt}
      className={className}
      style={style}
      loading="lazy"
      decoding="async"
      onClick={onClick}
      onError={onError}
    />
  );
}
