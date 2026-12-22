/** Bindings, settings (the deploy config's "vars") and secrets. */
export interface Env {
  ASSETS: Fetcher;
  /** Summaries only: per-day counts, unique-visitor counters, the visitor list, the job's state. */
  DB: SqlDatabase;
  /**
   * The archive: nine databases (the free plan's other nine). A1 is home to
   * contact messages, site content and SyncBot conversations; every archive
   * takes raw batches and visit records, a month at a time, in turn as they fill.
   */
  A1: SqlDatabase;
  A2?: SqlDatabase;
  A3?: SqlDatabase;
  A4?: SqlDatabase;
  A5?: SqlDatabase;
  A6?: SqlDatabase;
  A7?: SqlDatabase;
  A8?: SqlDatabase;
  A9?: SqlDatabase;

  PROFILE_ID: string;
  ANALYTICS_UTC_OFFSET: string;
  SITE_ORIGINS: string;
  ROLLUP_EVERY_MINUTES: string;
  ROLLUP_LAG_MINUTES: string;
  ROLLUP_DAILY_WRITES: string;
  VISIT_TIMEOUT_MINUTES: string;
  ARCHIVE_DB_MB: string;
  /** The request header that carries the visitor's IP, when a proxy sets one. */
  IP_HEADER?: string;
  NOTIFY_PER_HOUR: string;
  MESSAGES_PER_IP_HOUR: string;
  YOUTUBE_CHANNEL_HANDLE: string;
  /** Where a content save is published (src/publish.ts): "owner/repo", branch, file path */
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  GITHUB_CONTENT_PATH?: string;
  /** Where uploaded pictures go in the repository (default: frontend/public/media of the content's version). */
  GITHUB_MEDIA_PATH?: string;
  /** The GitHub API's address: only to point publishing at a stand-in while testing. */
  GITHUB_API?: string;

  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  DISCORD_WEBHOOK_URL?: string;
  YOUTUBE_API_KEY?: string;
  UPDATE_TOKEN?: string;
  GITHUB_TOKEN?: string;
}

/** A number setting, with a fallback when it is missing or not a number. */
export function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
}

/** The analytics offset from UTC, in minutes: "+06:00" -> 360. */
export function offsetMinutes(env: Env): number {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(env.ANALYTICS_UTC_OFFSET || '');
  if (!m) return 0;
  const minutes = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -minutes : minutes;
}
