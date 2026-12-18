#!/usr/bin/env node
/**
 * Writes the deployment's private files before a build: PRIVATE_FILES holds
 * base64 of a JSON object { "path relative to version_1.11/": "file text" },
 * gzip-compressed or not.
 * Without PRIVATE_FILES it does nothing (the files are already in place).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const raw = process.env.PRIVATE_FILES;
if (!raw) {
  console.log('private-files: none given');
  process.exit(0);
}
const bytes = Buffer.from(raw.trim(), 'base64');
const text = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes).toString('utf8') : bytes.toString('utf8');
const files = JSON.parse(text);
for (const [path, text] of Object.entries(files)) {
  const target = resolve(join(root, path));
  if (!target.startsWith(root + sep)) throw new Error('private-files: path outside the project: ' + path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, String(text));
}
console.log(`private-files: ${Object.keys(files).length} file(s) written`);
