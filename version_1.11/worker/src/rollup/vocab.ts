/**
 * The words of the summaries: page labels, channels, question topics, project
 * slugs, screen classes. Ported from 1.10's admin/lib/Rollup.php; the rows of
 * the older sites (1.06, 1.07) are read with the same rules.
 */

import type { Env } from '../env';
import { clip } from '../lib/util';
import { loadContent, readContentRow, writeContent } from '../content';

export interface Vocab {
  /** slug => project name */
  names: Record<string, string>;
  /** site.base_url from portfolio.json */
  base: string;
}

let cached: { at: number; vocab: Vocab } | null = null;

/** From portfolio.json: project names and the site's address. */
export function vocabFrom(portfolio: unknown): Vocab {
  const p = (portfolio ?? {}) as { projects?: { slug?: string; name?: string }[]; site?: { base_url?: string } };
  const names: Record<string, string> = {};
  for (const project of p.projects ?? []) {
    if (project && typeof project.slug === 'string' && project.slug) names[project.slug] = String(project.name ?? project.slug);
  }
  return { names, base: typeof p.site?.base_url === 'string' ? p.site.base_url : '' };
}

/** The vocabulary, kept for a minute in this isolate, stored small in the database (content "vocab"). */
export async function getVocab(env: Env): Promise<Vocab> {
  if (cached && Date.now() - cached.at < 60_000) return cached.vocab;
  let vocab: Vocab | null = null;
  const row = await readContentRow(env, 'vocab');
  if (row) {
    try {
      vocab = JSON.parse(row.json) as Vocab;
    } catch {
      vocab = null;
    }
  }
  if (!vocab) {
    vocab = vocabFrom(JSON.parse(await loadContent(env, 'portfolio')));
    await writeContent(env, 'vocab', JSON.stringify(vocab), false);
  }
  cached = { at: Date.now(), vocab };
  return vocab;
}

export function forgetVocab(): void {
  cached = null;
}

const PAGE_LABELS: Record<string, string> = {
  HOME: 'Home',
  WORK: 'Work',
  WORKS: 'Work',
  CASE_STUDY: 'Case study',
  WORK_DETAILS: 'Case study',
  ABOUT: 'About',
  HOBBIES: 'Hobbies',
  GALLERY: 'Gallery',
  GAMING: 'Gaming',
  SYNCBOT: 'SyncBot',
  NOT_FOUND: 'Not found',
  EXPERTISE: 'Expertise (old site)',
  FORBIDDEN: 'Forbidden',
  SERVER_ERROR: 'Server error',
};

export function pageLabel(tag: string): string {
  if (PAGE_LABELS[tag]) return PAGE_LABELS[tag];
  const words = tag.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A project name as a lookup key: lower case, any kind of space as one. */
function nameKey(name: string): string {
  return name.replace(/[\s  -​ ]+/gu, ' ').trim().toLowerCase();
}

/** The project a page view, scroll or leave belongs to, or null for any other page. */
export function caseSlug(vocab: Vocab, page: string, action: string, path: string): string | null {
  if (page === 'CASE_STUDY') {
    if (action !== '' && action !== 'VISIT' && /^[a-z0-9-]+$/.test(action)) return action;
    const m = /^\/work\/([a-z0-9-]+)/.exec(path);
    return m ? m[1] : null;
  }
  if (page === 'WORK_DETAILS' && action.startsWith('WORK:')) {
    const name = action.slice(5).replace(/[\s  -​ ]+/gu, ' ').trim();
    const key = nameKey(name);
    for (const [slug, projectName] of Object.entries(vocab.names)) {
      if (nameKey(projectName) === key) return slug;
    }
    // An old title that is now a different name ("Simba(CSA)" is simba-csa): its slug form.
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return vocab.names[slug] ? slug : clip(name, 100);
  }
  return null;
}

/** The site's own addresses, past and present: a referrer from these is a reload or a second tab. */
const OWN = /(^|\.)(localhost|127\.0\.0\.1|fzarnob\.com|farhanzaman\.dev|fz\.is-best\.net|workers\.dev)$/;

/** [channel, referring host] from where a visit came from. */
export function channel(referrer: string, utmSource: string, base: string): [string, string] {
  let host = '';
  if (referrer && referrer !== 'direct' && referrer !== 'N/A') {
    try {
      host = new URL(referrer).hostname.toLowerCase();
    } catch {
      host = '';
    }
    host = host.replace(/^(www|m|l|lm|mobile)\./, '');
  }
  let own = OWN.test(host);
  if (!own && base) {
    try {
      own = host === new URL(base).hostname.replace(/^www\./, '');
    } catch {
      /* no base */
    }
  }
  if (own) host = '';
  if (utmSource.trim() !== '') return ['Campaigns', host];
  if (host === '') return ['Direct', ''];
  if (/(^|\.)(linkedin\.com|lnkd\.in)$/.test(host)) return ['LinkedIn', host];
  if (/(^|\.)github\.(com|io)$/.test(host)) return ['GitHub', host];
  if (/(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yahoo\.[a-z.]+|yandex\.[a-z.]+|baidu\.com|ecosia\.org|search\.brave\.com|startpage\.com|qwant\.com)$/.test(host)) return ['Search', host];
  if (/(^|\.)(chatgpt\.com|chat\.openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com)$/.test(host)) return ['AI assistants', host];
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com|instagram\.com|t\.co|x\.com|twitter\.com|reddit\.com|youtube\.com|youtu\.be|discord\.com|discord\.gg|whatsapp\.com|wa\.me|threads\.net|tiktok\.com|pinterest\.com|medium\.com|dev\.to)$/.test(host)) return ['Other social', host];
  return ['Other sites', host];
}

