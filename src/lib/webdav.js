// Minimal WebDAV client on fetch(). Runs in the background worker only (host permissions
// make the requests CORS-exempt). The token is only ever placed in the Authorization header;
// errors never echo request headers.

export class DavError extends Error {
  constructor(message, status = 0, kind = 'http') {
    super(message);
    this.name = 'DavError';
    this.status = status;
    this.kind = kind; // 'http' | 'network' | 'auth' | 'conflict' | 'format'
  }
}

function utf8b64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

const encodePath = (p) => p.split('/').map((seg) => encodeURIComponent(seg)).join('/');

// plain words first; the request last, for a bug report
const netError = (method, path, err) => new DavError(`${err && (err.name === 'TimeoutError' || err.name === 'AbortError') ? 'The server timed out' : 'The server can’t be reached: offline, a wrong address, or a certificate this browser doesn’t trust'} (${method} ${path || '/'})`, 0, 'network');

export class WebDav {
  /**
   * @param {object} o
   * @param {string} o.url   WebDAV root of the user's space, e.g. https://host/remote.php/webdav/
   * @param {string} o.user
   * @param {string} o.token app token (HTTP Basic password)
   * @param {typeof fetch} [o.fetch]
   * @param {number} [o.timeoutMs]
   */
  constructor({ url, user, token, fetch: f, timeoutMs = 30000 }) {
    if (!url) throw new DavError('No server URL configured', 0, 'config');
    let u;
    try { u = new URL(url); } catch { throw new DavError('That is no full address: start it with https://, as in https://cloud.example.com', 0, 'config'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new DavError('Server URL must be http(s)', 0, 'config');
    // (a browser refuses to ask such an address, and the password in it would be kept as part of it)
    if (u.username || u.password) throw new DavError('Leave the username and password out of the server address: they have fields of their own', 0, 'config');
    // Basic auth sends the token in clear text over http: only allowed for this machine
    if (u.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) throw new DavError('Server URL must use https:// (the app password would travel unencrypted)', 0, 'config');
    this.root = u.href.endsWith('/') ? u.href : u.href + '/';
    this.auth = 'Basic ' + utf8b64(`${user}:${token}`);
    this.fetch = f || globalThis.fetch.bind(globalThis);
    this.timeoutMs = timeoutMs;
  }

  url(path) { return this.root + encodePath(path.replace(/^\/+/, '')); }

  async request(method, path, { headers = {}, body, okStatuses, size = 0 } = {}) {
    // one deadline for the whole exchange, body included: a connection that stalls mid-download
    // must not keep the sync waiting forever. A big file gets 1 s more per 20 KB, sent or expected back
    // (`size`): a 2.6 MB library.json still goes through a 0.2 Mbit/s link.
    // shortcut: so a stall is noticed only at that deadline ("Syncing…" 80 s for a 1 MB library.json, 4.7 min for a new
    // device's first read, which allows 5 MB; nothing is lost, the sync fails and retries). A deadline for the answer's
    // headers and then one per piece of its body would notice it in 30 s: worth it once stalls are reported
    const ms = this.timeoutMs + Math.ceil(Math.max(size, typeof body === 'string' ? new Blob([body]).size : body?.byteLength || 0) / 20);
    let res;
    for (let i = 0; ; i++) {
      const signal = AbortSignal.timeout(ms);
      try {
        res = await this.fetch(this.url(path), {
          method,
          headers: { Authorization: this.auth, ...headers },
          body,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'follow',
          signal,
        });
      } catch (err) {
        // a redirect the browser stopped (Shiori's rules: another address on this machine or the home network) fails as
        // no connection does: a HEAD that doesn't follow it tells them apart (it changes nothing on the server)
        if (!(err && (err.name === 'TimeoutError' || err.name === 'AbortError'))) {
          const probe = await this.fetch(this.url(path), { method: 'HEAD', headers: { Authorization: this.auth }, credentials: 'omit', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs) }).catch(() => null);
          if (probe?.type === 'opaqueredirect') throw new DavError(`The server sends Shiori on to another address, which can’t be reached (Shiori asks nothing else on this machine or the home network): enter the address your server uses in Sync settings (${method} ${path || '/'})`, 0, 'http');
        }
        throw netError(method, path, err);
      }
      // 425 Too Early: the server (OpenCloud) is still processing another device's upload of this file (seconds at most)
      if (res.status !== 425 || i >= 4) break;
      await new Promise((r) => setTimeout(r, 250 * 2 ** i));
    }
    this.lastDate = res.headers.get('date'); // the server's clock, from any answer (see sync.checkClock)
    // sent on to another server: the browser leaves the password behind, so its "no" there is no password problem
    if (res.redirected && new URL(res.url).origin !== new URL(this.root).origin) {
      throw new DavError(`The server sends Shiori on to ${new URL(res.url).origin}: enter that address in Sync settings (${method} ${path || '/'})`, res.status, 'http');
    }
    if (res.status === 401 || res.status === 403) {
      throw new DavError(`The server refused this username and app password: check both (${res.status}, ${method} ${path || '/'})`, res.status, 'auth');
    }
    if (okStatuses && !okStatuses.includes(res.status)) {
      const kind = res.status === 412 ? 'conflict' : 'http';
      const why = { 507: 'Your cloud is full: free some space there (nothing was lost)', 413: 'The server refuses a file this big: raise its upload limit (nginx: client_max_body_size)' }[res.status];
      throw new DavError(why ? `${why} (HTTP ${res.status}, ${method} ${path || '/'})` : `The server answered HTTP ${res.status} (${method} ${path || '/'})`, res.status, kind);
    }
    return res;
  }

  /** @returns {Promise<{text:string, etag:string|null}|null>} null if missing */
  async getText(path, { size } = {}) {
    const res = await this.request('GET', path, { okStatuses: [200, 404], size });
    if (res.status === 404) return null;
    return { text: await res.text().catch((e) => { throw netError('GET', path, e); }), etag: etagOf(res), date: res.headers.get('date') };
  }

  async getBytes(path) {
    const res = await this.request('GET', path, { okStatuses: [200, 404] });
    if (res.status === 404) return null;
    return new Uint8Array(await res.arrayBuffer().catch((e) => { throw netError('GET', path, e); }));
  }

  /**
   * Conditional PUT. Pass ifMatch (an ETag) to update, or ifNoneMatch:'*' to create.
   * Throws DavError kind 'conflict' on 412.
   */
  async put(path, body, { ifMatch, ifNoneMatch, contentType = 'application/octet-stream' } = {}) {
    const headers = { 'Content-Type': contentType };
    if (ifMatch) headers['If-Match'] = ifMatch.replace(/^W\//, ''); // (nginx marks the server's own ETag weak when it compresses, and a weak one never matches)
    if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
    const res = await this.request('PUT', path, { headers, body, okStatuses: [200, 201, 204] });
    return { status: res.status, etag: res.headers.get('etag') };
  }

  /** Create a collection; existing is fine. */
  async mkcol(path) {
    const res = await this.request('MKCOL', path.endsWith('/') ? path : path + '/', { okStatuses: [201, 405, 301] });
    return res.status === 201;
  }

  async delete(path) {
    const res = await this.request('DELETE', path, { okStatuses: [200, 204, 404] });
    return res.status !== 404;
  }

  async head(path) {
    const res = await this.request('HEAD', path, { okStatuses: [200, 404] });
    return res.status === 200 ? { etag: etagOf(res), size: Number(res.headers.get('content-length')) } : null;
  }

  /** PROPFIND; returns [{name, href, etag, size, dir}] for the children (Depth 1) or the item (Depth 0). */
  async propfind(path, depth = 1, { size } = {}) {
    const body = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:getcontentlength/><d:resourcetype/></d:prop></d:propfind>';
    const res = await this.request('PROPFIND', path, {
      headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' },
      body,
      okStatuses: [207, 404],
      size, // the answer's expected size (a long listing gets more time)
    });
    if (res.status === 404) return null;
    return parseMultistatus(await res.text().catch((e) => { throw netError('PROPFIND', path, e); }), this.url(path));
  }
}

// Apache's mod_deflate (mod_brotli) adds -gzip (-br) to the ETag of a compressed answer, Caddy also -zstd, and browsers always
// ask for compression; If-Match with that ETag never matches (ownCloud 10, Nextcloud on Apache: verified).
const etagOf = (res) => { const e = res.headers.get('etag'); return e && e.replace(/-(?:gzip|br|zstd)("?)$/, '$1'); };

const decodeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');

/** The insides of the elements `name` (any prefix, not nested), in one pass: an answer that never closes one can't stall Shiori. */
function* elements(xml, name) {
  const open = new RegExp(`<(?:[A-Za-z][\\w.-]*:)?${name}\\b[^<>]*>`, 'gi'), close = new RegExp(`</(?:[A-Za-z][\\w.-]*:)?${name}>`, 'gi');
  while (true) {
    const m = open.exec(xml);
    if (!m) return;
    if (m[0].endsWith('/>')) { yield ''; continue; }
    close.lastIndex = open.lastIndex;
    const end = close.exec(xml);
    if (!end) return;
    yield xml.slice(open.lastIndex, end.index);
    open.lastIndex = close.lastIndex;
  }
}

/** Namespace-prefix-agnostic multistatus parser (no DOMParser in service workers). */
export function parseMultistatus(xml, requestUrl) {
  const out = [];
  const first = (part, name) => elements(part, name).next().value;
  const reqPath = new URL(requestUrl).pathname.replace(/\/+$/, '');
  for (const block of elements(xml, 'response')) {
    const link = first(block, 'href');
    if (!link) continue;
    const href = decodeXml(link.trim());
    let pathname;
    try { pathname = new URL(href, requestUrl).pathname; } catch { continue; }
    const clean = pathname.replace(/\/+$/, '');
    // only successful propstat
    let etag = null, size = null, dir = false;
    for (const ps of elements(block, 'propstat')) {
      const st = first(ps, 'status');
      if (st && !/\s2\d\d\s/.test(st)) continue;
      const e = first(ps, 'getetag');
      if (e) etag = decodeXml(e.trim());
      const l = first(ps, 'getcontentlength');
      if (l) size = Number(l.trim());
      const rt = first(ps, 'resourcetype');
      if (rt && /collection\b/i.test(rt)) dir = true;
    }
    const segs = clean.split('/');
    let name;
    try { name = decodeURIComponent(segs[segs.length - 1]); } catch { name = segs[segs.length - 1]; }
    out.push({ href, name, etag, size, dir, self: clean === reqPath });
  }
  return out;
}

/**
 * The WebDAV folder for what the user typed: the address as given, or — for a bare server
 * address like https://cloud.example — the standard OpenCloud / Nextcloud / ownCloud paths.
 * Resolves to the first that answers; throws the most useful error otherwise.
 */
export async function findDavRoot({ url, user, token, fetch }) {
  let u;
  try { u = new URL(url); } catch { throw new DavError('That is no full address: start it with https://, as in https://cloud.example.com', 0, 'config'); }
  const tries = [u.href];
  if (u.pathname === '/' && !u.search) tries.push(`${u.origin}/remote.php/webdav/`, `${u.origin}/dav/files/${encodeURIComponent(user)}/`);
  let first = null;
  for (const t of tries) {
    try {
      if (await new WebDav({ url: t, user, token, fetch }).propfind('', 0)) return t;
      first ||= new DavError('WebDAV folder not found (404) — check the URL', 404);
    } catch (e) {
      if (e.kind !== 'http') throw e; // network, certificate, wrong token: trying other paths won't help
      first ||= e;
    }
  }
  if (first.status === 405) throw new DavError('That address is not a WebDAV folder (HTTP 405). Try just https://<server>, or the WebDAV address from your cloud (Help shows where to find it).', 405);
  throw first;
}
