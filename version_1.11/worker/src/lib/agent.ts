/**
 * Browser, system and device from a user agent. The lists and their order are
 * the 1.06-1.10 parser's (backend/models/VisitorModel.php), so the names match
 * the history imported from MySQL. Added: automated browsers count as bots.
 */

export interface Agent {
  browser: string;
  version: string;
  os: string;
  device: string;
  engine: string;
  bot: boolean;
}

const BROWSERS: [string, string][] = [
  ['OPR/', 'Opera Browser'],
  ['MiuiBrowser/', 'Mi Browser'],
  ['HuaweiBrowser/', 'Huawei Browser'],
  ['VivoBrowser/', 'Vivo Browser'],
  ['HeyTapBrowser/', 'HeyTap Browser'],
  ['Silk/', 'Amazon Silk'],
  ['Edge/', 'Microsoft Edge'],
  ['Presto/', 'Opera (Old)'],
  ['EdgA/', 'Microsoft Edge (Android)'],
  ['SamsungBrowser/', 'Samsung Browser'],
  ['UCBrowser/', 'UC Browser'],
  ['Brave/', 'Brave Browser'],
  ['Vivaldi/', 'Vivaldi Browser'],
  ['YaBrowser/', 'Yandex Browser'],
  ['Discord/', 'Discord'],
  ['Twitter-', 'Twitter'],
  ['LinkedIn/', 'LinkedIn'],
  ['Snapchat/', 'Snapchat'],
  ['Pinterest/', 'Pinterest'],
  ['WhatsApp/', 'WhatsApp'],
  ['Instagram ', 'Instagram'],
  ['FBAV/', 'Facebook (Android)'],
  ['FBAN/', 'Facebook (iOS)'],
  ['FB_IAB/', 'Facebook (In-App Browser)'],
  ['FB4A/', 'Facebook (Android)'],
  ['FBIOS/', 'Facebook (iOS)'],
  // Chromium's own Edge says "Edg/": the old list had no entry, so it read as Chrome. Kept for continuity.
  ['Chrome/', 'Google Chrome'],
  ['Firefox/', 'Mozilla Firefox'],
  ['Safari/', 'Safari'],
];

const SYSTEMS: [string, string][] = [
  ['Windows', 'Microsoft Windows'],
  ['Macintosh', 'Mac OS'],
  ['Windows Phone', 'Windows Phone'],
  ['BBE', 'BlackBerry OS'],
  ['Android', 'Android'],
  ['iPhone', 'iOS (iPhone)'],
  ['iPod', 'iOS (iPod)'],
  ['iPad', 'iOS (iPad)'],
  ['CrOS', 'Chrome OS'],
  ['iOS', 'iOS'],
  ['CentOS', 'CentOS'],
  ['RHEL', 'Red Hat Enterprise Linux'],
  ['FreeBSD', 'FreeBSD'],
  ['PlayStation', 'PlayStation OS'],
  ['Ubuntu', 'Ubuntu'],
  ['Fedora', 'Fedora'],
  ['Linux', 'Linux'],
];

const DEVICES: [string, string[]][] = [
  ['Console', ['playstation', 'xbox', 'nintendo']],
  ['Wearable', ['smartwatch', 'wearable']],
  ['Bot', ['bot', 'spider', 'crawl', 'googlebot']],
  ['SmartTV', ['smart-tv', 'crkey/', 'silk/', 'dalvik/', 'smarttv', 'smart tv', 'bravia']],
  ['Tablet', ['ipad', 'touch', 'sm-', 'surface', 'lenovo tb', 'matepad', 'kfmewi', 'kfsuwi', 'pixel slate', 'asus_z', 'sony sg', 'mi pad', 'venue', 'acer b', 'hp elite', 'lg-v', 'alcatel_', 'toughbook', 'fujitsu q', 'toshiba at', 'archos oxygen', 'wacom cintiq', 'xoom', 'playbook', 'asus transformer', 'htc flyer', 'grand x', 'viewpad', 'multipad', 'nextbook', 'onda v', 'ramos', 'pipo', 'tablet']],
  ['Mobile', ['iphone', 'android', 'windows phone', 'bbe', 'mobile']],
  ['Desktop', ['windows', 'macintosh', 'linux', 'x11', 'cros', 'ubuntu', 'fedora']],
];

/** Automated clients the old list did not catch. */
const AUTOMATED = /headlesschrome|phantomjs|lighthouse|pagespeed|gtmetrix|pingdom|uptime|python-|python\/|curl\/|wget\/|go-http-client|node-fetch|axios\/|okhttp|java\/|libwww|httpclient|facebookexternalhit|slurp|scrapy|puppeteer|playwright|selenium|chrome-lighthouse/i;

const cache = new Map<string, Agent>();

export function parseAgent(ua: string): Agent {
  const hit = cache.get(ua);
  if (hit) return hit;
  const agent: Agent = { browser: 'Other', version: 'N/A', os: 'Other', device: 'Other', engine: 'N/A', bot: false };
  for (const [token, name] of BROWSERS) {
    const at = ua.indexOf(token);
    if (at !== -1) {
      agent.browser = name;
      // (1.10's parser started one character late and cut the version's first digit.)
      const start = Math.min(at + token.length, ua.length);
      const end = (ua + ' ').indexOf(' ', start);
      agent.version = ua.slice(start, end).slice(0, 50);
      break;
    }
  }
  for (const [token, name] of SYSTEMS) {
    if (ua.includes(token)) {
      agent.os = name;
      break;
    }
  }
  const lower = ua.toLowerCase();
  outer: for (const [device, words] of DEVICES) {
    for (const word of words) {
      if (lower.includes(word)) {
        agent.device = device;
        break outer;
      }
    }
  }
  const webkit = ua.indexOf('AppleWebKit/');
  if (webkit !== -1) {
    const start = webkit + 'AppleWebKit/'.length;
    const engine = ua.slice(start, (ua + ' ').indexOf(' ', start));
    if (/^[0-9.]+$/.test(engine)) agent.engine = engine;
  }
  agent.bot = agent.device === 'Bot' || ua.trim() === '' || AUTOMATED.test(ua);
  if (agent.bot) agent.device = 'Bot';
  if (cache.size > 500) cache.clear();
  cache.set(ua, agent);
  return agent;
}
