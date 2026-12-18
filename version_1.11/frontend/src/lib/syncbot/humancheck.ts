/**
 * The human check, loaded only when SyncBot needs a visitor pass. It runs out
 * of sight; a real person only sees it on the rare occasion it wants a click,
 * and then it appears in a small card above the chat.
 *
 * Its site key, script and the name it registers on window are build settings
 * (VITE_HUMAN_CHECK_SITEKEY, VITE_HUMAN_CHECK_SCRIPT, VITE_HUMAN_CHECK_GLOBAL).
 * The site key is public. Without it no token is made, and SyncBot accepts that
 * only while its own HUMAN_CHECK_SECRET is unset.
 */

interface CheckApi {
  render(
    element: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      appearance?: 'always' | 'execute' | 'interaction-only';
      callback?: (token: string) => void;
      'error-callback'?: (code: string) => void;
      'expired-callback'?: () => void;
      'timeout-callback'?: () => void;
      'before-interactive-callback'?: () => void;
      'after-interactive-callback'?: () => void;
    }
  ): string;
  remove(id: string): void;
}

const env = (name: string) => ((import.meta.env[name] as string | undefined) ?? '').trim();
const SITE_KEY = env('VITE_HUMAN_CHECK_SITEKEY');
const SCRIPT = env('VITE_HUMAN_CHECK_SCRIPT');
const GLOBAL = env('VITE_HUMAN_CHECK_GLOBAL');

const api = (): CheckApi | undefined => (window as unknown as Record<string, CheckApi | undefined>)[GLOBAL];

let loading: Promise<CheckApi> | null = null;

function load(): Promise<CheckApi> {
  loading ??= new Promise<CheckApi>((resolve, reject) => {
    const ready = api();
    if (ready) return resolve(ready);
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => {
      const started = api();
      if (started) resolve(started);
      else reject(new Error('the browser check did not start'));
    };
    script.onerror = () => {
      loading = null;
      reject(new Error('the browser check could not load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export const humanCheckConfigured = () => !!SITE_KEY && !!SCRIPT && !!GLOBAL;

/** A fresh single-use check token, or '' when the site has no check set up. */
export async function humanCheckToken(timeoutMs = 60_000): Promise<string> {
  if (!humanCheckConfigured()) return '';
  const check = await load();
  const host = document.createElement('div');
  host.className = 'check-host';
  document.body.appendChild(host);

  return new Promise<string>((resolve, reject) => {
    let id = '';
    const finish = (fn: () => void) => {
      window.clearTimeout(timer);
      try {
        if (id) check.remove(id);
      } catch {
        /* already gone */
      }
      host.remove();
      fn();
    };
    const timer = window.setTimeout(() => finish(() => reject(new Error('the browser check took too long'))), timeoutMs);
    id = check.render(host, {
      sitekey: SITE_KEY,
      action: 'syncbot',
      appearance: 'interaction-only',
      callback: (token) => finish(() => resolve(token)),
      'error-callback': (code) => finish(() => reject(new Error(`the browser check failed (${code})`))),
      'expired-callback': () => finish(() => reject(new Error('the browser check expired'))),
      'timeout-callback': () => finish(() => reject(new Error('the browser check timed out'))),
      'before-interactive-callback': () => host.classList.add('is-asking'),
      'after-interactive-callback': () => host.classList.remove('is-asking'),
    });
  });
}
