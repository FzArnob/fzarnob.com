/**
 * fzarnob.com 1.11: the site, its API and its admin in one Worker.
 *
 * Static files (the React app, images, the resume) are served by the host
 * without running this code. Only the paths in deploy.jsonc's
 * "run_worker_first" reach it:
 *
 *   POST /api/collect              tracking batches        (src/collect.ts)
 *   POST /api/message              the contact form        (src/message.ts)
 *   GET  /data/portfolio.json      content, as last saved  (src/content.ts)
 *   GET  /data/gaming_videos.json
 *   GET  /api/gaming/refresh?token=  the YouTube refresh, for an outside scheduler (UPDATE_TOKEN)
 *   /admin/                        the admin               (src/admin)
 *   /backend/api/*.php             1.10's addresses for the same endpoints
 *
 * The minute job (cron) summarises new batches and does the housekeeping (src/jobs.ts).
 */

import type { Env } from './env';
import { handleAdmin } from './admin';
import { handleCollect } from './collect';
import { FILES, serveContent } from './content';
import { refreshGaming } from './gaming';
import { scheduled } from './jobs';
import { json } from './lib/http';
import { handleMessage } from './message';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    try {
      if (path === '/api/collect' || path === '/backend/api/collect.php') return await handleCollect(request, env);
      if (path === '/api/message' || path === '/backend/api/send-direct-message.php') return await handleMessage(request, env, ctx);
      if (FILES[path]) return await serveContent(request, env, ctx, FILES[path]);
      if (path === '/admin' || path.startsWith('/admin/')) return await handleAdmin(request, env, ctx);
      if (path === '/api/gaming/refresh' || path === '/backend/api/update-gaming-videos.php') return await gamingRefresh(request, env);
      if (path === '/api/health') return json({ ok: true, at: new Date().toISOString() });
      if (path.startsWith('/api/') || path.startsWith('/backend/')) return json({ success: false, message: 'Not found.' }, 404);
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error('fetch failed', path, String(error instanceof Error ? error.stack : error));
      return json({ success: false, message: 'Something went wrong on the server.' }, 500);
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      scheduled(env, controller.scheduledTime).catch((error) => {
        console.error('scheduled job failed', String(error instanceof Error ? error.stack : error));
      }),
    );
  },
} satisfies ExportedHandler<Env>;

/** 1.10's update-gaming-videos.php: GET or POST with ?token= or X-Update-Token when UPDATE_TOKEN is set. */
async function gamingRefresh(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') return json({ success: false, message: 'Error: Method not allowed. Use GET or POST.' }, 405);
  if (!env.UPDATE_TOKEN) return json({ success: false, message: 'The refresh runs by itself every day; set UPDATE_TOKEN to call it from outside.' }, 403);
  const url = new URL(request.url);
  const given = url.searchParams.get('token') ?? request.headers.get('X-Update-Token') ?? '';
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(env.UPDATE_TOKEN);
  if (a.length !== b.length || !crypto.subtle.timingSafeEqual(a, b)) return json({ success: false, message: 'Error: Invalid update token.' }, 403);
  const result = await refreshGaming(env, url.origin);
  return json(result, result.success ? 200 : 500);
}
