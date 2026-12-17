/** Small pieces the admin's views share (1.10's admin/lib/view_helpers.php). Every value is escaped here. */

import { e } from '../lib/util';

export { e };

/** 154 -> "2m 34s". */
export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '–';
  seconds = Math.round(seconds);
  if (seconds < 60) return seconds + 's';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
  return Math.floor(seconds / 3600) + 'h ' + String(Math.floor((seconds % 3600) / 60)).padStart(2, '0') + 'm';
}

export function n(value: number): string {
  const v = Number(value) || 0;
  return v.toLocaleString('en-US', { maximumFractionDigits: Number.isInteger(v) ? 0 : 1, minimumFractionDigits: Number.isInteger(v) ? 0 : 1 });
}

/** The change against the period before, as a coloured arrow; $points for rates. */
export function delta(now: number, before: number, period: string, points = false): string {
  let text: string;
  let cls: string;
  if (points) {
    const diff = Math.round(now - before);
    text = (diff > 0 ? '▲ ' : diff < 0 ? '▼ ' : '') + Math.abs(diff) + ' pts';
    cls = diff > 0 ? 'up' : diff < 0 ? 'down' : '';
  } else if (before === 0) {
    text = now > 0 ? 'new' : 'no change';
    cls = now > 0 ? 'up' : '';
  } else {
    const pct = Math.round((100 * (now - before)) / before);
    text = (pct > 0 ? '▲ ' : pct < 0 ? '▼ ' : '') + Math.abs(pct) + '%';
    cls = pct > 0 ? 'up' : pct < 0 ? 'down' : '';
  }
  return `<small><span class="delta ${cls}">${e(text)}</span> vs ${e(period)}</small>`;
}

/** Ranked bars, one colour. rows: [label, value, note?]; of: the 100% mark (default: the largest). */
export function bars(rows: [string, number, string?][], of: number | null = null, pct = false): string {
  if (!rows.length || !rows.reduce((s, r) => s + r[1], 0)) return '<p class="bars-empty">Nothing in this period.</p>';
  const max = of || Math.max(...rows.map((r) => r[1]));
  let out = '<div class="bars">';
  for (const r of rows) {
    const width = max > 0 ? Math.min(100, (100 * r[1]) / max) : 0;
    out +=
      `<div class="bar${r[1] ? '' : ' is-zero'}" tabindex="0"><span class="bar-label">${e(r[0])}</span>` +
      `<span class="bar-value">${pct ? Math.round(r[1]) + '%' : n(r[1])}${r[2] !== undefined ? ' <small>' + e(r[2]) + '</small>' : ''}</span>` +
      `<div class="bar-track"><div class="bar-fill" style="width:${width.toFixed(2)}%"></div></div></div>`;
  }
  return out + '</div>';
}

export function barsOf(counts: Record<string, number>): string {
  return bars(Object.entries(counts).map(([label, value]) => [label, value]));
}

/** One whole split into parts: a tall segmented bar and its legend. */
export function seg(parts: Record<string, number>, colors: string[]): string {
  const entries = Object.entries(parts);
  const total = entries.reduce((s, [, v]) => s + v, 0);
  if (!total) return '<p class="bars-empty">Nothing in this period.</p>';
  const label = entries.map(([l, v]) => l + ' ' + Math.round((100 * v) / total) + '%').join(', ');
  let bar = `<div class="seg" role="img" aria-label="${e(label)}">`;
  let legend = '<div class="seg-legend">';
  entries.forEach(([name, value], i) => {
    const color = colors[i] ?? 'var(--faint)';
    if (!value) return;
    const share = Math.round((100 * value) / total);
    bar += `<div tabindex="0" style="flex:${Math.round(value)};background:${color}" data-tip="${e(name)}" data-v="${Math.round(value)}" data-s="${share}">${share >= 12 ? share + '%' : ''}</div>`;
    legend += `<span><i style="background:${color}"></i>${e(name)}</span>`;
  });
  return bar + '</div>' + legend + '</div>';
}

/**
 * A chat message as SyncBot showed it: the little Markdown it writes, from text
 * escaped first, so nothing a visitor or a model wrote can become markup.
 */
export function markdown(text: string): string {
  let h = e(text);
  h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  h = h.replace(/(?<![*\w])\*([^*\n]+)\*(?!\w)/g, '<i>$1</i>');
  h = h.replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, '<i>$1</i>');
  h = h.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer nofollow">$1</a>');
  h = h.replace(/^#{1,4}\s+(.+)$/gm, '<b>$1</b>');
  h = h.replace(/^\s*[-*]\s+/gm, '• ');
  return nl2br(h);
}

export function nl2br(h: string): string {
  return h.replace(/\r?\n/g, '<br />\n');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A date like PHP's date(): j M Y H i s D, on the analytics clock. */
export function fmt(ms: number, pattern: string, offset: number): string {
  const d = new Date(ms + offset * 60_000);
  return pattern.replace(/[jMYHisDd]/g, (c) => {
    switch (c) {
      case 'j':
        return String(d.getUTCDate());
      case 'd':
        return String(d.getUTCDate()).padStart(2, '0');
      case 'M':
        return MONTHS[d.getUTCMonth()];
      case 'Y':
        return String(d.getUTCFullYear());
      case 'H':
        return String(d.getUTCHours()).padStart(2, '0');
      case 'i':
        return String(d.getUTCMinutes()).padStart(2, '0');
      case 's':
        return String(d.getUTCSeconds()).padStart(2, '0');
      case 'D':
        return DAYS[d.getUTCDay()];
      default:
        return c;
    }
  });
}

/** A day ("2026-12-17") in a pattern. */
export function fmtDay(day: string, pattern: string): string {
  return fmt(Date.parse(day + 'T00:00:00Z'), pattern, 0);
}

/** "3 min ago", "2 h ago", "4 Dec 2026". */
export function ago(ms: number, offset: number): string {
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  if (s < 7 * 86400) return Math.floor(s / 86400) + ' d ago';
  return fmt(ms, 'j M Y', offset);
}

/** A visit's path as chips; goals (marked "#") stand out. */
export function path(steps: string[]): string {
  return (
    '<div class="path">' +
    steps
      .map((step) => {
        const isGoal = step.startsWith('#');
        return `<span${isGoal ? ' class="goal"' : ''}>${e(isGoal ? step.slice(1) : step)}</span>`;
      })
      .join('<i>→</i>') +
    '</div>'
  );
}

export function outcomeClass(outcome: string): string {
  if (['Contacted', 'Email or social', 'Resume', 'Opened a demo', 'Asked SyncBot', 'Read a case study'].includes(outcome)) return 'good';
  if (outcome === 'Bounced') return 'warn';
  return '';
}

/** A query string from parts, leaving out empty ones. */
export function qs(params: Record<string, string | number | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== '' && v !== null && v !== undefined) p.set(k, String(v));
  return p.toString();
}
