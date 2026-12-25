// Moving every series of a site at once: the others' addresses on the new site, from one example address there.
import { getAdapter, entrySlug } from './adapters.js';

/** A title as sites write it in an address: "Hell's Paradise: Jigokuraku" -> "hells-paradise-jigokuraku". */
const slugOf = (name) => String(name ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f'’`]/g, '').normalize('NFC')
  .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').replace(/^-|-$/g, '');

/** Built-in sites with an id of each series in its address: no address there follows from another's. */
export const ID_SITES = new Set(['comix', 'mangadex', 'weebcentral', 'mangafire', 'kagane']);

/** How a series' title may stand in an address: as on the site it is on now (without that site's ids), and as its name says. */
export function titleSlugs(entry) {
  const a = getAdapter(entry.siteId), name = slugOf(entry.name);
  let s = String(entrySlug(entry)).replace(/[?#].*$/, '').replace(/\/+$/, '');
  s = s.slice(s.lastIndexOf('/') + 1);
  try { s = decodeURIComponent(s); } catch { /* keep raw */ }
  if (a?.slugKey) s = a.slugKey('id-title') === 'id' ? s.slice(s.indexOf('-') + 1) : a.slugKey(s); // "1j7n-berserk"; else the key is the title
  s = s.toLowerCase();
  // an id (a UUID, "01HX…", "list") says nothing about the title
  const title = s === name || (s.includes('-') && !/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(s));
  return [...new Set([title ? s : '', name])].filter(Boolean);
}

/**
 * Where a series' title stands in its address on the new site: which part of the path, what is around it there
 * ("solo-leveling-manhwa": the others end in "-manhwa" too), and what stands between its words.
 * @returns {{part:number, before:string, after:string, sep:string} | {id:true} | null} id: there is a number beside it or in a
 *   part of its own, which each series has its own of; null: the title is not in it
 */
export function titleIn(url, entry) {
  const u = new URL(url), parts = u.pathname.split('/');
  for (let i = parts.length - 1; i > 0; i--) {
    let s = parts[i];
    try { s = decodeURIComponent(s); } catch { /* keep raw */ }
    const words = s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, '-'); // solo_leveling.html
    if (words.length !== s.length) continue; // (a letter whose small form is longer: the places below would be off)
    for (const t of titleSlugs(entry).sort((a, b) => b.length - a.length)) {
      const k = `-${words}-`.indexOf(`-${t}-`); // whole words
      if (k < 0) continue;
      const before = s.slice(0, k), after = s.slice(k + t.length);
      if (/\d/.test(before + after) || parts.some((p, j) => j !== i && /^\d+$/.test(p))) return { id: true };
      return { part: i, before, after, sep: s.slice(k, k + t.length).includes('_') ? '_' : '-' };
    }
  }
  return null;
}

/** A series' likely addresses on the new site, built as the example `url` is (where: titleIn of the example). */
export function likeAddresses(url, where, entry) {
  return titleSlugs(entry).map((t) => {
    const u = new URL(url), parts = u.pathname.split('/');
    parts[where.part] = encodeURIComponent((where.before + t.replaceAll('-', where.sep) + where.after).toWellFormed()); // (half an emoji, imported)
    u.pathname = parts.join('/');
    return u.href;
  });
}
