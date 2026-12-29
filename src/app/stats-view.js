// Stats tab.
import { h, clear, fmtChap } from '../ui/dom.js';
import { computeStats, computeReading, MIN_PER_CHAPTER } from '../lib/stats.js';
import { $, knownKeys, labelFor, state } from './shared.js';

// ---------------------------------------------------------------------------------------
// stats

const fmtInt = (n) => Math.round(n).toLocaleString();
function statTile(value, label, sub, cls = '') {
  return h('div', { class: 'stat-tile ' + cls }, h('div', { class: 'v', text: value }), h('div', { class: 'l', text: label }), sub ? h('div', { class: 'sub', text: sub }) : null);
}
// the reading log as a chart: per day (30), Monday-week (12) or month (12); the choice is kept on this device
let tableOpen = false; // "Show as table": the page is drawn again on every library change
const CHARTS = {
  day: { pick: 'Days', caption: 'Chapters per day, last 30 days', head: 'Day', every: 5, fmt: (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), tip: (d) => d },
  week: { pick: 'Weeks', caption: 'Chapters per week, last 12 weeks', head: 'Week of', every: 4, fmt: (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), tip: (d) => `Week of ${d}` },
  month: { pick: 'Months', caption: 'Chapters per month, last 12 months', head: 'Month', every: 3, fmt: (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }), tip: (d) => d },
};
const chartKind = () => { try { const k = localStorage.getItem('shiori.chart'); return CHARTS[k] ? k : 'week'; } catch { return 'week'; } };

/** Chapters per day / week / month: one hue, thin columns from a shared baseline, value on the current one, tooltip per column, table view. */
function barChart(rows, kind) {
  const c = CHARTS[kind];
  const max = Math.max(1, ...rows.map((w) => w.chapters));
  const tip = h('div', { class: 'wk-tip', attrs: { role: 'tooltip', hidden: true } });
  const show = (col, w) => {
    tip.textContent = `${c.tip(c.fmt(w.start))}: ${fmtInt(w.chapters)} ${w.chapters === 1 ? 'chapter' : 'chapters'}`;
    tip.hidden = false;
    const half = tip.offsetWidth / 2; // keep it inside the chart (it would widen the page on a phone)
    tip.style.left = `${Math.min(Math.max(col.offsetLeft + col.offsetWidth / 2, half), tip.parentElement.clientWidth - half)}px`;
  };
  const cols = rows.map((w, i) => {
    const last = i === rows.length - 1;
    const bar = h('span', { class: 'wk-bar' });
    bar.style.height = `${w.chapters ? Math.max(2, (w.chapters / max) * 100) : 0}%`;
    const col = h('div', { class: 'wk-col' + (last ? ' now' : '') },
      last && w.chapters ? h('span', { class: 'wk-val', text: fmtInt(w.chapters) }) : null, bar);
    col.addEventListener('mouseenter', () => show(col, w));
    col.addEventListener('mouseleave', () => { tip.hidden = true; });
    return col;
  });
  // the newest is labelled; the others every few columns, counted back from it so the last label never crowds it
  const labelled = (i) => (rows.length - 1 - i) % c.every === 0 && (i === rows.length - 1 || rows.length - 1 - i >= c.every);
  const fig = h('figure', { class: 'wk' },
    h('figcaption', { class: 'muted small', text: c.caption }),
    h('div', { class: 'wk-plot', attrs: { role: 'img', 'aria-label': `${c.caption}: ${rows.map((w) => w.chapters).join(', ')}. The newest ${rows.at(-1).chapters}. See the table below.` } },
      h('span', { class: 'wk-max muted', attrs: { 'aria-hidden': 'true' }, text: fmtInt(max) }), ...cols, tip),
    h('div', { class: 'wk-axis muted' }, rows.map((w, i) => h('span', { text: labelled(i) ? c.fmt(w.start) : '' }))),
    h('details', { class: 'wk-table', attrs: { open: tableOpen }, on: { toggle: (ev) => { tableOpen = ev.currentTarget.open; } } }, h('summary', { class: 'muted small', text: 'Show as table' }),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: c.head }), h('th', { text: 'Chapters' }))),
        h('tbody', {}, [...rows].reverse().map((w) => h('tr', {}, h('td', { text: c.fmt(w.start) }), h('td', { text: fmtInt(w.chapters) })))))));
  fig.style.setProperty('--n', rows.length);
  return fig;
}

/** The chart with its Days / Weeks / Months switch (picking one redraws only the chart). */
function readingChart(r) {
  const data = { day: r.perDay, week: r.perWeek, month: r.perMonth };
  let chart = barChart(data[chartKind()], chartKind());
  const pick = h('fieldset', { class: 'seg', attrs: { 'aria-label': 'Show the chart by' } },
    Object.entries(CHARTS).map(([k, c]) => h('label', { class: 'check' },
      h('input', { type: 'radio', name: 'chart', value: k, checked: k === chartKind(), on: { change: () => {
        try { localStorage.setItem('shiori.chart', k); } catch { /* ignore */ }
        const next = barChart(data[k], k);
        chart.replaceWith(next);
        chart = next;
      } } }), ` ${c.pick}`)));
  return h('div', { class: 'stack' }, pick, chart);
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
      readingChart(r),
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
