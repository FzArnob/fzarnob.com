/**
 * Visitor passes. Before SyncBot answers anyone, the page proves it is a real
 * browser (a human check) and says which device it is on. The service
 * answers with a signed pass naming that device, its machine and its network;
 * every /chat request must carry a valid pass, and the daily limit is counted
 * against what the pass names, never against what a request body claims.
 *
 * So a script cannot invent a new visitor for each question: every new device
 * id costs a human-check solve, and a pass only works from the network it was
 * issued on. A check token is single-use (a replay is refused).
 *
 * Pass format: base64url(JSON payload) "." base64url(HMAC-SHA256(payload)).
 */

import type { Env } from './env';

export interface Pass {
  /** Device fingerprint: hardware and browser traits, hashed on the page. */
  d: string;
  /** Machine fingerprint: hardware traits only, the same in every browser. */
  m: string;
  /** The browser's own stored random id, when it has one. */
  b?: string;
  /** The network the pass was issued to. */
  n: string;
  /** Expiry, ms since epoch. */
  e: number;
}

/** How long one pass lasts. A fresh one costs the visitor nothing they see. */
export const PASS_TTL_MS = 6 * 60 * 60 * 1000;

const FINGERPRINT = /^[a-f0-9]{64}$/;
const BROWSER_ID = /^[A-Za-z0-9_-]{8,64}$/;
const encoder = new TextEncoder();

/** The network a request comes from: the IPv4 address, or the IPv6 /64 one household or phone gets whole. */
/** The visitor's IP: from IP_HEADER when the deployment sets one, else the usual proxy headers. */
export function ipOf(request: Request, env: Env): string {
  const set = env.IP_HEADER ? request.headers.get(env.IP_HEADER) : null;
  return (set || request.headers.get('X-Real-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0] || 'unknown').trim();
}

export function networkOf(request: Request, env: Env): string {
  const ip = ipOf(request, env);
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.slice(0, 4).map((group) => group.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

function base64url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(text: string): Uint8Array {
  const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  return Uint8Array.from(plain, (char) => char.charCodeAt(0));
}

let cachedKey: { secret: string; key: CryptoKey } | null = null;

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (cachedKey?.secret === secret) return cachedKey.key;
  // The ledger keeps the secret as plain base64.
  const raw = Uint8Array.from(atob(secret), (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  cachedKey = { secret, key };
  return key;
}

export async function signPass(secret: string, pass: Pass): Promise<string> {
  const body = base64url(encoder.encode(JSON.stringify(pass)));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(body));
  return `${body}.${base64url(new Uint8Array(signature))}`;
}

/** The pass a request carries, if its signature holds, it has not expired, and it is used from its own network. */
export async function readPass(secret: string, request: Request, env: Env): Promise<Pass | null> {
  const header = request.headers.get('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined || token.length > 1024) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromBase64url(signature), encoder.encode(body));
    if (!ok) return null;
    const pass = JSON.parse(new TextDecoder().decode(fromBase64url(body))) as Pass;
    if (typeof pass.e !== 'number' || pass.e < Date.now()) return null;
    if (pass.n !== networkOf(request, env)) return null;
    return pass;
  } catch {
    return null;
  }
}

/** The identities one pass stands for. The person's share is counted across all of them. */
export function identities(pass: Pass): { person: string[]; network: string } {
  return {
    person: [`dev:${pass.d}`, `mac:${pass.m}@${pass.n}`, ...(pass.b ? [`id:${pass.b}`] : [])],
    network: `net:${pass.n}`,
  };
}

export interface PassRequest {
  check: string;
  device: string;
  machine: string;
  browser?: string;
}

export function parsePassRequest(raw: unknown): PassRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const { check, device, machine, browser } = raw as Record<string, unknown>;
  if (typeof check !== 'string' || check.length > 4096) return null;
  if (typeof device !== 'string' || !FINGERPRINT.test(device)) return null;
  if (typeof machine !== 'string' || !FINGERPRINT.test(machine)) return null;
  return {
    check,
    device,
    machine,
    browser: typeof browser === 'string' && BROWSER_ID.test(browser) ? browser : undefined,
  };
}

/**
 * Asks the human check whether its token is genuine, unused, and was made
 * on one of the site's own pages. Without HUMAN_CHECK_SECRET the check is off
 * (local development); /health reports that, so it is never off unnoticed.
 */
export async function humanCheckPassed(env: Env, token: string, request: Request): Promise<boolean> {
  if (!env.HUMAN_CHECK_SECRET) return true;
  if (!token) return false;
  const form = new FormData();
  form.append('secret', env.HUMAN_CHECK_SECRET);
  form.append('response', token);
  form.append('remoteip', ipOf(request, env));
  try {
    if (!env.HUMAN_CHECK_VERIFY_URL) return false;
    const response = await fetch(env.HUMAN_CHECK_VERIFY_URL, { method: 'POST', body: form });
    const result = (await response.json()) as {
      success?: boolean;
      hostname?: string;
      action?: string;
      metadata?: { result_with_testing_key?: boolean };
    };
    if (!result.success) return false;
    // The check's test keys report a placeholder hostname and no action.
    if (result.metadata?.result_with_testing_key) return true;
    const hosts = env.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim().replace(/^https?:\/\//, '').replace(/:\d+$/, ''));
    return result.action === 'syncbot' && !!result.hostname && hosts.includes(result.hostname);
  } catch {
    return false;
  }
}
