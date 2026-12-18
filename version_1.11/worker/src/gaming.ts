/**
 * data/gaming_videos.json from the YouTube Data API, once a day (and from the
 * admin's button). The shape is 1.10's (backend/models/GamingModel.php). Every
 * refresh reads the whole channel, so view and like counts stay current;
 * "fields" keeps YouTube's answers small. About 2 + 2 per 50 videos API units.
 */

import type { Env } from './env';
import { readContentRow, writeContent } from './content';
import { sha256Hex } from './lib/util';
import { publishContent } from './publish';

const PER_PAGE = 50;
const API = 'https://www.googleapis.com/youtube/v3';

interface Video {
  video_title: string;
  video_thumbnail: string;
  video_publishTime: string;
  video_url: string;
  video_view_count: number;
  video_like_count: number;
  video_type: 'short' | 'stream' | 'video';
}

async function call(env: Env, path: string, params: Record<string, string>): Promise<Record<string, any>> {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('key', env.YOUTUBE_API_KEY!);
  const response = await fetch(url.toString(), { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`YouTube answered ${response.status} for ${path}`);
  return response.json();
}

function seconds(duration: string): number {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(duration) ?? [];
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

function kind(durationSeconds: number, title: string): Video['video_type'] {
  if (durationSeconds <= 60) return 'short';
  return /live|stream|streaming|livestream/i.test(title) ? 'stream' : 'video';
}

/**
 * The site reads /data/gaming_videos.json as a static file: a refresh publishes
 * it (a commit; the build service deploys it, src/publish.ts) when a video was added
 * or removed, when the last publish is a week old (view counts), or when $force
 * (the admin's button). Returns what happened, or null when nothing was due.
 */
async function publishGaming(env: Env, data: { pages: { videos: { video_url: string }[] }[] }, force: boolean): Promise<string | null> {
  const ids = data.pages.flatMap((p) => p.videos.map((v) => v.video_url)).join('\n');
  const key = (await sha256Hex(ids)).slice(0, 20);
  const last = await readContentRow(env, 'published_gaming');
  let prev: { key?: string; at?: number } = {};
  try {
    prev = last ? JSON.parse(last.json) : {};
  } catch {
    prev = {};
  }
  const due = force || prev.key !== key || Date.now() - (prev.at ?? 0) > 7 * 86_400_000;
  if (!due) return null;
  const why = prev.key !== key ? 'videos added or removed' : force ? 'refreshed in the admin' : 'weekly view counts';
  const result = await publishContent(env, JSON.stringify(data, null, 2) + '\n', `Gaming videos updated (${why})`, 'gaming_videos.json');
  if (result.ok) await writeContent(env, 'published_gaming', JSON.stringify({ key, at: Date.now(), detail: result.detail }), false);
  return (result.ok ? 'published, ' : 'not published: ') + result.detail;
}

export async function refreshGaming(
  env: Env,
  cacheBase?: string,
  force = false,
): Promise<{ success: boolean; message: string; total_videos?: number; total_pages?: number; published?: string | null }> {
  if (!env.YOUTUBE_API_KEY) return { success: false, message: 'No YouTube API key: set the secret YOUTUBE_API_KEY.' };
  try {
    const handle = env.YOUTUBE_CHANNEL_HANDLE;
    const channel = (await call(env, '/channels', { part: 'snippet,contentDetails', forHandle: handle, fields: 'items(id,snippet/title,contentDetails/relatedPlaylists/uploads)' })).items?.[0];
    if (!channel) throw new Error('Channel not found');
    const uploads = channel.contentDetails.relatedPlaylists.uploads as string;
    const pages: { prevPageToken: string | null; pageToken: string | null; nextPageToken: string | null; videos: Video[] }[] = [];
    let pageToken: string | null = null;
    do {
      const params: Record<string, string> = { part: 'snippet', playlistId: uploads, maxResults: String(PER_PAGE), fields: 'items/snippet/resourceId/videoId,nextPageToken,prevPageToken' };
      if (pageToken) params.pageToken = pageToken;
      const list = await call(env, '/playlistItems', params);
      const ids: string[] = (list.items ?? []).map((item: any) => item.snippet.resourceId.videoId);
      if (!ids.length) break;
      const details = await call(env, '/videos', {
        part: 'snippet,statistics,contentDetails',
        id: ids.join(','),
        fields: 'items(id,snippet(title,publishedAt,thumbnails/high/url,thumbnails/default/url),statistics(viewCount,likeCount),contentDetails/duration)',
      });
      const videos: Video[] = (details.items ?? []).map((v: any) => ({
        video_title: v.snippet.title,
        video_thumbnail: v.snippet.thumbnails?.high?.url ?? v.snippet.thumbnails?.default?.url ?? '',
        video_publishTime: v.snippet.publishedAt,
        video_url: 'https://www.youtube.com/watch?v=' + v.id,
        video_view_count: Number(v.statistics?.viewCount ?? 0),
        video_like_count: Number(v.statistics?.likeCount ?? 0),
        video_type: kind(seconds(v.contentDetails?.duration ?? ''), v.snippet.title ?? ''),
      }));
      pages.push({ prevPageToken: list.prevPageToken ?? null, pageToken, nextPageToken: list.nextPageToken ?? null, videos });
      pageToken = list.nextPageToken ?? null;
    } while (pageToken && pages.length < 40);

    const total = pages.reduce((n, p) => n + p.videos.length, 0);
    if (!total) throw new Error('YouTube listed no videos; the saved list is kept.');
    const data = {
      channel_name: channel.snippet.title,
      channel_id: channel.id,
      channel_handle: handle,
      total_videos: total,
      total_video_pages: pages.length,
      max_videos_per_page: PER_PAGE,
      last_page_total_videos: pages[pages.length - 1].videos.length,
      pages,
    };
    await writeContent(env, 'gaming_videos', JSON.stringify(data), false, cacheBase);
    const published = await publishGaming(env, data, force);
    return { success: true, message: 'Videos updated successfully', total_videos: total, total_pages: pages.length, published };
  } catch (error) {
    console.error('gaming: refresh failed', String(error));
    return { success: false, message: String(error instanceof Error ? error.message : error) };
  }
}
