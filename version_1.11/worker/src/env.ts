/** Bindings, settings (deploy.jsonc "vars") and secrets. */
export interface Env {
  ASSETS: Fetcher;
  DB: SqlDatabase;
  RAW: SqlDatabase;

  PROFILE_ID: string;
  ANALYTICS_UTC_OFFSET: string;
  SITE_ORIGINS: string;
  ROLLUP_LAG_MINUTES: string;
  ROLLUP_DAILY_WRITES: string;
  RAW_KEEP_MB: string;
  NOTIFY_PER_HOUR: string;
  MESSAGES_PER_IP_HOUR: string;
  YOUTUBE_CHANNEL_HANDLE: string;

  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  DISCORD_WEBHOOK_URL?: string;
  YOUTUBE_API_KEY?: string;
  UPDATE_TOKEN?: string;
}

/** A number setting, with a fallback when it is missing or not a number. */
export function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** The analytics offset from UTC, in minutes: "+06:00" -> 360. */
export function offsetMinutes(env: Env): number {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(env.ANALYTICS_UTC_OFFSET || '');
  if (!m) return 0;
  const minutes = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -minutes : minutes;
}
