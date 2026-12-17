#!/usr/bin/env node
/**
 * Copies the live content into ../data, so the next builds use it:
 *   - SyncBot (syncbot-worker/) bundles data/portfolio.json when it is deployed;
 *   - the site keeps data/*.json as its built-in copy.
 *
 *   node scripts/pull-content.mjs [https://fzarnob.com]
 *
 * Then: cd ../syncbot-worker && npm run deploy
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const data = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');
const local = JSON.parse(readFileSync(join(data, 'portfolio.json'), 'utf8'));
const base = (process.argv[2] || local.site?.base_url || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(base)) {
  console.error('Give the site address: node scripts/pull-content.mjs https://fzarnob.com');
  process.exit(1);
}

for (const file of ['portfolio.json', 'gaming_videos.json']) {
  const response = await fetch(`${base}/data/${file}`, { headers: { 'Cache-Control': 'no-cache' } });
  if (!response.ok) {
    console.error(`${file}: ${response.status} from ${base}`);
    process.exit(1);
  }
  const text = await response.text();
  JSON.parse(text); // must be JSON
  writeFileSync(join(data, file), text.endsWith('\n') ? text : text + '\n');
  console.log(`${file}: ${(text.length / 1024).toFixed(1)} KB from ${base}`);
}
console.log('Now redeploy SyncBot: cd ../syncbot-worker && npm run deploy');
