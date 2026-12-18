# fzarnob.com — version 1.11

The 1.10 site, moved off the old host to the host. the old host's bot check
put a JavaScript challenge (and a `?i=1` address) in front of every page and
API call, which Chrome took for a deceptive site, and it blocks Discord. In
1.11 everything runs on the host, in one Worker:

- the React site is the Worker's **static assets**: served by the host, free
  and unlimited, never running any code;
- **`/api/collect`** takes the tracking batches, **`/api/message`** the contact
  form (with its Discord notification), **`/data/*.json`** the content;
- **`/admin/`** is the same admin as 1.10 (Overview, Conversations, a visit,
  Content, Messages), rebuilt on the Worker with the same look;
- the **summaries** are brought up to date every two hours (and at once from the
  admin's **Refresh now**), in short steps run by a minute job;
- the data lives in all ten of the free plan's **SQLite** databases (the host's
  SQLite): one for the summaries, nine for the archive.

SyncBot is unchanged: its own Worker (`syncbot-worker/`), in its own deployment. It
reads the site's `/data/portfolio.json`, the same static file the page reads.

**The site always loads.** Pages, scripts, images and `/data/portfolio.json` are
static files: the host serves them without running the Worker, free and
unlimited. Only `/api/*`, `/admin/` and the gaming list run the Worker (its
100,000 requests a day); the gaming list falls back to its built-in copy
(`/data/static/`) if the Worker can't answer. If a daily limit is reached,
tracking waits in the visitor's browser and retries, and only the contact form
shows an error until 00:00 UTC.

```
version_1.11/
├── data/             portfolio.json + gaming_videos.json: the copies built into the site
├── frontend/         React + TypeScript + Vite (as 1.10), calling /api on its own origin
├── worker/           the site's Worker: API, admin, summaries, jobs (TypeScript)
│   ├── migrations/   main/ (summaries), raw/ (A1: home + archive), archive/ (A2..A9)
│   └── scripts/      migrate-mysql.mjs (1.10 history), backup.mjs, pull-content.mjs
├── syncbot-worker/   SyncBot
├── build/build.bat   build and check everything; --deploy publishes it
└── run-local.bat     the whole site on this machine
```

## Where the data lives

| Database | Binding | Holds |
| --- | --- | --- |
| `fzarnob-main` | `DB` | **Summaries only**: counts per day (`stats_daily`), unique-visitor counters per day and month for groups with few values (`uniq`: all, new, channel, device, country, browser, system, screen, language), visits by place in detail as one row per group and day or month (`detail_daily`: region, city, postal code, coordinates, time zone, network), each step's counts until they are folded in (`step_sums`), the summary job's state, which archive holds which month. Grows by days, not by visits: a few MB a year. |
| `fzarnob-raw` | `A1` | Home to the contact messages, the site content (and its last 30 versions) and every SyncBot conversation in full. Also an archive like the others. |
| `fzarnob-archive-2` … `-9` | `A2`…`A9` | The archive: every raw tracking batch (`b_YYYYMM`) and every visit record (`v_YYYYMM`), a month per table, filling one database after another as each reaches `ARCHIVE_DB_MB` (450 MB). |

That is 4.5 GB of archive. When all of it nears full (90%), the oldest month is
let go, a backed-up one first (`DROP TABLE`: no row writes); the summaries keep
every count. Months, their archive and whether they are backed up are listed in
`main.archive_tables`; the admin's Messages page shows how full each archive is.

### Backups

```
cd worker
npm run backup
```

downloads into `worker/backup/` (never committed): every archive month as
`raw/raw-YYYYMM.jsonl.gz` (each tracking batch, one per line) and
`visits/visits-YYYYMM.jsonl.gz`, the messages, content and conversations under
`home/`, the summaries as `main-YYYY-MM-DD.sql`, and every table as a
`sql/*.sql` file that `deploy-cli d1 execute` can restore. A finished month is
downloaded once and marked as backed up; the admin can then free its space
("let backed-up months go"), and the archive lets it go first when full.

