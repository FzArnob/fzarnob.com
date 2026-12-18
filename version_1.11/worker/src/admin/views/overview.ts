/** The Overview (1.10's admin/views/overview.php), with site speed, errors, links followed and more of the audience. */

import type { Overview } from '../dashboard';
import { ago, bars, barsOf, delta, duration, e, fmtDay, n, outcomeClass, path, seg } from '../helpers';
import { SELF } from './layout';

const RANGES: [number, string][] = [
  [1, 'Today'],
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
  [365, 'Year'],
];
const WEEKDAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function overviewView(o: Overview | null, days: number, offset: number, error: string | null, empty: boolean): string {
  const period = days === 1 ? 'all of yesterday' : 'previous ' + days + ' days';
  let out = `<header class="head"><div><h1>Overview</h1><p class="muted">Who came, how they found the site, what they read, and what they did next.</p></div></header>
<div class="filters"><div class="range" role="tablist" aria-label="Period">`;
  for (const [value, label] of RANGES) {
    out += `<a role="tab" aria-selected="${days === value}" class="${days === value ? 'is-on' : ''}" href="${SELF}?view=overview&amp;days=${value}">${e(label)}</a>`;
  }
  out += '</div>';
  if (o) {
    out += `<span class="fresh"><i></i>${e(fmtDay(o.range.from, 'j M'))} – ${e(fmtDay(o.range.to, 'j M Y'))} · compared with ${e(fmtDay(o.range.prev_from, 'j M'))} – ${e(fmtDay(o.range.prev_to, 'j M'))}</span>`;
  }
  out += '</div>';
  if (error) return out + `<div class="banner error">${e(error)}</div>`;
  if (empty || !o) return out + '<div class="empty card">The overview appears here as soon as the first visits are summarised.</div>';

  const now = o.kpis.now;
  const before = o.kpis.before;
  const trend = o.trend;
  out += `<script id="overview-data" type="application/json">${JSON.stringify({ trend }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')}</script>
<section class="kpis">
  <div class="kpi hero"><span>Visitors</span><b>${n(now.visitors)}</b>${delta(now.visitors, before.visitors, period)}<span class="hint">${n(now.new)} new this period</span><svg id="spark" viewBox="0 0 100 56" preserveAspectRatio="none" aria-hidden="true"></svg></div>
  <div class="kpi"><span>Sessions</span><b>${n(now.sessions)}</b>${delta(now.sessions, before.sessions, period)}<span class="hint">${now.per_visitor.toFixed(2)} per visitor</span></div>
  <div class="kpi"><span>Engaged sessions</span><b>${now.engaged_rate}%</b>${delta(now.engaged_rate, before.engaged_rate, period, true)}<span class="hint">stayed 10s+, scrolled, clicked or opened a second page</span></div>
  <div class="kpi"><span>Avg engaged time</span><b>${e(duration(now.engaged_time))}</b>${delta(now.engaged_time, before.engaged_time, period)}<span class="hint">per engaged session</span></div>
  <div class="kpi"><span>Reached out</span><b>${n(now.reached)}</b>${delta(now.reached, before.reached, period)}<span class="hint">form, email, social link or resume · ${n(now.contact)} messages</span></div>
</section>`;

  out += `<section class="card wide"><div class="card-head"><h2>${trend.unit === 'hour' ? 'Visits and page views per hour, today' : 'Visitors and page views per day'}</h2>
  <div class="head-tools"><div class="legend"><span><i style="background:var(--s1)"></i>${e(trend.series[0])}</span><span><i style="background:var(--s2)"></i>${e(trend.series[1])}</span><span><i style="background:var(--faint)"></i>${e(trend.series[2])}</span></div>
  <button type="button" class="toggle" id="trend-toggle" aria-pressed="false">Table</button></div></div>
  <div class="trend" id="trend"></div>
  <div class="table-wrap" id="trend-table" hidden><table class="table"><thead><tr><th>${trend.unit === 'hour' ? 'Hour' : 'Day'}</th>${trend.series.map((s) => `<th class="r">${e(s)}</th>`).join('')}</tr></thead><tbody>
  ${trend.points.map((p) => `<tr><td>${e(trend.unit === 'hour' ? p.label : fmtDay(p.label, 'D j M Y'))}</td><td class="r">${n(p.visitors)}</td><td class="r">${n(p.views)}</td><td class="r">${n(p.prev)}</td></tr>`).join('')}
  </tbody></table></div></section>`;

  const f = o.funnel;
  const all = Math.max(1, f[0][2]);
  let funnel = '';
  if (!f[0][2]) funnel = '<p class="bars-empty">No sessions in this period.</p>';
  else {
    funnel = '<div class="funnel">';
    f.forEach((step, i) => {
      const share = (100 * step[2]) / all;
      const drop = i && f[i - 1][2] ? Math.round(100 * (1 - step[2] / f[i - 1][2])) : null;
      funnel += `<div class="step" tabindex="0"><div class="step-name">${e(step[0])}<small>${e(step[1])}</small></div>
        <div class="step-track"><div class="step-fill" style="width:${share.toFixed(2)}%;background:var(--o${i + 1})"></div></div>
        <div class="step-val"><b>${share < 10 && share > 0 ? share.toFixed(1) : Math.round(share)}%</b><small>${n(step[2])}${drop !== null ? ' · −' + drop + '%' : ''}</small></div></div>`;
    });
    funnel += '</div>';
  }
  out += `<div class="grid g-7-5"><section class="card"><div class="card-head"><h2>From visit to contact</h2><span class="sub">share of ${n(f[0][2])} sessions</span></div>${funnel}</section>
  <section class="card"><div class="card-head"><h2>Goals completed</h2><span class="sub">sessions that did it at least once</span></div>${bars(o.goals)}</section></div>`;

  out += '<section class="card wide"><div class="card-head"><h2>Where visitors came from</h2><span class="sub">channels, ranked by visitors</span></div>';
  if (!o.channels.length) out += '<p class="bars-empty">No sessions in this period.</p>';
  else {
    const top = Math.max(1, o.channels[0].visitors);
    out += `<div class="table-wrap"><table class="table"><thead><tr><th>Channel</th><th class="r">Visitors</th><th class="r">Engaged</th><th class="r">Avg engaged time</th><th class="r">Pages / session</th><th class="r">Reached out</th></tr></thead><tbody>`;
    for (const c of o.channels) {
      out += `<tr><td class="name">${e(c.channel)}${c.hosts.length ? ` <small class="muted">${e(c.hosts.join(', '))}</small>` : ''}</td>
        <td class="r">${n(c.visitors)}<span class="inbar" style="width:${Math.round((70 * c.visitors) / top)}px"></span></td><td class="r">${c.engaged_rate}%</td>
        <td class="r">${e(duration(c.engaged_time))}</td><td class="r">${c.pages.toFixed(1)}</td><td class="r">${n(c.reached)}</td></tr>`;
    }
    out += '</tbody></table></div>';
  }
  out += '</section>';

  let pages = '<p class="bars-empty">No page views in this period.</p>';
  if (o.pages.length) {
    pages = `<div class="table-wrap"><table class="table"><thead><tr><th>Page</th><th class="r">Views</th><th class="r">Avg time</th><th class="r">Read to end</th><th class="r">Left here</th></tr></thead><tbody>${o.pages
      .map((p) => `<tr><td class="name">${e(p.label)}</td><td class="r">${n(p.views)}</td><td class="r">${e(duration(p.time))}</td><td class="r">${p.read_end === null ? '–' : p.read_end + '%'}</td><td class="r">${p.exits}%</td></tr>`)
      .join('')}</tbody></table></div>`;
  }
  let cases = '<p class="bars-empty">No case study was opened in this period.</p>';
  if (o.cases.length) {
    const top = Math.max(1, o.cases[0].views);
    cases = `<div class="table-wrap"><table class="table"><thead><tr><th>Project</th><th class="r">Opened</th><th class="r">Avg time</th><th class="r">Read to end</th><th class="r">Demo / source</th></tr></thead><tbody>${o.cases
      .map(
        (c) =>
          `<tr><td class="name" title="${e(c.slug)}">${e(c.name)}</td><td class="r">${n(c.views)}<span class="inbar" style="width:${Math.round((50 * c.views) / top)}px"></span></td><td class="r">${e(duration(c.time))}</td><td class="r">${c.read_end}%</td><td class="r">${n(c.links)}</td></tr>`,
      )
      .join('')}</tbody></table></div>`;
  }
  out += `<div class="grid g2"><section class="card"><div class="card-head"><h2>Pages</h2><span class="sub">views, time on screen, how far people read</span></div>${pages}</section>
  <section class="card"><div class="card-head"><h2>Case studies</h2><span class="sub">opened, read, acted on</span></div>${cases}</section></div>`;

  let hmax = 0;
  for (let d = 1; d <= 7; d++) hmax = Math.max(hmax, ...o.heat[d]);
  let heat = '<p class="bars-empty">No sessions in this period.</p>';
  if (hmax) {
    heat = '<div class="heat" id="heat" role="img" aria-label="Sessions by weekday and hour"><div></div>';
    for (let h = 0; h < 24; h++) heat += `<div class="hl">${h % 6 === 0 ? h : ''}</div>`;
    for (let d = 1; d <= 7; d++) {
      heat += `<div class="rl">${WEEKDAYS[d]}</div>`;
      o.heat[d].forEach((value, h) => {
        heat += `<div class="c" tabindex="-1" data-tip="${WEEKDAYS[d]} ${String(h).padStart(2, '0')}:00" data-v="${value}" style="background:color-mix(in oklab, var(--s1) ${value ? Math.round(10 + (90 * value) / hmax) : 4}%, var(--surface))"></div>`;
      });
    }
    heat += `</div><div class="scale"><span>Fewer</span><div></div><span>More (${n(hmax)})</span></div>`;
  }
  out += `<div class="grid g2"><section class="card"><div class="card-head"><h2>How far down the home page</h2><span class="sub">share of ${n(o.sections.visits)} home visits</span></div>
    ${o.sections.visits ? bars(o.sections.steps, 100, true) : '<p class="bars-empty">No home visits in this period.</p>'}</section>
  <section class="card"><div class="card-head"><h2>When visitors come</h2><span class="sub">sessions by weekday and hour, visitor's own time</span></div>${heat}</section></div>`;

  const b = o.bot;
  out += `<section class="card wide"><div class="card-head"><h2>SyncBot</h2><a class="link" href="${SELF}?view=conversations&amp;days=${days === 365 ? 0 : Math.max(7, days)}">Read the conversations →</a></div>
  <div class="stats"><div class="stat"><b>${n(b.chats)}</b><span>conversations</span></div><div class="stat"><b>${n(b.questions)}</b><span>questions</span></div>
  <div class="stat"><b>${b.per_chat === null ? '–' : b.per_chat.toFixed(1)}</b><span>questions per chat</span></div>
  <div class="stat"><b>${b.answered_rate === null ? '–' : b.answered_rate + '%'}</b><span>answered</span></div><div class="stat"><b>${b.web_rate}%</b><span>used web search</span></div></div>
  <div class="grid g3 flush"><div><h3>What they ask about</h3>${barsOf(b.topics)}</div>
  <div><h3>Most asked</h3>${b.top.length ? '<ol class="qlist">' + b.top.map((q) => `<li><span>${e(q[0])}</span><em>${n(q[1])}</em></li>`).join('') + '</ol>' : '<p class="bars-empty">No questions in this period.</p>'}</div>
  <div><h3>Answered by</h3>${seg(b.models, ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--faint)'])}<h3>How answers ended</h3>${seg(b.outcomes, ['var(--good)', 'var(--warn)', 'var(--danger)'])}</div></div></section>`;

  const a = o.audience;
  out += `<div class="grid g3"><section class="card"><div class="card-head"><h2>Visitors</h2></div><h3 class="first">New and returning</h3>${seg({ New: a.new, Returning: a.returning }, ['var(--s1)', 'var(--s2)'])}
    <h3>Device</h3>${seg(a.devices, ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--faint)'])}<h3>Operating system</h3>${barsOf(a.systems)}</section>
  <section class="card"><div class="card-head"><h2>Places</h2><span class="sub">countries by visitors, cities by visits</span></div>${barsOf(a.countries)}<h3>Cities</h3>${barsOf(a.cities)}</section>
  <section class="card"><div class="card-head"><h2>Browsers and screens</h2><span class="sub">visitors</span></div>${barsOf(a.browsers)}<h3>Screen widths</h3>${barsOf(a.screens)}</section></div>
  <div class="grid g3"><section class="card"><div class="card-head"><h2>Languages</h2><span class="sub">the browser's first language</span></div>${barsOf(a.languages)}</section>
  <section class="card"><div class="card-head"><h2>Networks</h2><span class="sub">visits, by internet provider or company network</span></div>${barsOf(a.networks)}</section>
  <section class="card"><div class="card-head"><h2>Looks chosen</h2><span class="sub">switches in the look picker</span></div>${bars(o.themes)}</section></div>`;

  out += locationSection(o.location);

  let speed = '';
  const measured = o.speed.filter((s) => s.count);
  if (!measured.length) speed = '<p class="bars-empty">No measurements in this period. Pages report them as they are viewed.</p>';
  else {
    speed = `<div class="table-wrap"><table class="table"><thead><tr><th>Measure</th><th class="r">75% of views within</th><th class="r">Good</th><th class="r">Poor</th><th class="r">Page views measured</th></tr></thead><tbody>${measured
      .map((s) => {
        const value = s.p75 === null ? '–' : s.unit === 'ms' ? (s.p75 >= 1000 ? (s.p75 / 1000).toFixed(1) + ' s' : Math.round(s.p75) + ' ms') : s.p75.toFixed(2);
        const cls = s.p75 === null ? '' : s.p75 <= s.goodAt ? 'good' : s.p75 > s.poorAt ? 'bad' : 'warn';
        return `<tr><td class="name">${e(s.label)}</td><td class="r"><span class="pill ${cls}">${e(value)}</span></td><td class="r">${s.good}%</td><td class="r">${s.poor}%</td><td class="r">${n(s.count)}</td></tr>`;
      })
      .join('')}</tbody></table></div>`;
  }
  out += `<div class="grid g3"><section class="card"><div class="card-head"><h2>Site speed</h2><span class="sub">Core Web Vitals, from visitors' own browsers</span></div>${speed}</section>
  <section class="card"><div class="card-head"><h2>Errors on the site</h2><span class="sub">script errors visitors hit</span></div>${o.errors.length ? bars(o.errors) : '<p class="bars-empty">No errors in this period.</p>'}</section>
  <section class="card"><div class="card-head"><h2>Links followed out</h2><span class="sub">sites visitors went to from here</span></div>${bars(o.outbound)}</section></div>`;

  out += '<section class="card wide"><div class="card-head"><h2>Recent sessions</h2><span class="sub">each visit as a path through the site · open one for every step</span></div>';
  if (!o.recent.length) out += '<p class="bars-empty">No sessions yet.</p>';
  else {
    out += '<div class="table-wrap"><table class="table sessions"><thead><tr><th>When</th><th>Visitor</th><th>From</th><th>Path</th><th class="r">Time</th><th>Outcome</th></tr></thead><tbody>';
    for (const s of o.recent) {
      const href = `${SELF}?view=session&amp;key=${encodeURIComponent(s.sid)}&amp;m=${encodeURIComponent(s.m)}`;
      const where = [s.city, s.country].filter(Boolean).join(', ') || 'Unknown';
      out += `<tr class="row-link" data-href="${href}"><td class="muted"><a href="${href}">${e(ago(s.started, offset))}</a></td>
        <td><div class="who"><span class="mono">${e(s.fp.slice(-6))}${s.is_returning ? ' <span class="pill">returning</span>' : ''}</span><small>${e(where + ' · ' + (s.device_type || 'Unknown'))}</small></div></td>
        <td>${e(s.channel)}${s.referrer_host ? `<small class="muted block">${e(s.referrer_host)}</small>` : ''}</td>
        <td>${path(s.path)}</td><td class="r">${e(duration(s.seconds))}</td><td><span class="pill ${outcomeClass(s.outcome)}">${e(s.outcome)}</span></td></tr>`;
    }
    out += '</tbody></table></div>';
  }
  return out + '</section>';
}

