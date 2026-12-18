/**
 * The site's API lives on the site's own origin (the 1.11 Worker): /api/collect
 * for tracking and /api/message for the contact form. Same origin, so no CORS
 * and no preflight. In development Vite forwards /api to `deploy-cli dev`
 * (vite.config.ts), so the same paths work there.
 *
 * VITE_API_HOST (development only) still overrides it, to point at another backend.
 */
const ENV_HOST = import.meta.env.DEV ? (import.meta.env.VITE_API_HOST as string | undefined) : undefined;

let apiHost = ENV_HOST ?? '/api';
let profileId = '';

/** Called once, as soon as portfolio.json is loaded and before anything is rendered. */
export function configureApi(site: { profileId: string; baseUrl: string }): void {
  profileId = site.profileId;
  if (!ENV_HOST) apiHost = '/api';
}

export function getApiHost(): string {
  return apiHost;
}

export function getProfileId(): string {
  return profileId;
}

export interface DirectMessagePayload {
  name: string;
  email: string;
  subject: string;
  message: string;
  /** The hidden field: empty for people */
  website?: string;
}

/** Posts the contact form. Rejects with the server's message on failure. */
export async function sendDirectMessage(payload: DirectMessagePayload): Promise<unknown> {
  const body = new URLSearchParams();
  body.append('profile_id', profileId);
  body.append('name', payload.name);
  body.append('email', payload.email);
  body.append('subject', payload.subject);
  body.append('message', payload.message);
  body.append('website', payload.website ?? '');
  body.append('vid', visitorId());

  const response = await fetch(apiHost + '/message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  let result: { message?: string } | null = null;
  try {
    result = await response.json();
  } catch {
    result = null;
  }
  if (!response.ok) throw new Error(result?.message ?? `Request failed (${response.status})`);
  return result;
}

/** A random id kept in this browser, so one visitor counts once. */
export function visitorId(): string {
  try {
    let id = localStorage.getItem('visitor.id');
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem('visitor.id', id);
      localStorage.setItem('visitor.since', String(Date.now()));
    }
    return id;
  } catch {
    return '';
  }
}

/**
 * When this browser's visitor id was made (unix ms): the summaries tell new
 * visitors from returning ones with it, with no lookup of their own. An id made
 * before this was kept says 1: seen before, day unknown.
 */
export function visitorSince(): number {
  try {
    visitorId();
    let since = localStorage.getItem('visitor.since');
    if (!since) {
      since = '1';
      localStorage.setItem('visitor.since', since);
    }
    const n = Number(since);
    return Number.isFinite(n) && n > 0 ? n : 1;
  } catch {
    return 0;
  }
}