## How a visit is recorded

1. The page queues every action and SyncBot message (`frontend/src/lib/collect.ts`)
   and sends them in batches: 50 items, or after 60 seconds, or when the tab is
   hidden or closed (`sendBeacon`). The first batch of a visit also says what the
   browser is like (screen density, memory, CPU cores, connection, colour scheme,
   motion, languages, time zone). `frontend/src/site/telemetry.ts` adds the page's
   Core Web Vitals, script errors and links followed out.
2. `/api/collect` checks the batch's shape, adds what only the server knows (when
   it arrived, the IP, the user agent, the host's country, region, city, postal
   code, coordinates, time zone and network for the IP, a few request headers),
   compresses it and stores it as **one row** in the archive, in the table of its
   month (`b_202612`). Nothing else happens on the visitor's request.
3. Every `ROLLUP_EVERY_MINUTES` (120) a summary run (`worker/src/rollup`) reads the
   batches that arrived since the last run, once, in order, in short steps (about
   10 ms of CPU each). A step writes every visit it touched to the archive as one
   row of visit records (with the state its later batches carry on from),
   SyncBot conversations to A1, and its counts as **one row** (`step_sums`).
   When the run's steps are done, the **fold** adds those rows to the summaries,
   writing each count once however many steps touched it. A visit's rules are
   1.10's (`admin/lib/Rollup.php`), made incremental; actions more than
   `VISIT_TIMEOUT_MINUTES` (30) apart start a new visit. New or returning: the
   browser sends when it first saw the visitor (`ctx.fs`), so no per-visitor row
   is written (batches without it, as in imported history, use `visitors`).

Summarising is careful with the free plan's limits:

- each step writes main's part in **one transaction** whose first statement moves
  the cursor only if it is still where the step began, so nothing is ever counted
  twice; archive rows carry the step's number, and those of a step that did not
  commit are ignored;
- many rows go in one statement as one JSON parameter; a visit costs no row of
  its own in main, a step's visit records are one row in the archive, and its
  counts one row in main until the fold;
- a run leaves the last `ROLLUP_LAG_MINUTES` (10) for the next one, so most
  visits are whole when read;
- the summaries may write at most `ROLLUP_DAILY_WRITES` (60,000) rows a day; the
  rest of SQLite's 100,000 is kept for incoming batches and messages, and a backlog
  waits for the next day (the admin says so);
- a step that dies (CPU limit) is noticed by the next one, which reads half as
  much; a single batch that fails four times is skipped and counted;
- unique visitors are counted with small sets that become HyperLogLog sketches
  past 400 visitors (exact below that, about 1.6% off above), per day and, two
  days after a day ends, per month: a year's overview reads a dozen month rows.

### What the free plan holds

Per visit, roughly: 1–3 Worker requests for tracking, 1 for the content, 1–3
archive rows for its batches, and a share of the summaries' rows (each step
writes a row per day and thing counted, shared by every visit in it). The
binding limit is SQLite's 100,000 rows written a day (all ten databases together).
Rebuilding the 3-year test history wrote about 6.6 rows per visit (1.1 raw, 5.5
summaries, the detailed location counters included): **about 15,000 visits a
day**. Static files (the site itself) are unlimited.

## The admin

`/admin/` (password: the secret `ADMIN_PASSWORD`; five wrong tries lock a network
out for five minutes). The same pages as 1.10, plus:

- **Overview**: site speed (Core Web Vitals: p75, good and poor shares), script
  errors, links followed out, looks chosen, and more of the audience: operating
  systems, cities, languages, networks. "AI assistants" is a channel of its own.
  **Where visitors were**: unique visitors by country; visits by region, city,
  postal code, coordinates (with a map link), time zone and network provider
  (with its AS number).
