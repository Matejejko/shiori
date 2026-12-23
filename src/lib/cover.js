// Cover image -> ~240px wide WebP, keyed like MangaPin: local:<bytes>:<md5>.webp
// Needs createImageBitmap + OffscreenCanvas (Chrome service worker, Firefox event page).

import { coverKeyFor } from './mangapin.js';
import { bytesToB64 } from './base64.js';

export const COVER_WIDTH = 240;
const MAX_HEIGHT = 480; // very tall banners get cropped to a sane aspect

/** @param {Blob} blob source image  @returns {Promise<{key:string, b64:string, bytes:number}>} */
export async function makeCover(blob, width = COVER_WIDTH) {
  const bmp = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, width / bmp.width);
    const w = Math.max(1, Math.round(bmp.width * scale));
    const fullH = Math.max(1, Math.round(bmp.height * scale));
    const h = Math.min(fullH, MAX_HEIGHT);
    const canvas = new OffscreenCanvas(w, h);
    const g = canvas.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, w, fullH);
    const out = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
    if (out.type !== 'image/webp') throw new Error('this browser cannot encode WebP');
    const bytes = new Uint8Array(await out.arrayBuffer());
    return { key: coverKeyFor(bytes), b64: bytesToB64(bytes), bytes: bytes.length };
  } finally {
    bmp.close && bmp.close();
  }
}

// Cover URLs come from pages and synced data: never let one reach this machine or the home network.
// shortcut: a public DNS name that resolves to a private address still passes (no DNS API in extensions), and a
// redirect there is followed before res.url shows it (fetch can't stop at a hop; a declarativeNetRequest rule could)
const PRIVATE_HOST = /^(localhost|0\.\d+\.\d+\.\d+|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[.*\]|[^.]+|(.*\.)?fritz\.box|myfritz\.box|.*\.(local|lan|internal|intranet|private|corp|home|ip|localdomain[46]?|home\.arpa|localhost))\.?$/i;
// [^.]+: one-label names resolve on the LAN; fritz.box: AVM home routers (and every device behind one), .box itself
// is public; the other endings are no public TLD (RFC 6762 appendix G; localhost.localdomain is in Fedora's hosts
// file, speedport.ip is Telekom's router)

/** A URL on this machine or the home network (unparsable counts as private). */
export function privateUrl(url) {
  try { return PRIVATE_HOST.test(new URL(url).hostname); } catch { return true; }
}

/** Fetch an image URL (background worker: host permissions bypass CORS). */
export async function fetchImage(url, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('cover URL must be http(s)');
  if (PRIVATE_HOST.test(u.hostname)) throw new Error('cover URL points to a local or private address');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(u.href, { credentials: 'omit', cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error(`cover fetch failed: HTTP ${res.status}`);
    if (res.url && PRIVATE_HOST.test(new URL(res.url).hostname)) throw new Error('cover URL redirected to a local or private address');
    if (Number(res.headers.get('content-length')) > 15 * 1024 * 1024) throw new Error('cover image too large'); // before downloading it
    const blob = await res.blob();
    if (blob.size > 15 * 1024 * 1024) throw new Error('cover image too large');
    return blob;
  } finally {
    clearTimeout(t);
  }
}