/** Where visitors were, in detail: the host's place for each visitor's network address. */
function locationSection(l: Overview['location']): string {
  const table = (rows: [string, number][], head: string, empty: string, unit = 'Visits') => {
    if (!rows.length) return `<p class="bars-empty">${e(empty)}</p>`;
    const top = Math.max(1, rows[0][1]);
    return `<div class="table-wrap"><table class="table"><thead><tr><th>${e(head)}</th><th class="r">${e(unit)}</th></tr></thead><tbody>${rows
      .map(([label, count]) => `<tr><td class="name">${e(label)}</td><td class="r">${n(count)}<span class="inbar" style="width:${Math.round((50 * count) / top)}px"></span></td></tr>`)
      .join('')}</tbody></table></div>`;
  };
  let coords = '<p class="bars-empty">No coordinates in this period.</p>';
  if (l.coords.length) {
    const top = Math.max(1, l.coords[0].n);
    coords = `<div class="table-wrap"><table class="table"><thead><tr><th>Coordinates</th><th>Place</th><th class="r">Visits</th></tr></thead><tbody>${l.coords
      .map((c) => {
        const at = `${c.lat.toFixed(2)}, ${c.lon.toFixed(2)}`;
        const map = `https://www.openstreetmap.org/?mlat=${c.lat}&amp;mlon=${c.lon}#map=10/${c.lat}/${c.lon}`;
        return `<tr><td class="mono"><a href="${map}" target="_blank" rel="noopener noreferrer">${e(at)} ↗</a></td><td class="name">${e(c.place || '–')}</td><td class="r">${n(c.n)}<span class="inbar" style="width:${Math.round((50 * c.n) / top)}px"></span></td></tr>`;
      })
      .join('')}</tbody></table></div>`;
  }
  return `<section class="card wide"><div class="card-head"><h2>Where visitors were</h2><span class="sub">placed by the host from the visitor's network address · countries by unique visitors, the rest by visits · coordinates are the city's, not the visitor's</span></div>
  <div class="grid g3 flush"><div><h3>Countries</h3>${table(l.countries, 'Country', 'No visitors in this period.', 'Visitors')}</div>
  <div><h3>Regions</h3>${table(l.regions, 'Region', 'No regions in this period.')}</div>
  <div><h3>Cities</h3>${table(l.cities, 'City', 'No cities in this period.')}</div></div>
  <div class="grid g3 flush"><div><h3>Postal codes</h3>${table(l.postals, 'Postal code', 'No postal codes in this period.')}</div>
  <div><h3>Coordinates</h3>${coords}</div>
  <div><h3>Time zones</h3>${table(l.timezones, 'Time zone', 'No time zones in this period.')}</div></div>
  <div><h3>Network providers</h3>${table(l.networks, 'Network (AS number)', 'No networks in this period.')}</div></section>`;
}