- The Overview is kept (Cache API) until the next fold or the next hour, so
  opening it again costs almost nothing.
- The side bar shows when the summaries were last brought up to date and when
  the next run is; **Refresh now** runs one at once, with a progress bar.
- **Visit**: the place, device and network (place and postal code, coordinates,
  continent, network and AS number, the the host location that served it, IP,
  time zone, browser version, screen and window, hardware, connection,
  preferences, privacy signals) next to every step.
- **Conversations**: a conversation shows the moment it happens, marked "new"
  until the next run summarises it.
- **Content**: saves are kept in A1 (with earlier versions to download). While a
  save isn't on the site yet, the side bar shows **Sync live** (after signing out
  and in again too): it commits `version_1.11/data/portfolio.json` to GitHub, and
  the build service builds and deploys the site with it, in about 3 minutes. The
  page and SyncBot (its `PORTFOLIO_URL`, cached 5 minutes) read that static file.
- **Messages**: reply, archive, Discord test; site upkeep: each database's size,
  the summaries' writes today, months kept and backed up, refresh the gaming
  videos, free the space of backed-up months, rebuild the summaries.

## Content

`data/portfolio.json` is built into the site as a static file; the admin's
**Sync live** publishes a new one (`worker/src/publish.ts`, below).
`data/gaming_videos.json` is built in too, and the Worker serves the newest copy
(`worker/src/content.ts`, cached five minutes): the list refreshes itself from
YouTube every day (03:37 Dhaka) and keeps view counts current.

### Sync live: publishing content

One-time setup:

1. A GitHub fine-grained token for `FzArnob/fzarnob.com` only, with
   Contents: read and write. In `worker/`: `npx deploy-cli secret put GITHUB_TOKEN`.
2. the host dashboard > Workers & Pages > fzarnob > Settings > Builds: connect
   the repository, branch `main`, root directory `version_1.11/worker`, build
   command `cd ../frontend && npm ci && npm run build`, deploy command
   `npx deploy-cli deploy`, build watch paths `version_1.11/*`.

From then on every push to `main` that touches `version_1.11/` deploys the
site (database migrations still run by hand: `npm run db:remote`).

## Run it here

```
run-local.bat
```

starts the Worker with local databases on http://localhost:8787 and the Vite
front end on http://localhost:3050 (it forwards `/api` and `/admin`). Local
secrets go in `worker/.dev.vars` (copy `.dev.vars.example`). No XAMPP or MySQL.

Test data: 1.10's generator still makes three years of visits in MySQL
(`version_1.10/backend/sql/testdata/generate.php` and `import.php`); then
`npm run db:local` and `node scripts/migrate-mysql.mjs --apply=local` in `worker/`
load them into the local archive, and the admin's **Refresh now** builds the summaries.

## Deploy

First time (needs the the host account and, for the domain, its DNS on the host):

```
cd worker
npm install
npx deploy-cli login
npx deploy-cli d1 create fzarnob-main      # put the id in deploy.jsonc (binding DB)
npx deploy-cli d1 create fzarnob-raw       # binding A1
npx deploy-cli d1 create fzarnob-archive-2 # ... to fzarnob-archive-9: bindings A2..A9
npx deploy-cli secret put ADMIN_PASSWORD
npx deploy-cli secret put SESSION_SECRET   # a long random string
npx deploy-cli secret put DISCORD_WEBHOOK_URL
npx deploy-cli secret put YOUTUBE_API_KEY
npx deploy-cli secret put GITHUB_TOKEN     # for Sync live (see Content)
..\build\build.bat --deploy              # build, check, migrate the databases, deploy
```

It answers at `https://fzarnob.<account>.example.com` straight away. Then:

1. **History** (optional): export the database from the old host (phpMyAdmin, SQL),
   import it into a local MySQL, and run
   `node scripts/migrate-mysql.mjs --database=<name> --apply=remote`, then
   **Refresh now** in the admin. Each file stays under a day's free writes; if one
   fails on the limit, run it again the next day with `--from=<file>`.