/** Topic => words; the first topic with a match wins, so the order matters. */
function topicWords(vocab: Vocab): [string, string[]][] {
  const projectWords = [
    ...Object.values(vocab.names).map((n) => n.toLowerCase()),
    ...Object.keys(vocab.names).map((s) => s.replace(/-/g, ' ')),
  ].filter((w) => w.length >= 3);
  return [
    ['Hiring and availability', ['hire', 'hiring', 'available', 'availability', 'open to', 'freelance', 'contract', 'salary', 'rate ', 'relocat', 'remote', 'interview', 'job offer', 'contact', 'reach him', 'email', 'phone', 'work with']],
    ['SyncBot itself', ['syncbot', 'this bot', 'are you', 'who are you', 'your model', 'which model', 'chatbot', 'how do you work']],
    ['Projects', [...projectWords, 'project', 'built', ' build', ' app', 'demo', 'case study', 'portfolio', 'product']],
    ['Skills and stack', ['stack', 'skill', 'tech', 'language', 'framework', 'react', 'php', 'python', 'typescript', 'javascript', 'laravel', 'node', ' ai ', 'llm', 'machine learning', 'database', 'sql', 'cloud', 'aws', 'docker', 'kubernetes', 'backend', 'frontend']],
    ['Career and experience', ['experience', 'career', 'worked', 'company', 'role', 'bjit', 'years', 'education', 'degree', 'university', 'resume', ' cv', 'certif', 'background']],
    ['Personal and hobbies', ['hobby', 'hobbies', 'art', 'gaming', 'game', 'youtube', 'draw', 'paint', 'personal', 'free time', 'where is he', 'where does he live']],
  ];
}

let topicCache: { vocab: Vocab; words: [string, string[]][] } | null = null;

export function topic(vocab: Vocab, question: string): string {
  if (!topicCache || topicCache.vocab !== vocab) topicCache = { vocab, words: topicWords(vocab) };
  const q = ' ' + question.toLowerCase() + ' ';
  for (const [name, words] of topicCache.words) {
    for (const word of words) {
      if (q.includes(word)) return name;
    }
  }
  return 'Something else';
}

export function legacySeconds(action: string): number {
  const m = /(\d+)S$/.exec(action);
  if (m) return Number(m[1]);
  const buckets: Record<string, number> = { '<10s': 5, '10-30s': 20, '30-60s': 45, '1-3m': 120, '3m+': 300 };
  return buckets[action] ?? 0;
}

export function screenClass(resolution: string): string {
  const m = /^(\d+)x\d+$/.exec(resolution);
  if (!m) return 'Unknown';
  const w = Number(m[1]);
  if (w < 768) return 'Phone';
  if (w < 1024) return 'Tablet';
  if (w < 1440) return 'Laptop';
  return 'Wide desktop';
}

/** "1-14": Monday, 14:00, in the visitor's own time (tzo: minutes behind UTC). */
export function heatCell(ms: number, tzo: number): string {
  const local = new Date(ms - tzo * 60_000);
  const weekday = local.getUTCDay() === 0 ? 7 : local.getUTCDay();
  return weekday + '-' + local.getUTCHours();
}

/** Web Vitals, kept per day as histograms: bucket width and the good / poor thresholds. */
export const VITALS: Record<string, { width: number; cap: number; good: number; poor: number; unit: string; label: string }> = {
  lcp: { width: 250, cap: 40, good: 2500, poor: 4000, unit: 'ms', label: 'Largest paint (LCP)' },
  inp: { width: 25, cap: 40, good: 200, poor: 500, unit: 'ms', label: 'Response to input (INP)' },
  cls: { width: 0.01, cap: 50, good: 0.1, poor: 0.25, unit: '', label: 'Layout shift (CLS)' },
  fcp: { width: 100, cap: 60, good: 1800, poor: 3000, unit: 'ms', label: 'First paint (FCP)' },
  ttfb: { width: 100, cap: 40, good: 800, poor: 1800, unit: 'ms', label: 'Server response (TTFB)' },
};

export function vitalBucket(name: string, value: number): string | null {
  const v = VITALS[name];
  if (!v || !Number.isFinite(value) || value < 0) return null;
  return String(Math.min(v.cap, Math.floor(value / v.width + 1e-9))).padStart(2, '0');
}
