/**
 * POST /api/message: the contact form. Form encoded or JSON:
 * profile_id, name, email, subject, message (and "website", a field people
 * never see: a form that fills it is a bot, and is thanked without being stored).
 *
 * The message is stored and answered at once; the Discord notification goes
 * out after the answer (ctx.waitUntil), and never fails the message.
 */

import type { Env } from './env';
import { num, offsetMinutes } from './env';
import { notify } from './discord';
import { clientIp, geoOf, json, originAllowed, readText } from './lib/http';
import { clip, countryName, dayOf } from './lib/util';

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

export async function handleMessage(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (request.method !== 'POST') return json({ success: false, message: 'Error: Method not allowed. Use POST only.' }, 405);
  if (!originAllowed(request, env)) return json({ success: false, message: 'Not from this site.' }, 403);

  const text = await readText(request, 64_000);
  if (text === null) return json({ success: false, message: 'The message is too long.' }, 413);
  let input: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') input = parsed;
  } catch {
    input = Object.fromEntries(new URLSearchParams(text));
  }
  const field = (name: string) => (typeof input[name] === 'string' ? (input[name] as string).trim() : '');
  const name = clip(field('name'), 255);
  const email = clip(field('email'), 255);
  const subject = clip(field('subject'), 255);
  const message = clip(field('message'), 10_000);

  if (!name || !email || !subject || !message) return json({ success: false, message: 'Name, email, subject, message is mandatory.' }, 400);
  if (!EMAIL.test(email)) return json({ success: false, message: 'Invalid email address' }, 400);

  const now = Date.now();
  if (field('website')) {
    // The hidden field was filled in: a bot. It is told all went well.
    return json({ success: true, message: 'Success: add', data: { id: 0, name, email, subject } });
  }

  const ip = clientIp(request, env);
  const recent = await env.A1.prepare('SELECT COUNT(*) AS n FROM messages WHERE created >= ? AND ip = ?').bind(now - 3_600_000, ip).first<{ n: number }>();
  if ((recent?.n ?? 0) >= num(env.MESSAGES_PER_IP_HOUR, 5)) {
    return json({ success: false, message: 'Too many messages from your network in the last hour. Please try again later, or email directly.' }, 429);
  }

  const geo = geoOf(request);
  const country = geo.co ? countryName(geo.co) : '';
  const city = geo.ci ?? '';
  const agent = clip(request.headers.get('User-Agent') ?? '', 300);
  const fp = typeof input.vid === 'string' ? clip(input.vid, 64) : '';
  const day = dayOf(now, offsetMinutes(env));
  // The message goes to the archive (A1), its count to the summaries.
  const inserted = await env.A1.prepare('INSERT INTO messages (name, email, subject, message, created, ip, country, city, agent, fp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(
      name,
      email,
      subject,
      message,
      now,
      ip,
      country,
      city,
      agent,
      fp,
    )
    .first<{ id: number }>();
  const id = inserted?.id ?? 0;
  ctx.waitUntil(
    env.DB.prepare("INSERT INTO stats_daily (metric, day, dim, value) VALUES ('contact', ?, '', 1) ON CONFLICT (metric, day, dim) DO UPDATE SET value = value + 1")
      .bind(day)
      .run()
      .catch((error) => console.error('message: count not added', String(error))),
  );

  ctx.waitUntil(
    notify(env, { id, name, email, subject, message, created: now, country, city }).catch((error) => console.error('message: notification failed', String(error))),
  );
  return json({ success: true, message: 'Success: add', data: { id, name, email, subject } });
}
