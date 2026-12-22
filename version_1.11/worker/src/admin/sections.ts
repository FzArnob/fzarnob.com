/** The content editor's sections and the checks before a save (1.10's admin/lib/helpers.php). */

/** Sections of portfolio.json, in the order the editor lists them, with a one-line purpose. */
export const SECTIONS: Record<string, string> = {
  person: 'Name, location, photo, resume and links',
  positioning: 'Headline, roles, intro, thesis, About, principles, availability',
  numbers: 'The proof strip under the thesis',
  projects:
    'Every project: what it is, how it is built, the engineering problems it solved, results, links and pictures. The first screenshot leads its page; Featured ones show on Home',
  career: 'Roles, from newest',
  approach: 'How I work: six steps',
  focus: 'What I do: three panels (title and one line each)',
  build_layers: 'Build layers: not on the site, SyncBot only',
  loop: 'How a living tool works',
  work_agents: 'Agent names on the threads behind Selected work',
  education: 'Schools and degrees',
  research: 'Research and thesis',
  certifications: 'Certificates',
  problem_solving: 'Competitive programming profiles',
  activities: 'Along the way',
  toolbox: 'Tools, with the year you started',
  art: 'The gallery',
  gaming: 'Gaming channel',
  ideas: 'Product ideas (hidden while empty)',
  testimonials:
    'LinkedIn recommendations, newest first. Home shows up to 8 marked to show (featured), above the experience, and links to the rest on LinkedIn',
  contact: 'Contact section',
  syncbot:
    'SyncBot: suggested questions; idle_gap_seconds (pause between its little animations on the corner button) and chat_idle_gap_seconds (the same at the top of an empty chat); 0 turns them off',
  resume:
    'Resume: its own wording (summary, skills, bullets, project text). Facts come from the other sections. Supports **bold**, [text](url) and {years} {projects} {gaming_channel} {gaming_url} {gaming_views}',
  meta: 'Groups and version',
  site: 'Profile id and site address (used by the site and the Discord links)',
};

/** The editor's menu: each section under a plain heading, with a friendly name. */
export const SECTION_GROUPS: [string, [string, string][]][] = [
  ['Profile', [['person', 'About you'], ['positioning', 'Headline and intro'], ['numbers', 'Numbers'], ['contact', 'Contact']]],
  ['Work', [['projects', 'Projects'], ['career', 'Experience'], ['focus', 'What I do'], ['approach', 'How I work'], ['loop', 'The build loop'], ['work_agents', 'Agent names']]],
  ['People', [['testimonials', 'Recommendations']]],
  ['Background', [['education', 'Education'], ['research', 'Research'], ['certifications', 'Certifications'], ['activities', 'Along the way'], ['problem_solving', 'Competitive programming'], ['toolbox', 'Toolbox']]],
  ['Hobbies', [['art', 'Art gallery'], ['gaming', 'Gaming channel']]],
  ['SyncBot and resume', [['syncbot', 'SyncBot'], ['resume', 'Resume']]],
  ['Advanced', [['meta', 'Groups and version'], ['site', 'Site settings'], ['build_layers', 'Build layers'], ['ideas', 'Product ideas']]],
];
export const SECTION_TITLES: Record<string, string> = Object.fromEntries(SECTION_GROUPS.flatMap(([, list]) => list));

const PERIOD = /^\d{4}(-(0[1-9]|1[0-2]))?$/;

/** Checks a section before it is written. Returns error messages; empty means fine. */
export function validateSection(name: string, value: unknown, data: Record<string, any>): string[] {
  const errors: string[] = [];
  const before = data[name];
  if (Array.isArray(before) && before.length > 0) {
    if (!Array.isArray(value)) return ['This section is a list: keep the outer [ ].'];
  } else if (before && typeof before === 'object' && !Array.isArray(before) && (!value || typeof value !== 'object' || Array.isArray(value))) {
    return ['This section is an object: keep the outer { }.'];
  }

  if (name === 'projects' && Array.isArray(value)) {
    const groups = Object.keys(data.meta?.groups ?? {});
    const slugs = new Set<string>();
    value.forEach((p: any, i: number) => {
      const at = `Project ${i + 1}` + (p && p.name ? ` (${p.name})` : '');
      for (const key of ['slug', 'name', 'group', 'tagline']) {
        if (!p || typeof p[key] !== 'string' || p[key] === '') errors.push(`${at}: "${key}" is missing.`);
      }
      (Array.isArray(p?.engineering) ? p.engineering : []).forEach((item: any, j: number) => {
        for (const key of ['title', 'problem', 'fix']) {
          if (!item || typeof item[key] !== 'string' || item[key] === '') errors.push(`${at}: engineering ${j + 1} needs "${key}".`);
        }
      });
      if (p?.slug) {
        if (!/^[a-z0-9-]+$/.test(p.slug)) errors.push(`${at}: slug may use only a-z, 0-9 and dashes.`);
        if (slugs.has(p.slug)) errors.push(`${at}: slug "${p.slug}" is used twice.`);
        slugs.add(p.slug);
      }
      if (p?.group && groups.length && !groups.includes(p.group)) errors.push(`${at}: group "${p.group}" is not one of ${groups.join(', ')}.`);
      if (!p?.period?.start || !PERIOD.test(String(p.period.start))) errors.push(`${at}: period.start should look like 2025-09 or 2025.`);
      if (p?.period?.end && !PERIOD.test(String(p.period.end))) errors.push(`${at}: period.end should look like 2025-09, 2025 or null.`);
    });
  }
  if (name === 'syncbot' && value && typeof value === 'object') {
    for (const key of ['idle_gap_seconds', 'chat_idle_gap_seconds']) {
      if (!(key in (value as object))) continue;
      const gap = (value as Record<string, unknown>)[key];
      if (typeof gap !== 'number') errors.push(`${key} must be a number of seconds, like 4.`);
      else if (gap < 0 || gap > 600) errors.push(`${key} must be between 0 (animations off) and 600.`);
    }
  }
  if ((name === 'career' || name === 'education') && Array.isArray(value)) {
    value.forEach((item: any, i: number) => {
      if (!item?.period?.start) errors.push(`${name.charAt(0).toUpperCase() + name.slice(1)} ${i + 1}: period.start is missing.`);
    });
  }
  if (name === 'testimonials' && Array.isArray(value)) {
    value.forEach((item: any, i: number) => {
      const at = `Recommendation ${i + 1}` + (item && item.name ? ` (${item.name})` : '');
      for (const key of ['quote', 'name']) {
        if (!item || typeof item[key] !== 'string' || item[key].trim() === '') errors.push(`${at}: "${key}" is missing.`);
      }
      if (item?.date && !/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(String(item.date))) errors.push(`${at}: date should look like 2026-12 or 2026-12-14.`);
      if (item?.url && !/^https:\/\//.test(String(item.url))) errors.push(`${at}: url should start with https://.`);
    });
    const shown = value.filter((item: any) => item?.featured === true).length;
    if (shown > 8) errors.push(`Home shows at most 8 recommendations: ${shown} are marked to show. Unmark ${shown - 8}.`);
  }
  if (name === 'site' && value && typeof value === 'object') {
    const site = value as Record<string, unknown>;
    if (typeof site.base_url !== 'string' || !/^https?:\/\/[^/]+$/.test(site.base_url.replace(/\/+$/, ''))) errors.push('site.base_url should look like https://fzarnob.com.');
    if (typeof site.profile_id !== 'string' || !/^[A-Za-z0-9_-]{1,20}$/.test(site.profile_id)) errors.push('site.profile_id may use only letters, digits, - and _ (at most 20).');
  }
  return errors;
}
