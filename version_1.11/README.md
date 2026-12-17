# farhanzaman.dev — version 1.11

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
- a **minute job** adds new visits to the summaries and does the housekeeping;
- the data lives in two **SQLite** databases (the host's SQLite).

SyncBot is unchanged: its own Worker (`syncbot-worker/`), in its own deployment.

```
version_1.11/
├── data/             portfolio.json + gaming_videos.json: the copies built into the site
├── frontend/         React + TypeScript + Vite (as 1.10), calling /api on its own origin
├── worker/           the site's Worker: API, admin, summaries, jobs (TypeScript)
│   ├── migrations/   main/ (summaries, chats, messages, content) and raw/ (tracking batches)
│   └── scripts/      migrate-mysql.mjs (1.10 history -> SQLite), pull-content.mjs
├── syncbot-worker/   SyncBot (unchanged from 1.10)
├── build/build.bat   build and check everything; --deploy publishes it
└── run-local.bat     the whole site on this machine
```

## How a visit is recorded

1. The page queues every action and SyncBot message (`frontend/src/lib/collect.ts`)
   and sends them in batches: 50 items, or after 60 seconds, or when the tab is
   hidden or closed (`sendBeacon`). The first batch of a visit also says what the
   browser is like (screen density, memory, CPU cores, connection, colour scheme,
   motion, languages, time zone). `frontend/src/site/telemetry.ts` adds the page's
   Core Web Vitals, script errors and links followed out.
2. `/api/collect` checks the batch's shape, adds what only the server knows (when
   it arrived, the IP, the user agent, the host's country, region, city,
   coordinates, time zone and network for the IP, a few request headers),
   compresses it and stores it as **one row** in the raw database, in the table of
   its month (`b_202612`). Nothing else happens on the visitor's request.
3. The minute job (`worker/src/rollup`) reads the batches once, in order, and adds
   them to the summaries: counts per day (`stats_daily`), one row per visit
   (`sessions`, with the state the visit's later batches carry on from), one per
   visitor and visitor-day, one per SyncBot chat. A visit's rules are 1.10's
   (`admin/lib/Rollup.php`), made incremental.

Summarising is careful with the free plan's limits:

- each step writes everything in **one transaction** whose first statement moves
  the cursor only if it is still where the step began, so nothing is ever counted
  twice, even with the minute job and the admin running at once;
- many rows go in one statement as one JSON parameter, and the busy tables are
  `WITHOUT ROWID` with at most one index: a visit costs a few row writes;
- batches younger than `ROLLUP_LAG_MINUTES` (10) wait, so most visits are whole
  when summarised and their row is written once; opening the admin adds
  everything at once, with a progress bar;
- the summaries may write at most `ROLLUP_DAILY_WRITES` (60,000) rows a day; the
  rest of SQLite's 100,000 is kept for incoming batches and messages, and a backlog
  waits for the next day (the admin says so);
- a step that dies (CPU limit) is noticed by the next one, which reads half as
  much; a single batch that fails four times is skipped and counted;
- when the raw history passes `RAW_KEEP_MB` (420 MB), its oldest summarised month
  is dropped (a `DROP TABLE`: no row writes). Its visits keep their summaries; the
  admin's visit page says their individual steps are gone.

### What the free plan holds

Per visit, roughly: 1–3 Worker requests for tracking, 1 for the content, and
4–6 rows written in SQLite (the batch, the visit, the visitor, the visitor-day, a
share of the day's counts). The binding limit is SQLite's 100,000 rows written a day:
about **15,000 visits a day**. Static files (the site itself) are unlimited. The
Workers Paid plan ($5 a month) lifts every one of these limits far beyond that.

## The admin

`/admin/` (password: the secret `ADMIN_PASSWORD`; five wrong tries lock a network
out for five minutes). The same pages as 1.10, plus:

- **Overview**: site speed (Core Web Vitals: p75, good and poor shares), script
  errors, links followed out, looks chosen, and more of the audience: operating
  systems, cities, languages, networks. "AI assistants" is a channel of its own.
- **Visit**: the device and network (place, network, IP, time zone, browser
  version, screen and window, hardware, connection, preferences, privacy
  signals) next to every step.
- **Content**: saves go to SQLite and the site shows them within five minutes (no
  deploy). Earlier versions can be downloaded. SyncBot reads the live
  `/data/portfolio.json` (its `PORTFOLIO_URL`, cached 5 minutes), so a save reaches it
  with no redeploy; its bundled copy only answers if the site can't be reached.
  `npm run pull-content` in `worker/` refreshes that bundled copy before a SyncBot deploy.
- **Messages**: reply, archive, Discord test; refresh the gaming videos now;
  rebuild the summaries from the kept history.

## Content

`data/portfolio.json` and `data/gaming_videos.json` are built into the site and
served until something is saved in the admin; after that the saved copy is
served (`worker/src/content.ts`), cached five minutes. The gaming list refreshes
itself from YouTube every day (03:37 Dhaka) and keeps view counts current.

## Run it here

```
run-local.bat
```

starts the Worker with local databases on http://localhost:8787 and the Vite
front end on http://localhost:3050 (it forwards `/api` and `/admin`). Local
secrets go in `worker/.dev.vars` (copy `.dev.vars.example`). No XAMPP or MySQL.

Test data: 1.10's generator still makes three years of visits in MySQL
(`version_1.10/backend/sql/testdata/generate.php` and `import.php`); then
`node scripts/migrate-mysql.mjs --apply=local` in `worker/` loads them into the
local databases, and opening the admin builds the summaries.

## Deploy

First time (needs the the host account and, for the domain, its DNS on the host):

```
cd worker
npm install
npx deploy-cli login
npx deploy-cli d1 create fzarnob-main      # put the id in deploy.jsonc (binding DB)
npx deploy-cli d1 create fzarnob-raw       # put the id in deploy.jsonc (binding RAW)
npx deploy-cli secret put ADMIN_PASSWORD
npx deploy-cli secret put SESSION_SECRET   # a long random string
npx deploy-cli secret put DISCORD_WEBHOOK_URL
npx deploy-cli secret put YOUTUBE_API_KEY
..\build\build.bat --deploy              # build, check, migrate the databases, deploy
```

It answers at `https://fzarnob.<account>.example.com` straight away. Then:

1. **History** (optional): export the database from the old host (phpMyAdmin, SQL),
   import it into a local MySQL, and run
   `node scripts/migrate-mysql.mjs --database=<name> --apply=remote`.
   Each file stays under a day's free writes; if one fails on the limit, run it
   again the next day with `--from=<file>`.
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
