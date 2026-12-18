/**
 * Unique counts that add up across days: a set of 32-bit visitor hashes while
 * small (exact), a HyperLogLog sketch (4,096 registers, about 1.6% error) once
 * it passes MAX_SPARSE. Two sketches merge into the sketch of both, so a
 * period's unique visitors come from its days' (or months') rows without
 * keeping a row per visitor per day.
 *
 * Stored as a BLOB: byte 0 is the kind (0 sparse, 1 dense), then
 *   sparse: the hashes, 4 bytes each, big-endian, sorted;
 *   dense:  4,096 one-byte registers.
 */

const P = 12;
const M = 1 << P;
const MAX_SPARSE = 400;
const ALPHA = 0.7213 / (1 + 1.079 / M);

export interface Sk {
  sparse: Set<number> | null;
  dense: Uint8Array | null;
}

export function empty(): Sk {
  return { sparse: new Set(), dense: null };
}

function bytesOf(blob: unknown): Uint8Array | null {
  if (!blob) return null;
  if (blob instanceof Uint8Array) return blob;
  if (blob instanceof ArrayBuffer) return new Uint8Array(blob);
  if (Array.isArray(blob)) return new Uint8Array(blob);
  return null;
}

export function read(blob: unknown): Sk {
  const b = bytesOf(blob);
  if (!b || b.length < 1) return empty();
  if (b[0] === 1 && b.length === M + 1) return { sparse: null, dense: b.slice(1) };
  const set = new Set<number>();
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 1; i + 4 <= b.length; i += 4) set.add(view.getUint32(i));
  return { sparse: set, dense: null };
}

export function write(sk: Sk): Uint8Array {
  if (sk.dense) {
    const out = new Uint8Array(M + 1);
    out[0] = 1;
    out.set(sk.dense, 1);
    return out;
  }
  const list = [...sk.sparse!].sort((a, b) => a - b);
  const out = new Uint8Array(1 + 4 * list.length);
  const view = new DataView(out.buffer);
  list.forEach((h, i) => view.setUint32(1 + 4 * i, h));
  return out;
}

function register(dense: Uint8Array, h: number): void {
  const idx = h >>> (32 - P);
  const w = (h << P) >>> 0;
  const rank = w === 0 ? 32 - P + 1 : Math.clz32(w) + 1;
  if (rank > dense[idx]) dense[idx] = rank;
}

function densify(sk: Sk): void {
  if (sk.dense) return;
  const dense = new Uint8Array(M);
  for (const h of sk.sparse!) register(dense, h);
  sk.dense = dense;
  sk.sparse = null;
}

/** Adds one visitor (a 32-bit hash). */
export function add(sk: Sk, h: number): void {
  h >>>= 0;
  if (sk.dense) return register(sk.dense, h);
  sk.sparse!.add(h);
  if (sk.sparse!.size > MAX_SPARSE) densify(sk);
}

/** Adds every visitor of $other to $into. */
export function merge(into: Sk, other: Sk): void {
  if (other.sparse) {
    for (const h of other.sparse) add(into, h);
    return;
  }
  densify(into);
  const a = into.dense!;
  const b = other.dense!;
  for (let i = 0; i < M; i++) if (b[i] > a[i]) a[i] = b[i];
}

export function count(sk: Sk): number {
  if (sk.sparse) return sk.sparse.size;
  const d = sk.dense!;
  let sum = 0;
  let zeros = 0;
  for (let i = 0; i < M; i++) {
    sum += 2 ** -d[i];
    if (d[i] === 0) zeros++;
  }
  let estimate = (ALPHA * M * M) / sum;
  if (estimate <= 2.5 * M && zeros > 0) estimate = M * Math.log(M / zeros);
  return Math.round(estimate);
}

/** A visitor's 32-bit hash, from the 53-bit one the summaries keep. */
export function visitorHash(vkey: number): number {
  return (vkey % 4294967296) >>> 0;
}

/** As stored (TEXT, base64): the database takes it inside a JSON parameter as it is. */
export function toText(sk: Sk): string {
  const bytes = write(sk);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromText(text: unknown): Sk {
  if (typeof text !== 'string' || text === '') return empty();
  try {
    const s = atob(text);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return read(bytes);
  } catch {
    return empty();
  }
}
