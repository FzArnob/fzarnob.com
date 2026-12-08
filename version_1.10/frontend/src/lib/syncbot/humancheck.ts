/**
 * a human check, loaded only when SyncBot needs a visitor pass. It runs
 * out of sight; a real person only sees it on the rare occasion the host
 * wants a click, and then it appears in a small card above the chat.
 *
 * VITE_HUMAN_CHECK_SITEKEY is public. Without it no token is made, and the
 * Worker accepts that only while its own HUMAN_CHECK_SECRET is unset.
 */

interface Human checkApi {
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

declare global {
  interface Window {
    humancheck?: Human checkApi;
  }
}

const SITE_KEY = ((import.meta.env.VITE_HUMAN_CHECK_SITEKEY as string | undefined) ?? '').trim();
const SCRIPT = 'https://host.example.com/humancheck/v0/api.js?render=explicit';

let loading: Promise<Human checkApi> | null = null;

function load(): Promise<Human checkApi> {
  loading ??= new Promise<Human checkApi>((resolve, reject) => {
    if (window.humancheck) return resolve(window.humancheck);
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => (window.humancheck ? resolve(window.humancheck) : reject(new Error('Human check did not start')));
    script.onerror = () => {
      loading = null;
      reject(new Error('Human check could not load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export const humancheckConfigured = () => !!SITE_KEY;

/** A fresh single-use Human check token, or '' when the site has no key. */
export async function humancheckToken(timeoutMs = 60_000): Promise<string> {
  if (!SITE_KEY) return '';
  const api = await load();
  const host = document.createElement('div');
  host.className = 'humancheck-host';
  document.body.appendChild(host);

  return new Promise<string>((resolve, reject) => {
    let id = '';
    const finish = (fn: () => void) => {
      window.clearTimeout(timer);
      try {
        if (id) api.remove(id);
      } catch {
        /* already gone */
      }
      host.remove();
      fn();
    };
    const timer = window.setTimeout(() => finish(() => reject(new Error('the browser check took too long'))), timeoutMs);
    id = api.render(host, {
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
