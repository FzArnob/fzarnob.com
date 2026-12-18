import { createContext, useContext } from 'react';
import { configureApi } from '../../lib/api';
import type { GamingData } from '../../types/gaming';
import type { Portfolio, Project } from './types';

/**
 * A content file: as last saved in the admin (/data/..., answered by the Worker,
 * kept five minutes by the browser), or, if that answer fails for any reason (a
 * free-plan limit reached, a slow or broken Worker), the copy built into the site
 * (/data/static/..., a plain static file that is always served).
 */
async function loadData<T>(name: string): Promise<T> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const response = await fetch(`/data/${name}`, { signal: controller.signal });
    clearTimeout(timer);
    if (response.ok) return (await response.json()) as T;
  } catch {
    /* fall back below */
  }
  const response = await fetch(`/data/static/${name}`);
  if (!response.ok) throw new Error(`Failed to load ${name} (${response.status})`);
  return (await response.json()) as T;
}

export async function loadPortfolio(): Promise<Portfolio> {
  const data = await loadData<Portfolio>('portfolio.json');
  configureApi({ profileId: data.site.profile_id, baseUrl: data.site.base_url });
  return data;
}

export async function loadGamingVideos(): Promise<GamingData> {
  return loadData<GamingData>('gaming_videos.json');
}

export const PortfolioContext = createContext<Portfolio | null>(null);

export function usePortfolio(): Portfolio {
  const data = useContext(PortfolioContext);
  if (!data) throw new Error('usePortfolio must be used inside <PortfolioContext.Provider>');
  return data;
}

/** Projects of a group, in their set order. */
export function projectsIn(data: Portfolio, group: Project['group']): Project[] {
  return data.projects
    .filter((project) => project.group === group)
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
}

export function featured(data: Portfolio): Project[] {
  return data.projects.filter((project) => project.featured).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
}
