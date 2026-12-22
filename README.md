# fzarnob.com

The personal portfolio website of **Md. Farhan Zaman**, software engineer. Live at **[fzarnob.com](https://fzarnob.com)**.

The site shows Farhan's projects and career with moving particle shapes and ten visual styles. It has an AI assistant, **SyncBot**, that answers questions about the work. It counts its own visitors without outside trackers, and it has a private admin area for editing the content and reading the numbers.

This repository holds every version of the site since 2023. **Everything below describes the latest version, 1.11**, the one that is live. Older versions are kept for history and are listed in [Versions](#versions).

> **The illustrated version of this guide** is [`version_1.11/docs/architecture.html`](version_1.11/docs/architecture.html). It has 14 diagrams and a glossary. Download it, or clone the repository, and open it in any browser.

---

## Contents

1. [Versions](#versions)
2. [Features](#features)
3. [The big picture](#the-big-picture)
4. [Journeys: how things happen](#journeys-how-things-happen)
5. [Data: what is kept, and where](#data-what-is-kept-and-where)
6. [Safety nets](#safety-nets)
7. [Running it](#running-it)
8. [Why it is built this way](#why-it-is-built-this-way)
9. [Glossary](#glossary)

---

## Versions

Each version lives in its own folder. Only the newest one is deployed.

| Version | Folder | Started | What it was |
| --- | --- | --- | --- |
| **1.11** (live) | [`version_1.11/`](version_1.11) | Dec 2026 | **The version this README describes.** A new back office, analytics and admin built on SQLite. Ten visual looks. A lightweight particle engine, with framed shapes on phones. Content is published through git. |
| 1.10 | [`version_1.10/`](version_1.10) | Dec 2026 | A new site under the fzarnob.com name. One particle field behind every page, three looks (dark, classic, retro), SyncBot as the site's own AI assistant, and an admin with visitor insights. PHP back end. |
| 1.09 | [`version_1.09/`](version_1.09) | Aug 2026 | The React site with richer visitor tracking (social links and more), plus the first documentation. |
| 1.08 | [`version_1.08/`](version_1.08) | Aug 2026 | The front of the site rebuilt around a scroll-reveal motion system. |
| 1.07 | [`version_1.07/`](version_1.07) | Aug 2026 | Rebuilt as a React + TypeScript single-page app. Content moved out of MySQL into a JSON file, with a PHP editor for it. |
| 1.06 | [`version_1.06/`](version_1.06) | Apr 2024 | Added a gaming page with YouTube videos, visitor tracking and a first analytics dashboard (SyncInsite). |
| 1.05 | [`version_1.05/`](version_1.05) | Nov 2023 | Added a work page. |
| 1.04 | [`version_1.04/`](version_1.04) | Jul 2023 | Became a multi-page site (home, about, expertise, hobbies, error pages) with a scheduled job on the back end. |
| 1.03 | [`version_1.03/`](version_1.03) | Jun 2023 | The first public release (beta): work, expertise and gallery pages, connected to a database. |
| 1.02 | [`version_1.02/`](version_1.02) | Jun 2023 | A faster, cleaned-up build of the first site, with an art gallery. |
| 1.01 | [`version_1.01/`](version_1.01) | Jan 2023 | The first site: one page of HTML, CSS and JavaScript with load-in animations, and a PHP + MySQL back end. |

```mermaid
timeline
    title From a single page to a site that runs itself
    2023 : 1.01 first one-page site : 1.02 to 1.04 gallery, public release, more pages : 1.05 work page
    2024 : 1.06 gaming page and first analytics
    2026 : 1.07 to 1.09 React rebuild and motion system : 1.10 particle site, SyncBot, admin : 1.11 new back office and analytics (live)
```

---

## Features

Four kinds of user meet the site: people browsing the portfolio, people chatting with SyncBot, the owner in the admin, and the system itself doing chores in the background.

```mermaid
flowchart LR
    V["Visitors<br/>read, switch looks,<br/>download the resume"] --> S(("fzarnob.com"))
    C["Curious visitors<br/>ask SyncBot by<br/>text or voice"] --> S
    O["The owner<br/>reads the numbers,<br/>edits the content"] --> S
    J["The system itself<br/>totals numbers, tidies data,<br/>refreshes videos"] -.-> S
```

### 1 · For visitors: the portfolio

| Feature | What it is | Why it matters |
| --- | --- | --- |
| **Seven pages** | **Home** (who Farhan is, what colleagues say, career, focus and way of working, selected work, life beyond work, SyncBot, contact; the top bar's **Hobbies** link scrolls to its hobbies section). **Work** (every project, filterable by group). **Case study** for each project (problem, approach, features, AI, architecture, tools, problems solved, media). **About** (career, education, research, certifications, toolbox). **Gallery** (`/gallery`, every artwork) and **Gaming** (`/gaming`, every video), opened from Home's hobbies section. **SyncBot** (the assistant in full screen). Plus a 404 page and redirects from old addresses. | A recruiter or client finds what they need in one or two clicks. |
| **Particle shapes** | Thousands of dots form shapes that match the story: the FZ logo, a portrait, a chip, stairs for a career, project logos. Scrolling turns and opens them. On a **computer**, one large shape of 7,200 dots sits behind the whole page. On a **phone**, each section shows its shape in its own frame, with 3,000 dots. | The site is memorable without slowing anything down. |
| **Ten looks** | One switch changes the whole style. Three complete looks: **Dark** (default), **Classic** (printed magazine), **Retro** (old console). Seven variations: Blueprint, Neon, PCB, Anime, Bauhaus, Aurora, Brutal. Anime has a painted landscape that turns from day to evening as you scroll. | It shows design range, and visitors can pick what is comfortable to read. |
| **Resume download** | The PDF is built in the visitor's own browser from the same content the site shows. It is laid out so that the software companies use to read resumes can parse it: one column, selectable text, standard section names. | Never out of date, and no server work. |
| **Hobbies** | Home's hobbies section shows a wall of artwork and the most-watched clips, with buttons to two pages. **Gallery**: every artwork in a masonry wall, filterable by medium, with a full-screen viewer. **Gaming**: every video and short, newest or most watched, refreshed from YouTube daily. Both load as you scroll, each picture rising into place and fading in as it arrives. | It shows the person behind the work, and stays current by itself. |
| **Recommendations** | Eight LinkedIn recommendations, chosen in the admin, in a carousel: the card in front sits on the left, lit, with each writer's LinkedIn picture and a link to their profile; the row can be swiped, dragged and flung with a mouse, with arrows at the screen edges; a long one opens in full in a popup that scrolls on its own. A button leads to all of them on LinkedIn. | What colleagues say is the strongest proof. |
| **Contact and comfort** | A contact form that catches robots, limits floods and alerts the owner at once. Smooth scrolling and page transitions. Layouts made for phones, a reduced-motion mode, keyboard focus outlines. A copy of the content is built into the site in case the content file fails. | Everyone can use it on any device, and it fails gently. |

| | On a computer | On a phone |
| --- | --- | --- |
| Where the shape is | One big shape behind the whole page | A framed shape inside each section, like a picture |
| Dots | 7,200 | 3,000 |
| What is drawn | The one shape, changing as you scroll | Only the frame on screen; the others show a still image until you reach them |

The particle engine is written for this site (about 25 KB, on WebGL 1, so older phones can run it too). It draws only while something moves, and idle motion runs at 30 frames a second. On phones it draws only the frame on screen and stops when nothing changes. Tested on a phone slowed down six times, each frame takes about half the time the previous engine needed.

### 2 · For curious visitors: SyncBot

SyncBot is the site's own AI assistant. It knows the portfolio, can search the web, and answers in a chat window. It runs on free allowances from several AI providers, so it costs nothing to run, and it shares them fairly between visitors.

```mermaid
flowchart LR
    A(("Closed:<br/>a mark in<br/>the corner")) --> B["Open:<br/>a chat panel<br/>over the page"] --> C["Expanded:<br/>full screen, with past<br/>conversations at the side"]
```

| Feature | What it does |
| --- | --- |
| **Live answers** | Words appear as the AI writes them. Lists, links, code, emails and phone numbers become real, tappable items. Maths is displayed properly, and the maths library loads only when needed. Every answer ends with two suggested follow-up questions. |
| **Picks the best free AI** | **Auto** (the default) sends each question to the model with the most allowance left that day, favouring better ones slightly. Visitors can choose a model instead; the others stand by in case it fails. A model that refuses is rested for a while. |
| **Knows the portfolio and the web** | It reads the same content file as the site. Simple questions (contact details, years of experience, "who are you?") are answered instantly without any AI. Questions that need fresh facts trigger a web search, with sources shown. |
| **Fair limits** | 20 questions a day per visitor, 5 of them with web search; a share per network; a ceiling per hour for the whole site. An invisible human check gives each device a signed pass. All counts live in one shared ledger, so a restart never resets anyone's allowance. |
| **Voice** | Ask by voice (the browser's speech recognition; the site says plainly that the browser's maker hears the audio) and have answers read aloud. |
| **Open about limits** | Every answer shows questions left today, each model's remaining answers and when they reset. A health check reports availability. |

### 3 · For the owner: analytics and the admin

The site counts its own visitors. Nothing is sent to an outside analytics company.

- **Recorded:** pages opened, sections seen, scroll depth, time on page, clicks (buttons, projects, links, socials, resume, art, videos), SyncBot questions and answers, looks chosen, filters, forms sent.
- **Measured:** the standard browser speed scores (Core Web Vitals), errors visitors hit, links followed to other sites.
- **Worked out:** visits (30 quiet minutes end one), entry and exit pages, paths, goals, how far each visitor got towards contact, new versus returning, where visitors came from, country to city, device, browser, screen and language.

The private admin at `/admin/` has four areas:

| Area | What the owner sees and does |
| --- | --- |
| **Overview** | Visitors per day or hour, top pages and case studies, goals, sources, places, devices, busiest times, site speed, errors, looks chosen, SyncBot topics, recent visits. |
| **Conversations** | Every SyncBot chat in full, with place, device, model and outcome. New chats appear at once. Any visit opens as a timeline of what the visitor did. |
| **Content** | A friendly editor for every part of the site: text boxes, switches, tags, and cards to open, reorder, copy or remove. Pictures upload by drag and drop, and the editor makes them ready in the browser (a full picture up to 2560 px and copies 480 and 1200 px wide, all WebP). It also chooses which 8 recommendations show on Home. Saves are checked, with the last 30 versions kept. **Sync live** publishes the content and its new pictures in one commit; **Refresh gaming** reloads the videos. If the site's file was changed outside the admin, it says so and offers that version, so nothing is undone by accident. |
| **Messages and upkeep** | The contact inbox, a test alert, **Refresh now** to total the numbers immediately, and how full each database is. |

Kept private: one account; a signed sign-in cookie that expires after an hour idle; a secret token on every form; five wrong passwords from one network lock sign-in for five minutes.

### 4 · Behind the scenes

A timer wakes the back office every minute and runs whatever is due:

| How often | Chore |
| --- | --- |
| Every 2 hours | Turn the raw visit records into the daily counts the dashboard shows. |
| Every day | Read the YouTube channel; publish a new video list when videos change (weekly for view counts). |
| Every 10 minutes | Retry any contact alert that failed. |
| Every hour | Clear uploaded pictures out of the database once the site serves them as files; drop uploads never used after 14 days. |
| As needed | Merge finished days into months; when storage is nearly full, remove the oldest raw month. Totals are always kept. |

---

## The big picture

The site has three parts. Most of what a visitor sees is prepared in advance, and a program runs only when something must be saved or SyncBot has to think.

| Part | Folder | In plain words |
| --- | --- | --- |
| **The shop window** | [`frontend/`](version_1.11/frontend) | Ready-made files: every page, picture and the content. A React app is turned into plain files by a build step. Nothing has to run to show a page. |
| **The back office** | [`worker/`](version_1.11/worker) | One small service that keeps no state of its own. It answers `/api/collect` (visit records), `/api/message` (contact form) and `/admin/`, and runs the minute timer. |
| **The guide** | [`syncbot-worker/`](version_1.11/syncbot-worker) | SyncBot's own service: visitor passes, the limits ledger, model routing, web search and streaming. |

Everything that must be remembered lives in small **SQLite** database files.

```mermaid
flowchart LR
    Visitor(["Visitor"])
    Owner(["Owner"])
    Shop["1 · Shop window<br/>ready-made pages and content"]
    Back["2 · Back office<br/>saves records and messages,<br/>runs the admin and chores"]
    Bot["3 · SyncBot<br/>answers questions"]
    DB[("Storage<br/>SQLite databases")]
    Git["Git repository<br/>history of every change"]
    AI["AI models and web search"]

    Visitor -->|opens pages| Shop
    Visitor -->|one bundle per visit| Back
    Visitor -->|asks| Bot
    Owner -->|admin| Back
    Back --> DB
    Back -.->|publishes content| Git
    Git -.->|rebuilds| Shop
    Bot --> AI
    Bot -.->|reads the profile| Shop
```

> **Think of it like a shop.** The window is dressed in advance, so passers-by can look without anyone serving them. A clerk in the back office writes down what happens and keeps the books. A guide at the door answers questions, phoning experts when needed. The window stays lit even when the back office is closed.

---

## Journeys: how things happen

### 1 · Opening a page

```mermaid
flowchart LR
    A["You open the site"] --> B["Ready-made files arrive<br/>kept by the browser for a year"] --> C["Content fills the page<br/>portfolio.json"] --> D["Particle shapes load<br/>once the words are readable"]
    C -.->|if the file fails| E["Copy built into the site"]
```

No program runs and no database is touched. This is why pages keep loading even if the back office is down.

### 2 · Recording a visit

```mermaid
sequenceDiagram
    participant P as Page (your browser)
    participant S as Back office
    participant D as Archive database
    P->>P: note each action, also saved on your device
    Note over P: send at 50 notes, after 60 s,<br/>or when you leave the tab
    P->>S: one bundle (POST /api/collect)
    S->>S: add arrival time, rough place and network, compress
    S->>D: store as ONE row (1–3 ms)
    S-->>P: stored (or retry later)
```

About one request per visit instead of one per click. The first bundle describes the device once, and every bundle says when this browser first saw the site, so new and returning visitors are told apart without any lookup.

### 3 · Totalling the numbers

Every two hours the raw bundles become the counts the dashboard shows, in small steps that never get in the visitors' way.

```mermaid
flowchart LR
    R[("Raw bundles<br/>one row each")] --> S["Steps, one a minute:<br/>group actions by visit,<br/>messages by chat"]
    S --> V[("Visit records")]
    S --> C[("Conversations")]
    S --> T[("Step totals")]
    T --> F["Fold:<br/>write each count once"] --> M[("Summaries<br/>counts per day")]
```

> **Like a cashier at closing time:** receipts go into a box all day. Every couple of hours they are sorted by customer and subtotalled on slips (the steps). At the end, the slips are added into the accounts book in one go (the fold). Each total is written once, however many receipts went into it.

Two days after a day ends, its counts merge into the month, so a year's overview reads a dozen rows instead of 365.

### 4 · The admin reading the numbers

The totals are already worked out, so each admin page reads only a few small rows. The overview is kept ready until the next run, so opening it again costs almost nothing. New SyncBot chats show the moment they happen.

### 5 · Publishing content

```mermaid
flowchart LR
    A["Owner saves<br/>30 versions kept"] --> B["Sync live"] --> C["One git commit<br/>data/portfolio.json<br/>+ new pictures"] --> D["Build starts<br/>about a minute"] --> E["New ready-made file"]
    E --> F["Site: next page load"]
    E --> G["SyncBot: within 5 minutes"]
```

Every change becomes a commit, so there is a full history and any change can be undone. The gaming list takes the same path after the daily YouTube refresh.

### 6 · A contact message

```mermaid
flowchart LR
    A["You send a message"] --> B{"Bot check:<br/>hidden field filled?"}
    B -->|yes| X["Thanked,<br/>nothing stored"]
    B -->|no| C{"Under 5 an hour<br/>from this network?"}
    C -->|yes| D["Saved; you see 'sent'"] --> E["Owner alerted in chat,<br/>retried if it fails"]
```

### 7 · A SyncBot question

```mermaid
flowchart LR
    A["Visitor pass<br/>invisible human check"] --> B{"Fast answer?<br/>contact, totals"}
    B -->|yes| Z["Answered instantly,<br/>no AI"]
    B -->|no| C["Route:<br/>needs the web?<br/>how hard?"] --> D{"Allowance left?"}
    D -->|yes| E["Web search<br/>if needed"] --> F["AI model with<br/>most room today"] --> G["Answer streams in,<br/>with limits left"]
```

The browser sends only the question, the recent chat and the web switch. The instructions for the AI are written on the server, so nobody can use SyncBot as a free gateway to the AI providers.

---

## Data: what is kept, and where

There are only three kinds of data:

| Kind | Where | Like… | What it is |
| --- | --- | --- | --- |
| **Content** | [`data/portfolio.json`](version_1.11/data/portfolio.json), [`data/gaming_videos.json`](version_1.11/data/gaming_videos.json) | the printed menu | Everything the site and SyncBot say. Edited in the admin, published through git. |
| **Raw history** | archive databases 1–9 | a box of receipts | Every bundle the browsers sent, one table per month, never changed. Totals can always be rebuilt from it. |
| **Summaries** | the main database | the accounts book | Counts per day and month. A few MB a year, however busy the site gets. |

```mermaid
flowchart LR
    A["A visit happens<br/>(seconds)"] --> B["Stored raw<br/>(within a minute)"] --> C["Totalled<br/>(every 2 hours)"] --> D["Merged into the month<br/>(2 days later)"] --> E["Old raw month removed<br/>only when storage is nearly full;<br/>totals stay forever"]
```

- **Unique visitors without a visitor list.** Small groups keep an exact set of short codes. Large ones switch to a fixed-size estimate (a HyperLogLog sketch, about 1.6% error). Sketches combine, so a year comes from twelve monthly ones.
- **Pictures, light.** Pictures uploaded in the admin become files of the site under `/media/`, with their size in the name (the page reserves their space before they load) and smaller copies beside them. Lists and pages load the 480 or 1200 px copy; only the full-screen viewer and downloads use the full picture.
- **Places, cheaply.** Region, city, postal code, coordinates, time zone and network are stored as one row each per day, however many different places there are.
- **Finished months never change,** so each needs backing up only once.

Exact formats (the content schema, the visit bundle, every table) are in the *Technical detail* panels of [`docs/architecture.html`](version_1.11/docs/architecture.html) and in [`version_1.11/README.md`](version_1.11/README.md).

---

## Safety nets

Tested by rebuilding three years of test data (124,000 visits) from the raw history: every number matched an independent calculation within 0.16%.

| What could go wrong | What happens |
| --- | --- |
| The same bundle counted twice | Can't happen. Each step saves its work and moves its bookmark in one transaction, and is cancelled if the bookmark moved meanwhile. |
| A step stops half way | What it wrote is labelled with its step number and ignored unless the step finished. |
| A step runs out of time | The next try reads half as much. A bundle that fails four times is skipped and counted. |
| Too much work in one day | Totalling has a daily write budget; leftovers wait for the next day. |
| The same action sent twice | Each visit remembers its last 128 actions and counts a repeat once. |
| The back office is down | Pages and content still load. Visit notes wait in the browser. Only the contact form shows an error. |
| The content file won't load | The site and SyncBot use their built-in copies. |
| Storage fills up | The month carries on in the next archive. At about 90% overall, the oldest raw month goes (backed-up months first). Totals are never removed. |
| An AI provider fails | That model is rested and the next one answers; web search falls back to free sources. |
| A slow or old phone | Fewer dots, only the frame on screen, no drawing when nothing moves. The design is the same on every phone. |

---

## Running it

### The site, on your computer

Needs [Node.js](https://nodejs.org) 20.19 or newer (or 22.12+).

```bash
cd version_1.11/frontend
npm ci
npm run dev        # opens on http://localhost:3050
npm run build      # type-checks and builds the ready-made files into dist/
```

The site runs on its own. Its content comes from [`version_1.11/data/`](version_1.11/data). The back office and SyncBot need deployment settings and credentials, which are deliberately kept outside this repository. Without them, analytics, the contact form and SyncBot are simply unavailable locally.

### On your own server

Nothing depends on a particular hosting company:

| Part | On one machine |
| --- | --- |
| Ready-made files | Nginx or Caddy serving `frontend/dist`, optionally behind a CDN |
| Back office | One Node.js process; `/api/*` and `/admin/` passed to it |
| Databases | SQLite files on local disk; no database server |
| Minute timer | A cron entry or an in-process timer |
| SyncBot | A second process; its ledger in one SQLite file |
| Publishing | A git hook or CI job that rebuilds after a push |
| Backups | Copy the SQLite files |

A machine with 1 vCPU and 1 GB of memory runs out of disk long before it runs out of CPU or memory. The archive grows by about 1.4 KB per visit.

### Repository layout (latest version)

```
version_1.11/
├── frontend/         the site: React + TypeScript + Vite (uploaded pictures in public/media/)
├── worker/           the back office: API, admin, totalling, chores (TypeScript)
├── syncbot-worker/   SyncBot, the AI assistant
├── data/             portfolio.json + gaming_videos.json: the site's content
├── docs/             architecture.html: the illustrated guide
├── resume/           the printable resume (HTML source and PDF)
├── social/           cover images for social profiles
└── README.md         developer notes: tracking vocabulary, databases, SyncBot models
```

---

## Why it is built this way

| Choice | Instead of | Why |
| --- | --- | --- |
| Ready-made pages and content | Pages built on each request | Cost nothing to serve, and nothing can slow them down. |
| Bundle visit notes in the browser | One request per click | About one request per visit. |
| Save now, total later | Working things out while the visitor waits | Saving is one quick write; the thinking happens in bulk. |
| Write each total once per run | Updating counters on every action | Cost per visit falls as traffic rises. |
| Estimate unique visitors | Keeping a list of every visitor | Fixed size, about 1.6% error, combinable over any period. |
| One table per month, SQLite files | One big database server | No server to run, cheap backups, old months leave in one step. |
| Keep the raw history | Keeping only totals | A rule change or bug fix never loses the past. |
| Content through git | Content served from a database | Full history, easy undo, and content loads even if the back office is down. |
| Simple pattern rules to route SyncBot | An extra AI call per question | A second call would halve the free daily allowance. |
| A small particle engine of its own | A general 3D library | About 25 KB instead of over 500 KB, and it runs on older phones. |

---

## Glossary

| Word | In plain English |
| --- | --- |
| **API** | An address for programs rather than people; the site's code sends data there in the background. |
| **Batch / bundle** | Many small notes sent together in one go. |
| **Build** | Turning source code into the small, fast files a browser downloads. |
| **CDN** | Servers around the world that keep copies of the site's files close to visitors. |
| **Core Web Vitals** | Standard scores for how fast a page appears, how steady it is, and how quickly it reacts. |
| **Fold** | Adding all the step subtotals into the summaries, writing each count once. |
| **Git, commit, push** | Git keeps the history of every change; a commit is one saved change; a push sends it to the shared copy. |
| **HyperLogLog** | A small, fixed-size summary that estimates how many different visitors there were. |
| **Model (LLM)** | The AI that writes SyncBot's answers. |
| **SQLite** | A database kept in a single file, with no separate server. |
| **Static (ready-made) file** | A file served exactly as it is, like a printed page. |
| **Streaming** | Sending an answer piece by piece as it is written. |
| **Token** | A piece of a word; AI providers measure use in tokens. |
| **Visit** | One stretch of browsing; 30 minutes without any action ends it. |
| **WebGL** | The browser's way to draw with the device's graphics chip. |
| **Webhook** | An automatic message from one service to another, here a chat alert for a new contact message. |

---

## License

[MIT](LICENSE).