2. **Domain**: add fzarnob.com to the host (free plan) and change its nameservers
   at the registrar to the two the host gives. Then Workers > fzarnob > Settings >
   Domains & Routes: add `fzarnob.com` and `www.fzarnob.com` as custom domains.
3. **www**: a Redirect Rule (Rules > Redirect Rules) from `www.fzarnob.com/*` to
   `https://fzarnob.com/${1}`, 301.
4. **Abuse guard**: a Rate Limiting rule (Security > WAF, one free rule) on
   `/api/` paths, e.g. 60 requests a minute per IP, block for 10 seconds.

After any change: `build\build.bat --skip-install --deploy`. Logs: `npx deploy-cli tail`
in `worker/`, or the Worker's Observability tab.

The the old host site can be closed once the domain points at the host.

## Tracking vocabulary

Unchanged from 1.10 (see `frontend/src/site/track.ts`), plus:

| Feature | Activity | Action / data |
| --- | --- | --- |
| PERFORMANCE | MEASURE | the path; data: ttfb, fcp, lcp, cls, inp |
| ERROR | ERROR | the message (at most five per page load) |
| OUTBOUND | CLICK | host and path of the link |

## SyncBot (`syncbot-worker/`, unchanged from 1.10)

- Free models only, on three allowances, each metered in its own unit from the
  usage the provider reports with every answer:
  - Groq: GPT OSS 120B, Qwen 3.8 27B, GPT OSS 20B (200K tokens a day each).
  - edge AI: GLM 4.7 Flash, Gemma 4 26B, thinking off
    (10,000 neurons a day shared, about 12 an answer).
  - OpenRouter: Gemma 4 31B, Nemotron 3.5 Lightning (50 free requests a day shared).
- Auto (the default) sends each question to the model whose allowance has the most
  room left, weighted a little for quality, so every allowance is used up by
  midnight UTC. Visitors can pick a model; the conversation carries over, and if
  the pick is resting the next one answers and the reply says which.
- Prompts are kept short: a compact system prompt, about 2,800 characters of
  profile records, the last six turns with old answers trimmed, and a reply cap
  by question difficulty.
- Fair use (`deploy.jsonc`), reset at midnight UTC:
  - Every question needs a visitor pass (`src/session.ts`). The page gets one
    from `/session` with a solved the host human check and two
    fingerprints of the device (`frontend/src/lib/syncbot/device.ts`); the pass
    is signed, lasts 6 hours and only works from the network it was issued to.
  - 20 answers a day per person: the highest count of their device, their
    browser and their machine on this network, so clearing storage, a private
    window or a second browser on the same machine does not start a new day.
  - 60 a day per network (an office, a home), so minting new devices cannot
    add up; 5 web searches a day per person; 8 questions a minute per device;
    120 answers an hour for the whole site.
  - The page never sends a question on its own: "Ask SyncBot" buttons open
    the chat with questions to pick from.
- Knowledge: `src/portfolio.ts` turns `portfolio.json` into the identity block
  and one retrievable record per project, role and topic.
- Web search: Tavily, then Brave, then Wikipedia + DuckDuckGo.
- Secrets: `deploy-cli secret put GROQ_API_KEY`, `OPENROUTER_API_KEY` and
  `HUMAN_CHECK_SECRET` (and `TAVILY_API_KEY`, `BRAVE_API_KEY`). edge AI needs no
  key. The Human check site key (public) goes in `frontend/.env.production` as
  `VITE_HUMAN_CHECK_SITEKEY`. Without `HUMAN_CHECK_SECRET` the browser check is off;
  `/health` reports `"humancheck": false` when it is.

```
cd syncbot-worker
npm install
npm run deploy   # after any change to the worker or to data/portfolio.json
npm run tail     # live logs
```
