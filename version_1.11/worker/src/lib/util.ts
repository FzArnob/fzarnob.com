/** Small helpers shared by every part of the Worker. */

/** Whole characters only, at most $length of them. */
export function clip(text: unknown, length: number): string {
  const s = typeof text === 'string' ? text : text == null ? '' : String(text);
  if (s.length <= length) return s;
  // Don't cut a surrogate pair in half.
  let cut = s.slice(0, length);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

/** Text that is safe inside HTML, attributes included. */
export function e(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** The local day ("2026-12-17") of a unix ms time, at an offset in minutes. */
export function dayOf(ms: number, offsetMin: number): string {
  return new Date(ms + offsetMin * 60_000).toISOString().slice(0, 10);
}

/** The local hour (0-23) of a unix ms time, at an offset in minutes. */
export function hourOf(ms: number, offsetMin: number): number {
  return new Date(ms + offsetMin * 60_000).getUTCHours();
}

/** "2026-12-17" plus n days. */
export function addDays(day: string, n: number): string {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Unix ms of a local day's first moment. */
export function dayStart(day: string, offsetMin: number): number {
  return Date.parse(day + 'T00:00:00Z') - offsetMin * 60_000;
}

/** The UTC month of a unix ms time: "202612". */
export function monthOf(ms: number): string {
  const d = new Date(ms);
  return String(d.getUTCFullYear()) + String(d.getUTCMonth() + 1).padStart(2, '0');
}

export function nextMonth(month: string): string {
  let y = Number(month.slice(0, 4));
  let m = Number(month.slice(4)) + 1;
  if (m > 12) {
    m = 1;
    y++;
  }
  return String(y) + String(m).padStart(2, '0');
}

/**
 * A 53-bit hash of a string (cyrb53): the device id as a number, for distinct
 * counts. The same function is used by the scripts that import history.
 */
export function hash53(text: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** A 32-bit hash as 6 base-36 characters: a compact fingerprint of an event id. */
export function hash32(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36).padStart(7, '0');
}

/** A random id: time, then random characters (like the browser's). */
export function uid(): string {
  const random = new Uint32Array(2);
  crypto.getRandomValues(random);
  return Date.now().toString(36) + (random[0].toString(36) + random[1].toString(36)).slice(0, 8).padEnd(8, '0');
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** gzip, for the raw batches. */
export async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzip(data: ArrayBuffer | Uint8Array | number[]): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : Array.isArray(data) ? new Uint8Array(data) : new Uint8Array(data);
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** Country names from ISO codes ("BD" -> "Bangladesh"); anything else is kept as it is. */
let regionNames: Intl.DisplayNames | null = null;
export function countryName(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return code;
  if (code === 'XX' || code === 'T1') return code === 'T1' ? 'Tor' : 'Unknown';
  try {
    regionNames ??= new Intl.DisplayNames(['en'], { type: 'region' });
    return regionNames.of(code) || code;
  } catch {
    return code;
  }
}
