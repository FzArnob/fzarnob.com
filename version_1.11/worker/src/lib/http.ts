import type { Env } from '../env';

export function json(payload: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export function html(body: string, status = 200, headers: HeadersInit = {}): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  });
}

export function redirect(location: string, headers: HeadersInit = {}): Response {
  return new Response(null, { status: 303, headers: { Location: location, ...headers } });
}

/** The body as text, or null when it is larger than $max bytes. */
export async function readText(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > max) return null;
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > max) return null;
  return new TextDecoder().decode(buffer);
}

/** The visitor's IP: from IP_HEADER when the deployment sets one, else the usual proxy headers. */
export function clientIp(request: Request, env?: Env): string {
  const set = env?.IP_HEADER ? request.headers.get(env.IP_HEADER) : null;
  return (set || request.headers.get('X-Real-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0] || '0.0.0.0').trim().slice(0, 45);
}

/** Whether a request may come from this Origin: one of the site's pages, or none given. */
export function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  const own = new URL(request.url).origin;
  if (origin === own) return true;
  return env.SITE_ORIGINS.split(',').map((s) => s.trim()).includes(origin);
}

/** What the edge in front of the service knows about where a request came from. */
export interface Geo {
  co?: string; // country code
  ci?: string; // city
  rg?: string; // region
  po?: string; // postal code
  la?: number;
  lo?: number;
  tz?: string;
  cn?: string; // continent
  asn?: number;
  org?: string; // network (ISP)
  colo?: string; // the edge location that took the request
  eu?: boolean;
}

export function geoOf(request: Request): Geo {
  const cf = (request as unknown as { cf?: RequestGeo }).cf;
  if (!cf) return {};
  const geo: Geo = {};
  if (cf.country) geo.co = String(cf.country);
  if (cf.city) geo.ci = String(cf.city);
  if (cf.region) geo.rg = String(cf.region);
  if (cf.postalCode) geo.po = String(cf.postalCode);
  if (cf.latitude) geo.la = Number(cf.latitude);
  if (cf.longitude) geo.lo = Number(cf.longitude);
  if (cf.timezone) geo.tz = String(cf.timezone);
  if (cf.continent) geo.cn = String(cf.continent);
  if (cf.asn) geo.asn = Number(cf.asn);
  if (cf.asOrganization) geo.org = String(cf.asOrganization).slice(0, 120);
  if (cf.colo) geo.colo = String(cf.colo);
  if (cf.isEUCountry) geo.eu = true;
  return geo;
}
