// Stats tab.
import { h, clear, fmtChap } from '../ui/dom.js';
import { computeStats, computeReading, MIN_PER_CHAPTER } from '../lib/stats.js';
import { $, knownKeys, labelFor, state } from './shared.js';

// ---------------------------------------------------------------------------------------
// stats

const fmtInt = (n) => Math.round(n).toLocaleString();
function statTile(value, label, sub, cls = '') {
  return h('div', { class: 'stat-tile ' + cls }, h('div', { class: 'v', text: value }), h('div', { class: 'l', text: label }), sub ? h('div', { class: 'sub', text: sub, attrs: { title: sub } }) : null);
}
const fmtWeek = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** Chapters per week: one hue, thin columns from a shared baseline, value on the current week, tooltip per column, table view. */
function weekChart(perWeek) {
  const max = Math.max(1, ...perWeek.map((w) => w.chapters));
  const tip = h('div', { class: 'wk-tip', attrs: { role: 'tooltip', hidden: true } });
  const show = (col, w) => {
    tip.textContent = `Week of ${fmtWeek(w.start)}: ${fmtInt(w.chapters)} ${w.chapters === 1 ? 'chapter' : 'chapters'}`;
    tip.hidden = false;
    const half = tip.offsetWidth / 2; // keep it inside the chart (it would widen the page on a phone)
    tip.style.left = `${Math.min(Math.max(col.offsetLeft + col.offsetWidth / 2, half), tip.parentElement.clientWidth - half)}px`;
  };
  const cols = perWeek.map((w, i) => {
    const last = i === perWeek.length - 1;
    const bar = h('span', { class: 'wk-bar' });
    bar.style.height = `${w.chapters ? Math.max(2, (w.chapters / max) * 100) : 0}%`;
    const col = h('div', { class: 'wk-col' + (last ? ' now' : '') },
      last && w.chapters ? h('span', { class: 'wk-val', text: fmtInt(w.chapters) }) : null, bar);
    col.addEventListener('mouseenter', () => show(col, w));
    col.addEventListener('mouseleave', () => { tip.hidden = true; });
    return col;
  });
  return h('figure', { class: 'wk' },
    h('figcaption', { class: 'muted small', text: 'Chapters per week, last 12 weeks' }),
    h('div', { class: 'wk-plot', attrs: { role: 'img', 'aria-label': `Chapters per week for the last 12 weeks: ${perWeek.map((w) => w.chapters).join(', ')}. This week ${perWeek.at(-1).chapters}. See the table below.` } },
      h('span', { class: 'wk-max muted', attrs: { 'aria-hidden': 'true' }, text: fmtInt(max) }), ...cols, tip),
    h('div', { class: 'wk-axis muted' }, perWeek.map((w, i) => h('span', { text: i % 4 === 0 || i === perWeek.length - 1 ? fmtWeek(w.start) : '' }))),
    h('details', { class: 'wk-table' }, h('summary', { class: 'muted small', text: 'Show as table' }),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Week of' }), h('th', { text: 'Chapters' }))),
        h('tbody', {}, [...perWeek].reverse().map((w) => h('tr', {}, h('td', { text: fmtWeek(w.start) }), h('td', { text: fmtInt(w.chapters) })))))));
}

export async function renderStats() {
  if (!state.lib) return;
  const s = computeStats(state.lib.entries, state.lib.seen || {});
  const r = computeReading(state.lib.days);
  const box = clear($('stats'));
  box.append(
    h('section', { class: 'stat-group' }, h('h2', { text: 'Reading log' }),
      h('div', { class: 'stat-grid five' },
        statTile(fmtInt(r.today), 'Today', `≈ ${fmtInt(r.today * MIN_PER_CHAPTER)} min`),
        statTile(fmtInt(r.week), 'Last 7 days', `≈ ${fmtInt((r.week * MIN_PER_CHAPTER) / 60)} h`),
        statTile(fmtInt(r.month), 'This month'),
        statTile(fmtInt(r.year), 'This year'),
        statTile(`${r.streak} d`, 'Reading streak', `longest ${r.longest} d`)),
      weekChart(r.perWeek),
      h('p', { class: 'muted small', text: r.since ? `Counting chapters you read on any synced device since ${new Date(r.since).toLocaleDateString()}.` : 'Counts start with the next chapter you read, on any synced device.' })),
    h('section', { class: 'stat-group' }, h('h2', { text: 'Reading' }),
      h('div', { class: 'stat-grid' },
        statTile(fmtInt(s.chapters), 'Chapters read', 'in pinned series', 'hero'),
        statTile(fmtInt(s.chaptersAll), 'Chapters incl. unpinned', s.unpinnedSeries ? `+ ${s.unpinnedSeries} series read but not pinned (30 days)` : 'nothing read unpinned in the last 30 days', 'hero'),
        statTile(`≈ ${fmtInt(s.hours)} h`, 'Time reading', `estimate: ${MIN_PER_CHAPTER} min per chapter`, 'hero'),
        statTile(String(s.activeWeek), 'Series read this week'),
        statTile(s.waiting.toLocaleString(undefined, { maximumFractionDigits: 1 }), 'Chapters waiting', `in ${s.withNew} series with new chapters`),
        statTile(s.longest ? fmtChap(s.longest.chap) : '–', 'Longest read', s.longest ? s.longest.name : ''))),
    h('section', { class: 'stat-group' }, h('h2', { text: 'Library' }),
      h('div', { class: 'stat-grid' },
        statTile(String(s.series), 'In library'),
        ...knownKeys('folder').map((f) => statTile(String(s.folders.get(f) || 0), labelFor('folder', f))),
        statTile(String(s.notStarted), 'Not started'),
        statTile(String(s.added30), 'Added in 30 days'),
        statTile(String(s.finishedYear), 'Finished this year'),
        statTile(s.avgScore === null ? '–' : (Math.round(s.avgScore * 10) / 10).toString(), 'Average score', s.scored ? `${s.scored} scored` : 'nothing scored yet'))),
    h('div', { class: 'stat-cols' },
      h('section', { class: 'stat-group' }, h('h2', { text: 'Most read sites' }),
        s.topSites.length ? h('ol', { class: 'rank' }, s.topSites.map(([site, n]) => h('li', {}, h('span', { text: site }), h('span', { class: 'n', text: `${fmtInt(n)} ch` })))) : h('p', { class: 'muted', text: 'Nothing read yet.' })),
      h('section', { class: 'stat-group' }, h('h2', { text: 'Top tags' }),
        s.topTags.length ? h('div', { class: 'tags' }, s.topTags.map(([t, n]) => h('span', { class: 'chip' }, labelFor('tag', t), h('span', { class: 'n', text: String(n) })))) : h('p', { class: 'muted', text: 'No tags yet.' }))),
  );
}
