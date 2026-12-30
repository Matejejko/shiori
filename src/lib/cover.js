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

/**
 * What a cover looks like, whatever its size and quality: is each of 16 × 16 squares lighter than the one to its right?
 * (each the average of 8 × 8 dots: browsers shrink a picture that far in different ways). 256 bits, see sameLook.
 */
export async function coverLook(blob) {
  const bmp = await createImageBitmap(blob), g = new OffscreenCanvas(136, 128).getContext('2d');
  g.drawImage(bmp, 0, 0, 136, 128);
  bmp.close();
  const px = g.getImageData(0, 0, 136, 128).data, light = new Float64Array(17 * 16), look = new Uint32Array(8);
  for (let n = 0; n < 136 * 128; n++) light[(n / 136 >> 3) * 17 + (n % 136 >> 3)] += 0.3 * px[n * 4] + 0.59 * px[n * 4 + 1] + 0.11 * px[n * 4 + 2];
  for (let i = 0; i < 256; i++) if (light[i + (i >> 4)] > light[i + (i >> 4) + 1]) look[i >> 5] |= 1 << (i & 31);
  return look;
}
const ones = (n) => { n -= (n >>> 1) & 0x55555555; n = (n & 0x33333333) + ((n >>> 2) & 0x33333333); return Math.imul((n + (n >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };
/** Nearly the same picture: at most 60 of the 256 bits differ (one cover from two sites: 22; the nearest two different covers of a real library: 92). */
export function sameLook(a, b) {
  let n = 0;
  for (let i = 0; i < 8 && n <= 60; i++) n += ones(a[i] ^ b[i]);
  return n <= 60;
}

// Cover URLs come from pages and synced data: never let one reach this machine or the home network.
// shortcut: a public DNS name that resolves to a private address still passes (no DNS API in extensions)
const V4 = '(?:(?:0|127|10)\\.\\d+|192\\.168|169\\.254|172\\.(?:1[6-9]|2\\d|3[01])|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7]))\\.\\d+\\.\\d+';
const ONE = '[^./?#@:\\[\\]]+|\\[[^\\]/]*\\]'; // a one-label name (resolves on the LAN), any IPv6 address
// these and every name under them. fritz.box: AVM home routers (and every device behind one), .box itself is public;
// the other endings are no public TLD (RFC 6762 appendix G; localhost.localdomain is in Fedora's hosts file,
// speedport.ip is Telekom's router)
const NAMES = ['localhost', 'fritz.box', 'myfritz.box', 'local', 'lan', 'internal', 'intranet', 'private', 'corp', 'home', 'ip', 'localdomain', 'localdomain4', 'localdomain6', 'home.arpa'];
const PRIVATE_HOST = new RegExp(`^(?:${V4}|${ONE}|(?:.*\\.)?(?:${NAMES.join('|').replaceAll('.', '\\.')}))\\.?$`, 'i');

/** A URL on this machine or the home network (unparsable counts as private). */
export function privateUrl(url) {
  try { return PRIVATE_HOST.test(new URL(url).hostname); } catch { return true; }
}

/**
 * Browser rules (declarativeNetRequest) that stop Shiori's own requests to the same addresses, a redirect's next hop
 * included (fetch itself can't stop there), but those to the sync server: the saved one and one being tried.
 */
export const GUARD_IDS = [1, 2, 3, 4, 5, 6];
export function guardRules(ownId, syncUrls = []) {
  // the address's host, wherever the URL puts it (no part can run past it); two regexes: Chrome refuses one over
  // 2 KB compiled, which one for both is. Such a refusal drops every rule: keep them short
  const at = (host) => ({ regexFilter: `^https?://(?:[^/?#@]*@)?(?:${host})\\.?(?::\\d+)?(?:[/?#]|$)`, isUrlFilterCaseSensitive: false });
  const block = (id, condition) => ({ id, priority: 1, action: { type: 'block' }, condition: { ...condition, initiatorDomains: [ownId] } });
  const origins = [...new Set(syncUrls.map((u) => { try { return new URL(u).origin; } catch { return 'null'; } }))].filter((o) => o !== 'null');
  return [block(1, at(V4)), block(2, at(ONE)), block(3, { requestDomains: NAMES.flatMap((n) => [n, `${n}.`]) }),
    // NAMES again: Firefox takes "nas.lan." for another name than "lan" and 128 looks only one level up (x.y.lan)
    block(6, { regexFilter: '^https?://[^/?#]*\\.(?:local(?:host|domain[46]?)?|(?:my)?fritz\\.box|lan|int(?:ernal|ranet)|private|corp|home(?:\\.arpa)?|ip)\\.?[:/]', isUrlFilterCaseSensitive: false }),
    ...origins.slice(0, 2).map((o, i) => ({ id: 4 + i, priority: 2, action: { type: 'allow' }, condition: { urlFilter: `|${o}/` } }))];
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
    if (!res.ok) throw Object.assign(new Error(`cover fetch failed: HTTP ${res.status}`), { status: res.status });
    if (res.url && PRIVATE_HOST.test(new URL(res.url).hostname)) throw new Error('cover URL redirected to a local or private address');
    const max = 15 * 1024 * 1024;
    if (Number(res.headers.get('content-length')) > max) throw new Error('cover image too large'); // before downloading it
    // as it comes: a body without a length (or with a wrong one) stops at the limit, not after all of it
    const parts = [], reader = res.body?.getReader();
    for (let size = 0; reader;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > max) { reader.cancel().catch(() => {}); throw new Error('cover image too large'); }
      parts.push(value);
    }
    return new Blob(parts, { type: res.headers.get('content-type') || '' });
  } finally {
    clearTimeout(t);
  }
}
