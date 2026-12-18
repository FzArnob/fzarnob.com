# fzarnob.com — version 1.11

The portfolio site, its analytics and its admin. Version 1.11 rebuilds the
backend, the analytics and the admin of 1.10; the site itself carries over.

- The site is a React single-page app (`frontend/`), delivered as static files.
  Its content, `data/portfolio.json` and `data/gaming_videos.json`, is static
  too, so a page load never runs application code.
- One small service (`worker/`) handles what needs code: tracking batches
  (`/api/collect`), the contact form (`/api/message`), the admin (`/admin/`) and
  the scheduled jobs.
- Data lives in SQLite databases: one keeps only summaries, nine keep the
  archive (raw tracking batches, visit records, conversations, messages, content).
- SyncBot, the site's assistant, is a separate service (`syncbot-worker/`).

How it all fits together, with diagrams: [docs/architecture.html](docs/architecture.html).

```
version_1.11/
├── data/             portfolio.json + gaming_videos.json: the site's content
├── docs/             architecture.html
├── frontend/         React + TypeScript + Vite
├── worker/           the service: API, admin, summaries, jobs (TypeScript)
│   ├── migrations/   main/ (summaries), raw/ (archive 1: home + archive), archive/ (archives 2-9)
│   └── scripts/      pull-content.mjs, private-files.mjs
├── syncbot-worker/   SyncBot
├── resume/           the resume (HTML source of the PDF)
└── build/            deployment and operations (kept outside the repository)
```

Deployment settings, credentials and operating scripts are not part of the
repository.

## How a visit is recorded

1. The page queues every action and SyncBot message (`frontend/src/lib/collect.ts`)
   and sends them in batches: 50 items, or after 60 seconds, or when the tab is
   hidden or closed (`sendBeacon`). The first batch of a visit also says what the
   browser is like (screen density, memory, CPU cores, connection, colour scheme,
   motion, languages, time zone), and every batch says when the browser first saw
   this visitor. `frontend/src/site/telemetry.ts` adds Core Web Vitals, script
   errors and links followed out.
2. `/api/collect` checks the batch, adds what only the server knows (arrival
   time, IP, user agent, the location and network of the IP), compresses it and
   stores it as **one row** in the archive, in its month's table (`b_202612`).
3. Every `ROLLUP_EVERY_MINUTES` (120) a summary run (`worker/src/rollup`) reads
   the batches that arrived since the last run, in order, in short steps. A step
   writes the visits it touched as one row of visit records, conversations to
   archive 1, and its counts as **one row** (`step_sums`). When the steps are
   done, the **fold** adds those rows to the summaries, writing each count once
   however many steps touched it. A visit's rules are 1.10's, made incremental;
   actions more than 30 minutes apart start a new visit.

Correctness:

- each step and fold commits in **one transaction** whose first statement moves
  the cursor only if it is still where it began, so nothing is counted twice;
  archive rows carry the step's number, and those of a step that did not commit
  are ignored;
- a step that dies is noticed by the next one, which reads half as much; a single
  batch that fails four times is skipped and counted;
- the summaries have a daily write budget (`ROLLUP_DAILY_WRITES`); a backlog waits
  for the next day;
- unique visitors are small sets that become HyperLogLog sketches past 400
  visitors (exact below that, about 1.6% off above), per day and, two days after
  a day ends, per month: a year's overview reads a dozen month rows.

## Where the data lives

| Database | Holds |
| --- | --- |
| Summaries (`DB`) | `stats_daily` (counts per day), `uniq` (unique visitors per day and month for groups with few values), `detail_daily` (visits by region, city, postal code, coordinates, time zone and network: one row per group and day), `step_sums` (step counts until folded), the job's state, which archive holds which month |
| Archive 1 (`A1`) | Contact messages, site content and its earlier versions, SyncBot conversations, plus month tables like the other archives |
| Archives 2–9 (`A2`…`A9`) | Raw batches (`b_YYYYMM`) and visit records (`v_YYYYMM`), a month per table, filling one archive after another |

When all archives together near full (90%), the oldest month is let go, a
backed-up one first (`DROP TABLE`: no row writes); the summaries keep every count.

## The admin

`/admin/` (password: the secret `ADMIN_PASSWORD`; five wrong tries lock a network
out for five minutes):

- **Overview**: visitors, sessions, engagement, the funnel, goals, channels,
  pages, case studies, sections, weekday × hour, SyncBot, the audience, **where
  visitors were** (countries by unique visitors; regions, cities, postal codes,
  coordinates with a map link, time zones and networks by visits), site speed
  (Core Web Vitals), script errors, links followed out, looks chosen. Cached until
  the next summary run.
- The side bar shows when the summaries were last brought up to date and when the
  next run is; **Refresh now** runs one at once.
- **Visit**: place, device and network next to every step.
- **Conversations**: every SyncBot chat in full; a new one shows the moment it
  happens, marked "new" until the next run.
- **Content**: saves are kept with earlier versions. While a save isn't on the
  site yet, the side bar shows **Sync live**, which commits
  `version_1.11/data/portfolio.json`; the build that the push starts publishes it.
- **Messages**: reply, archive, notification test; site upkeep: each database's
  size, writes today, months kept and backed up, refresh the gaming videos, free
  the space of backed-up months, rebuild the summaries.

## Content

`data/portfolio.json` and `data/gaming_videos.json` are static files. The admin's
**Sync live** publishes a new portfolio (`worker/src/publish.ts`). The gaming list
refreshes itself from YouTube every day and publishes itself the same way when a
video was added or removed, or once a week for view counts.

## Tracking vocabulary

Unchanged from 1.10 (see `frontend/src/site/track.ts`), plus:

| Feature | Activity | Action / data |
| --- | --- | --- |
| PERFORMANCE | MEASURE | the path; data: ttfb, fcp, lcp, cls, inp |
| ERROR | ERROR | the message (at most five per page load) |
| OUTBOUND | CLICK | host and path of the link |

## SyncBot (`syncbot-worker/`)

- Free models only, on three allowances, each metered in its own unit from the
  usage the provider reports with every answer:
  - Groq: GPT OSS 120B, Qwen 3.8 27B, GPT OSS 20B (200K tokens a day each).
  - Edge models: GLM 4.7 Flash, Gemma 4 26B, thinking off (one shared daily allowance).
  - OpenRouter: Gemma 4 31B, Nemotron 3.5 Lightning (50 free requests a day shared).
- Auto (the default) sends each question to the model whose allowance has the most
  room left, weighted a little for quality, so every allowance is used up by
  midnight UTC. Visitors can pick a model; the conversation carries over.
- Prompts are kept short: a compact system prompt, about 2,800 characters of
  profile records, the last six turns with old answers trimmed, and a reply cap
  by question difficulty.
- Fair use, reset at midnight UTC:
  - Every question needs a visitor pass (`src/session.ts`). The page gets one
    from `/session` with a solved human check and two fingerprints of the device
    (`frontend/src/lib/syncbot/device.ts`); the pass is signed, lasts 6 hours and
    only works from the network it was issued to.
  - 20 answers a day per person (the highest count of their device, browser and
    machine on this network); 60 a day per network; 5 web searches a day per
    person; 8 questions a minute per device; 120 answers an hour for the site.
- Knowledge: `src/portfolio.ts` turns the site's `portfolio.json` into the
  identity block and one retrievable record per project, role and topic.
- Web search: Tavily, then Brave, then Wikipedia + DuckDuckGo.
