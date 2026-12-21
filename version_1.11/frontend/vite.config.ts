import { copyFileSync, mkdirSync, readdirSync, existsSync, createReadStream } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
/** Shared data folder: version_1.07/data — the single source of truth for profile + gaming JSON. */
const dataDir = resolve(here, '../data');

/**
 * Serves version_1.07/data at /data during `vite dev`, and copies it into
 * dist/data on build, so the same fetch('/data/profile.json') works in both.
 * The build also puts a copy in dist/data/static: plain static files that never
 * run the Worker, which the page falls back to if the Worker's /data answer fails
 * (a free-plan limit reached, an error), so the site always shows its content.
 */
function sharedDataPlugin(): Plugin {
  return {
    name: 'shared-data',
    configureServer(server) {
      server.middlewares.use('/data', (req, res, next) => {
        const file = join(dataDir, decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/static\//, '/'));
        if (!file.startsWith(dataDir) || !existsSync(file)) return next();
        res.setHeader('Content-Type', extname(file) === '.json' ? 'application/json' : 'text/plain');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      if (!existsSync(dataDir)) return;
      const out = resolve(here, 'dist/data');
      const fallback = join(out, 'static');
      mkdirSync(fallback, { recursive: true });
      // Files only: skips the admin's backups/ folder and dotfiles such as .gitignore.
      for (const entry of readdirSync(dataDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        copyFileSync(join(dataDir, entry.name), join(out, entry.name));
        copyFileSync(join(dataDir, entry.name), join(fallback, entry.name));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), sharedDataPlugin()],
  server: {
    port: 3050,
    strictPort: true,
    // The API and the admin come from the local service (worker/, port 8787), so the
    // same paths work here as on the live site. The admin's css and js are this
    // folder's public/admin/assets, served by Vite itself.
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/backend': 'http://127.0.0.1:8787',
      '^/admin(?!/assets)': 'http://127.0.0.1:8787',
    },
  },
  preview: {
    port: 3050,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    // The resume's PDF maker (pdfmake) is a lazy chunk loaded on the first
    // download; it is large by nature. Everything else stays well under this.
    chunkSizeWarningLimit: 900,
  },
});
