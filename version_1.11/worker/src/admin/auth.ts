/**
 * The admin's one account. The password is the secret ADMIN_PASSWORD; a
 * signed-in browser holds a cookie signed with SESSION_SECRET (HMAC-SHA256),
 * which ends after an hour without use. Every form carries a CSRF token made
 * from the cookie. Five wrong passwords from one network lock it out for five
 * minutes (table login_attempts).
 */

import type { Env } from '../env';

export const COOKIE = 'fz_admin';
const PRE = 'fz_pre';
const IDLE_MS = 3_600_000;
export const MAX_ATTEMPTS = 5;
export const LOCKOUT_MS = 300_000;

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(text: string): string {
  return atob(text.replace(/-/g, '+').replace(/_/g, '/'));
}

async function key(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET ?? ''), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function sign(env: Env, text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', await key(env), enc.encode(text))));
}

function equal(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  return crypto.subtle.timingSafeEqual(x, y);
}

export function cookies(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at).trim()] = decodeURIComponent(part.slice(at + 1).trim());
  }
  return out;
}

export function cookie(request: Request, name: string, value: string, maxAge?: number): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/admin; HttpOnly; SameSite=Strict${secure}${maxAge !== undefined ? '; Max-Age=' + maxAge : ''}`;
}

export function configured(env: Env): boolean {
  return !!env.ADMIN_PASSWORD && !!env.SESSION_SECRET && env.SESSION_SECRET.length >= 16;
}

export interface Session {
  nonce: string;
  csrf: string;
}

/** The signed-in session, or null. */
export async function session(request: Request, env: Env): Promise<Session | null> {
  if (!configured(env)) return null;
  const raw = cookies(request)[COOKIE];
  if (!raw) return null;
  const [body, mac] = raw.split('.');
  if (!body || !mac || !equal(await sign(env, body), mac)) return null;
  try {
    const data = JSON.parse(fromB64url(body)) as { n: string; seen: number };
    if (Date.now() - data.seen > IDLE_MS) return null;
    return { nonce: data.n, csrf: await sign(env, 'csrf:' + data.n) };
  } catch {
    return null;
  }
}

/** A fresh cookie for a session (sliding: every page view moves the idle hour on). */
export async function sessionCookie(request: Request, env: Env, nonce: string): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify({ n: nonce, seen: Date.now() })));
  return cookie(request, COOKIE, body + '.' + (await sign(env, body)));
}

export function logoutCookie(request: Request): string {
  return cookie(request, COOKIE, '', 0);
}

/** The sign-in form's CSRF token: from a random value in its own cookie. */
export async function loginToken(request: Request, env: Env): Promise<{ token: string; setCookie: string | null }> {
  let pre = cookies(request)[PRE];
  let setCookie: string | null = null;
  if (!pre || !/^[a-z0-9]{16,40}$/.test(pre)) {
    pre = crypto.randomUUID().replace(/-/g, '');
    setCookie = cookie(request, PRE, pre, 3600);
  }
  return { token: configured(env) ? await sign(env, 'login:' + pre) : '', setCookie };
}

export async function checkLoginToken(request: Request, env: Env, token: string): Promise<boolean> {
  const pre = cookies(request)[PRE];
  return !!pre && configured(env) && equal(await sign(env, 'login:' + pre), token);
}

export async function checkPassword(env: Env, password: string): Promise<boolean> {
  const a = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(password)));
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(env.ADMIN_PASSWORD ?? '')));
  return crypto.subtle.timingSafeEqual(a, b) && !!env.ADMIN_PASSWORD;
}

export function checkCsrf(s: Session, token: string): boolean {
  return equal(s.csrf, token);
}

export function newNonce(): string {
  return crypto.randomUUID();
}
