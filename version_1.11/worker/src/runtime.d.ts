/**
 * The runtime's own types: what this service uses of its database bindings,
 * its request context and the edge's facts about a request. Plain declarations,
 * so the code type-checks with no platform package installed.
 */

interface SqlMeta {
  changes?: number;
  last_row_id?: number;
  size_after?: number;
  rows_read?: number;
  rows_written?: number;
  duration?: number;
  [key: string]: unknown;
}

interface SqlResult<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: SqlMeta;
}

interface SqlStatement {
  bind(...values: unknown[]): SqlStatement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<SqlResult<T>>;
  run<T = Record<string, unknown>>(): Promise<SqlResult<T>>;
}

interface SqlDatabase {
  prepare(query: string): SqlStatement;
  batch<T = Record<string, unknown>>(statements: SqlStatement[]): Promise<SqlResult<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface ScheduledController {
  readonly scheduledTime: number;
  readonly cron: string;
  noRetry(): void;
}

interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

interface ExportedHandler<E = unknown> {
  fetch?(request: Request, env: E, ctx: ExecutionContext): Response | Promise<Response>;
  scheduled?(controller: ScheduledController, env: E, ctx: ExecutionContext): void | Promise<void>;
}

/** Where a request came from, as the edge in front of the service reports it. */
interface RequestGeo {
  country?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  latitude?: string | number;
  longitude?: string | number;
  timezone?: string;
  continent?: string;
  asn?: number;
  asOrganization?: string;
  colo?: string;
  isEUCountry?: string | boolean;
}

interface CacheStorage {
  readonly default: Cache;
}

interface SubtleCrypto {
  timingSafeEqual(a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView): boolean;
}
