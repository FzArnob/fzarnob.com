/**
 * What the site learns about itself, besides what visitors do (track.ts):
 *   - speed: Core Web Vitals of the page load (TTFB, FCP, LCP, CLS, INP), once,
 *     when the page is first hidden or left (PERFORMANCE / MEASURE);
 *   - script errors visitors hit, at most five per page load (ERROR / ERROR);
 *   - links followed to other sites (OUTBOUND / CLICK).
 * No library: the browser's own PerformanceObserver. Browsers without a
 * measure simply leave it out.
 */

import { track } from './track';

let started = false;

export function startTelemetry(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  vitals();
  errors();
  outbound();
}

function observe(type: string, callback: (entries: PerformanceEntry[]) => void, extra: Record<string, unknown> = {}): void {
  try {
    const observer = new PerformanceObserver((list) => callback(list.getEntries()));
    observer.observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
  } catch {
    /* not supported here */
  }
}

function vitals(): void {
  const values: Record<string, number> = {};
  const nav = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (nav && nav.responseStart > 0) values.ttfb = Math.round(nav.responseStart);

  observe('paint', (entries) => {
    for (const entry of entries) if (entry.name === 'first-contentful-paint') values.fcp = Math.round(entry.startTime);
  });
  observe('largest-contentful-paint', (entries) => {
    const last = entries[entries.length - 1];
    if (last) values.lcp = Math.round(last.startTime);
  });

  // Layout shifts in session windows (1 s apart, 5 s at most): the worst window counts.
  let windowValue = 0;
  let windowStart = 0;
  let windowLast = 0;
  observe('layout-shift', (entries) => {
    for (const entry of entries as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
      if (entry.hadRecentInput) continue;
      if (windowValue && entry.startTime - windowLast < 1000 && entry.startTime - windowStart < 5000) {
        windowValue += entry.value;
      } else {
        windowValue = entry.value;
        windowStart = entry.startTime;
      }
      windowLast = entry.startTime;
      values.cls = Math.max(values.cls ?? 0, Math.round(windowValue * 1000) / 1000);
    }
  });

  // Interactions: the slowest one, from input to the next paint.
  observe(
    'event',
    (entries) => {
      for (const entry of entries as (PerformanceEntry & { interactionId?: number; duration: number })[]) {
        if (!entry.interactionId) continue;
        values.inp = Math.max(values.inp ?? 0, Math.round(entry.duration));
      }
    },
    { durationThreshold: 40 },
  );

  let sent = false;
  const report = () => {
    if (sent || !Object.keys(values).length) return;
    sent = true;
    track('PERFORMANCE', 'MEASURE', location.pathname || '/', { data: { ...values } });
  };
  // On document: runs before the collector's own listener on window sends the queue.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') report();
  });
  window.addEventListener('pagehide', report);
}

function errors(): void {
  const seen = new Set<string>();
  const note = (message: string) => {
    const text = message.replace(/\s+/g, ' ').trim().slice(0, 150);
    if (!text || seen.has(text) || seen.size >= 5) return;
    seen.add(text);
    track('ERROR', 'ERROR', text);
  };
  window.addEventListener('error', (event) => {
    // Resources that failed to load (an image, a script) carry no message.
    if (event.message) note(event.message + (event.filename ? ` (${event.filename.split('/').pop()}:${event.lineno})` : ''));
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    note('Unhandled: ' + (reason instanceof Error ? reason.message : String(reason)));
  });
}

function outbound(): void {
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target as Element | null;
      const link = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link) return;
      let url: URL;
      try {
        url = new URL(link.href, location.href);
      } catch {
        return;
      }
      if (!/^https?:$/.test(url.protocol) || url.host === location.host) return;
      track('OUTBOUND', 'CLICK', (url.host + url.pathname).replace(/\/$/, '').slice(0, 250));
    },
    { capture: true, passive: true },
  );
}
