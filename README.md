# PulseRoom

**PulseRoom** is a self-hosted, real-time **Listen & Watch Together** web application built with **Express**, **Socket.IO**, **PostgreSQL** (Neon Postgres in production / embedded PGlite locally), and **React + Vite + Tailwind CSS**. Groups create invite-only rooms controlled by their creator, synchronize YouTube, Spotify, direct media URLs, uploaded videos, local files, or Telegram channel movies down to the millisecond, follow live-translated synced lyrics (with Hinglish support), chat with threaded replies, lyric verse tags, and animated reactions, customize bidirectional per-user nicknames, and track listening analytics & milestones together — engineered to run on free-tier infrastructure (**Render Free Web Service + Neon Free Postgres**).

---

## Documentation Index

| Document | Description |
| --- | --- |
| **[README.md](./README.md)** | Overview, tech stack, folder structure, local setup, environment variables, and Render + Neon deployment guide. |
| **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)** | Deep dive into internal mechanics: Invite-only room visibility & RBAC, NTP clock sync & drift correction, Auto-Pause state machine, Autoplay engine, Telegram & Media streaming/remux pipeline, Lyrics translation & Hinglish cascade, Per-pair Nicknames, Listening Stats & Milestones, Database schema (all 12 migrations), and Security architecture. |
| **[docs/API_AND_EVENTS.md](./docs/API_AND_EVENTS.md)** | Complete reference for all REST endpoints (`/api/*`, `/health`) and all Socket.IO client/server events with payloads, permissions, and rate limits. |
| **[docs/FEATURES.md](./docs/FEATURES.md)** | End-to-end functional walkthrough of every user-facing feature across Lobby, Invite-Only Room Management (Rename, Invite/Revoke, Kick), Stage & Media Sources, Queue, Chat & Reactions, Lyrics, Autoplay, Nicknames, Stats & Milestones, PWA install, and Admin Console. |

---

## Core Capabilities

- **Invite-Only Rooms, Scoped Visibility & Room Management**:
  - Rooms require **no passwords** and operate strictly on an **invite basis controlled by the room creator (host)** (plus global administrators).
  - **Admins** see and can enter all rooms; **everyone else** only sees rooms they **created**, **were invited to**, or **have joined** — enforced consistently across the Lobby, Online Members directory, stats filters, and media/queue routes.
  - Creators and admins can **rename rooms** live (from Lobby or Live Room), **invite users** and **revoke pending invites**, and **kick both online and previously joined offline members** (immediately removing them from the room, stripping their access/visibility, and blocking re-entry unless re-invited).
- **Millisecond-Level Synchronized Playback**: Official YouTube IFrame Player API and HTML5 `<video>`/`<audio>` sync engine backed by NTP-style client clock offset estimation (`sync:ping` / `sync:pong`), shared playback speed (`0.25x`–`5x`), and a 3-tier drift correction loop (`< 0.3s` ignore, `0.3s–2.0s` gentle `0.95x`/`1.05x` rate nudge, `> 2.0s` hard seek).
- **Multi-Source Music & Movie Streaming**:
  - **YouTube & Spotify**: YouTube videos/playlists, YouTube search, Spotify tracks/albums/playlists matched to YouTube, and pasted bulk track lists.
  - **Direct Media, Uploads & Local File Sync**: Stream direct MP4/WebM/audio URLs (with server-side range caching), upload files up to `1 GB` (auto-remuxing MKV/HEVC/DDP 5.1 into browser-ready H.264/AAC MP4), or use **Local File Sync** to play matching local video files in lockstep without uploading.
  - **Telegram Channel Movie Sync**: Optional GramJS MTProto integration streaming up to `2 GB` movies from a private Telegram channel with multi-session parallel download lanes, pause/resume/cancel controls, and automatic browser compatibility remuxing.
- **Audio, Video & Synced Lyrics Stage**: Switch between **Audio**, **Video**, and **Lyrics** modes (plus an expanded cinema view). Synced LRC lyrics highlight live, auto-scroll, group into taggable verses, and support **20 language modes** including **Hinglish** (Roman Hindi) and **Auto (Eng / Hindi / Hinglish)**.
- **Smart Auto-Pause & Auto-Resume**: Automatically pauses rooms when empty or when nobody has unlocked browser audio, and seamlessly auto-resumes when the first listener joins audio (never overriding an explicit manual pause).
- **Intelligent Autoplay & Cross-Room Queueing**: Parallel multi-query taste profiling combining room history, currently playing track, online members' likes, mood hints, blocked artists, and dislikes (`Similar`, `Discovery`, and `Familiar` modes) with a 3-track `Up Next` lookahead. Authorized members can also send tracks to other accessible rooms' queues.
- **Real-Time Room Chat, Bundled Vector Emojis & Personalised Reactions**: Persistent paginated chat with threaded replies, editing (`(edited)`), deletion, **Lyric Verse Tagging** cards, 110+ bundled Twemoji vector SVGs (consistent across all operating systems), and personalised animated reactions (*I Love You*, *Us*, *Relatable*, *Dikho Seekho Kuch*, *Aap*, *Tu*, *Kya Baat*, *Dil Se*).
- **Bidirectional Per-Pair Nicknames**: Any user pair `(viewer, target)` can hold a custom display name editable by **both** users, synced live across Lobby, Room People, Chat, Queue, History, and Invites.
- **Presence, Statuses, Invites & Join Requests**: Discord-style availability (`Online`, `Idle`, `Do Not Disturb`, `Invisible`), custom status text, room activity privacy toggle, direct creator/admin room invitations, and host/admin-approved join requests.
- **Listening Analytics, All-Time Room History & Song Milestones**: Server-authoritative 5-second sampler tracks solo vs. together listening time, co-listening buddies, top songs/artists/rooms, streaks, automatic **User & Room Milestones** (1st, 10th, 25th, 50th, 100th, ...), and admin-toggleable permanent per-room all-time song history.
- **Installable PWA & Admin Console**: Progressive Web App install support (`vite-plugin-pwa`), closed admin-managed accounts with `bcryptjs`, Postgres-backed sessions, CSRF protection, instant session/socket revocation, and live room/presence administration.

---

## High-Level System Architecture

```mermaid
flowchart LR
  subgraph Client["Browser Client (React 19 + Vite + Tailwind + PWA)"]
    UI["Views: Lobby · Room · Stats · Admin"]
    Player["YouTube IFrame + HTML5 Media Sync Player"]
    Clock["NTP Clock Sync Hook"]
    NickCtx["Nickname Context"]
    SockC["Socket.IO Client"]
    ApiC["Fetch API Client (CSRF + Cookies)"]
  end

  subgraph Server["Single Node.js Service (server.ts)"]
    Express["Express + Helmet + Adaptive Session"]
    Routes["REST Routes (/api/* + /health)"]
    SIO["Socket.IO Server (Auth Handshake)"]
    RM["RoomManager (In-Memory Live State + Scoped Access)"]
    AP["AutoplayService"]
    Media["Media Store · Remux · External Cache · Telegram MTProto"]
    Stats["ListeningStatsService (5s Sampler + Milestones)"]
    Prov["Music & Lyrics Providers"]
  end

  subgraph External["External APIs & Sources"]
    YTS["YouTube (youtube-sr / oEmbed / optional Data API)"]
    Spot["Spotify Public oEmbed / Embed"]
    TG["Telegram Private Channel (Optional MTProto)"]
    LRC["LRCLIB Synced Lyrics"]
    Trans["Translation Cascade (Mozhi → MyMemory → Google GTX)"]
  end

  subgraph Storage["PostgreSQL & Media Disk"]
    PG["Neon Postgres (Prod) / PGlite (Local)"]
    Disk["Uploaded / Cached Media Storage"]
  end

  ApiC -->|HTTP + Cookie + X-Requested-With| Express
  SockC <-->|WebSocket / Polling| SIO
  Clock <-->|sync:ping / ack| SIO
  Express --> Routes
  Routes --> RM
  Routes --> Prov
  Routes --> Media
  SIO --> RM
  SIO --> AP
  AP --> Prov
  Stats --> RM
  RM --> PG
  Stats --> PG
  Prov --> PG
  Media --> PG
  Media --> Disk
  Media --> TG
  Prov --> YTS
  Prov --> Spot
  Prov --> LRC
  Prov --> Trans
```

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, `vite-plugin-pwa`, Tailwind CSS v4, Lucide Icons, Motion (`motion/react`), Socket.IO Client, Bundled Twemoji SVGs (`@twemoji/svg`) |
| **Backend** | Node.js (ESM + `tsx`), Express 4, Socket.IO 4, Zod 4, Helmet 8, `express-session`, `express-rate-limit`, `bcryptjs`, GramJS (`telegram`) |
| **Database** | PostgreSQL via `pg` (`Pool` max 5, Neon auto-suspend retry) + `connect-pg-simple`; automatic local fallback to embedded `@electric-sql/pglite` |
| **Media & Lyrics** | Official YouTube IFrame Player API, HTML5 Range-Streamed Video/Audio, FFmpeg auto-remuxing (H.264/AAC), `youtube-sr`, YouTube oEmbed, optional YouTube Data API v3, Spotify public oEmbed/embed, LRCLIB, Mozhi / MyMemory / Google GTX translation cascade, offline Devanagari-to-Hinglish transliterator |
| **Testing** | Node built-in test runner (`node:test` via `tsx --test`), 29 unit test suites covering domain logic, permissions, parsers, sync, and media pipelines |

---

## Folder Structure

```text
.
├── docs/
│   ├── ARCHITECTURE.md               # Deep technical architecture, algorithms, schema & security
│   ├── API_AND_EVENTS.md             # Full REST API & Socket.IO protocol reference
│   └── FEATURES.md                   # Complete user-facing & functional guide
├── migrations/                       # Ordered idempotent SQL migrations (auto-run on boot)
│   ├── 001_initial_schema.sql        # user_sessions, users, rooms, room_members, queue_items, play_history, chat_messages
│   ├── 002_lookup_cache.sql          # lookup_cache (TTL cache for YouTube, Spotify, lyrics & translations)
│   ├── 003_chat_replies.sql          # Threaded reply columns on chat_messages
│   ├── 004_autoplay.sql              # autoplay_json configuration column on rooms
│   ├── 005_invites_and_likes.sql     # room_invites & track_likes tables
│   ├── 006_listening_stats.sql       # listening_daily_stats, listening_together_daily, listening_track_events
│   ├── 007_chat_lyric_tags.sql       # lyric_tag_json column on chat_messages
│   ├── 008_chat_message_edits.sql    # edited_at column on chat_messages
│   ├── 009_user_nicknames.sql        # user_nicknames bidirectional per-pair table
│   ├── 010_all_time_history_and_milestones.sql # room_all_time_history & song_milestones tables
│   ├── 011_uploaded_media.sql        # uploaded_media metadata table
│   └── 012_telegram_channel_videos.sql # telegram_channel_videos catalog table
├── public/
│   ├── emojis/                       # Bundled Twemoji SVG assets for cross-OS emoji rendering
│   ├── favicon.svg                   # Custom PulseRoom SVG favicon
│   └── favicon.jpg                   # Raster favicon / apple-touch-icon
├── src/
│   ├── shared/                       # Pure, isomorphic domain logic (unit-tested with node:test)
│   │   ├── types.ts                  # Shared TypeScript interfaces across client & server
│   │   ├── sync.ts                   # NTP clock offset, expected position, playback speed, drift correction
│   │   ├── autoPause.ts              # Auto-pause & auto-resume state evaluation
│   │   ├── autoplay.ts               # Taste profile, mood lexicon, query planner, candidate scoring & dedup
│   │   ├── lyrics.ts                 # LRC/plain parser, verse grouper, language detection, Hinglish transliterator
│   │   ├── nicknames.ts              # Pair validation, authorization & display name resolution
│   │   ├── queueOrder.ts             # Reordering, manual-before-autoplay insertion, history replay normalization
│   │   ├── chatActions.ts            # Chat edit/delete permissions & validation
│   │   ├── likesAndInvites.ts        # Like aggregation & invite eligibility (including re-inviting kicked users)
│   │   ├── listeningStats.ts         # Timeframe windows, streak calculation, timeline filling, buddy pairs
│   │   ├── milestones.ts             # Song milestone thresholds & formatting
│   │   ├── playerViewMode.ts         # Audio/Video/Lyrics view mode persistence
│   │   ├── backgroundPlayback.ts     # Background tab & mobile audio recovery logic
│   │   ├── bufferHealth.ts           # Media buffer health & stall diagnostics
│   │   ├── directMedia.ts            # Direct video/audio URL parsing & validation
│   │   ├── mediaQuality.ts           # Quality preference sanitization & YouTube quality mapping
│   │   ├── uploadedMedia.ts          # Upload validation, magic bytes, HTTP byte ranges & local-sync matching
│   │   ├── externalMediaProxy.ts     # SSRF-safe external media caching & proxy rules
│   │   ├── mediaRemuxPlan.ts         # MKV/HEVC/audio-codec browser remux planning
│   │   ├── h264Compat.ts             # H.264/AAC browser compatibility checks
│   │   ├── telegramCatalog.ts        # Telegram channel message scanning & deduplication
│   │   ├── telegramTransfer.ts       # Multi-session chunk planning, transfer gates, speed & error helpers
│   │   ├── presence.ts               # Room listener status labels & sorting
│   │   ├── userStatus.ts             # Availability, custom status, join request approval (host/admin)
│   │   ├── notificationSound.ts      # Notification audio trigger rules
│   │   ├── validation.ts             # Username, room name (2–60 chars), emoji & personalised reaction validation
│   │   └── *.test.ts                 # 25 shared unit test suites
│   ├── server/
│   │   ├── config.ts                 # Env var parsing, DATABASE_URL sanitizer & operational/media caps
│   │   ├── db.ts                     # pg.Pool (max 5, SSL, retry) + PGlite fallback + migration runner
│   │   ├── sessionStore.ts           # Postgres session store (connect-pg-simple / SQL PGlite store)
│   │   ├── auth.ts                   # bcryptjs, env admin seeding, CSRF verification, requireAuth/requireAdmin
│   │   ├── permissions.ts            # Invite-only room visibility, join/invite/rename/kick & queue RBAC
│   │   ├── roomManager.ts            # Live in-memory room state, scoped visibility, offline member tracking & DB sync
│   │   ├── socket.ts                 # Socket.IO server, session handshake, NTP sync, all real-time handlers
│   │   ├── autoplayService.ts        # Pooled multi-query YouTube search & diverse Autoplay picker
│   │   ├── statsService.ts           # 5s server-authoritative listening stats sampler, milestones & all-time history
│   │   ├── uploadedMediaStore.ts     # Disk storage, quota pruning & metadata for uploaded/remuxed media
│   │   ├── externalMediaCache.ts     # Parallel range pre-fetcher & cache for external media URLs
│   │   ├── mediaRemux.ts             # FFmpeg container remux / transcode pipeline
│   │   ├── h264CompatStream.ts       # On-the-fly H.264/AAC compatibility stream handler
│   │   ├── telegramChannelService.ts # GramJS MTProto channel scanner & parallel movie downloader
│   │   ├── fastPromisedNetSocket.ts  # High-throughput MTProto socket adapter
│   │   ├── logger.ts                 # Structured JSON logger
│   │   ├── providers/                # YouTube, Spotify & LRCLIB/translation providers + Postgres TTL cache
│   │   └── routes/
│   │       ├── authRoutes.ts         # /api/auth/* (setup-status, setup-admin, login, logout, me, username)
│   │       ├── adminRoutes.ts        # /api/admin/* (CRUD users, reset password, disable, rename, room all-time history)
│   │       ├── roomRoutes.ts         # /api/rooms/* (scoped list, create, rename, delete, tracks, invites, revoke, chat)
│   │       ├── inviteRoutes.ts       # /api/invites/* (pending invites, accept/decline)
│   │       ├── musicRoutes.ts        # /api/music/* (YouTube search, lyrics + translation, audio stream proxy)
│   │       ├── mediaRoutes.ts        # /api/media/* (uploads, local-sync, external cache/stream, Telegram import/controls)
│   │       ├── statsRoutes.ts        # /api/stats/* (analytics, milestones, all-time room history)
│   │       └── nicknameRoutes.ts     # /api/nicknames (per-pair editable nicknames)
│   ├── contexts/
│   │   └── NicknameContext.tsx       # Client-side nickname map, live socket sync & name resolver
│   ├── hooks/
│   │   ├── useClockSync.ts           # Periodic NTP sync sampling hook
│   │   └── useTheme.ts               # Light/dark theme state
│   ├── lib/
│   │   ├── api.ts                    # Typed fetch wrapper with credentials & X-Requested-With CSRF header
│   │   ├── socket.ts                 # Socket.IO client singleton with exponential backoff
│   │   └── sound.ts                  # Web Audio API notification chimes
│   ├── components/                   # 31 modular React components (RoomView, LobbyView, RenameRoomModal, etc.)
│   ├── App.tsx                       # Root application shell, routing, socket lifecycle & global banners
│   ├── index.css                     # Tailwind v4 global stylesheet, theme tokens & reaction animations
│   └── main.tsx                      # React entrypoint & PWA service worker registration
├── server.ts                         # Single-service Express + Socket.IO + Vite/dist HTTP server & SIGTERM handler
├── render.yaml                       # Render Blueprint deployment configuration
├── .env.example                      # Environment variable template
├── index.html                        # HTML entry point & PWA/favicon links
└── package.json                      # Scripts & dependencies
```

---

## Local Development

### Prerequisites
- **Node.js 20+**
- **npm** (or bun)
- Optional: **FFmpeg** on `PATH` if testing automatic MKV/HEVC/DDP 5.1 remuxing for uploaded or Telegram movies.

### Quick Start
```bash
git clone <your-repo-url>
cd pulseroom
npm install
cp .env.example .env
npm run dev
```
Open `http://localhost:3000`.

- **Zero-config local database**: Leave `DATABASE_URL` empty in `.env` and PulseRoom automatically boots embedded PostgreSQL (`@electric-sql/pglite`) stored in `.data/pglite`, executing the exact same SQL migrations and queries as production.
- **First-run Admin setup**: If `ADMIN_USERNAME` and `ADMIN_PASSWORD` are unset on a fresh database, PulseRoom displays a one-time **Initial Admin Setup** screen that locks permanently as soon as the first admin account is created.

### Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Runs `server.ts` with `tsx`, mounting Vite middleware alongside Express + Socket.IO on port `3000`. |
| `npm run build` | Bundles the production React SPA + PWA service worker into `dist/`. |
| `npm start` | Starts `server.ts` (`NODE_ENV=production` serves prebuilt `dist/` statically when present). |
| `npm run lint` | Runs TypeScript type-checking (`tsc --noEmit`). |
| `npm test` | Runs all 29 `node:test` suites across shared domain logic, permissions, config, media, and parsers. |
| `npm run clean` | Removes `dist/` and compiled artifacts. |

---

## Environment Variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | HTTP port (`server.ts` binds to `0.0.0.0`). Injected automatically by Render. |
| `NODE_ENV` | Prod | `development` | Set to `production` to serve static `dist/` and enable production behaviors. |
| `DATABASE_URL` | Prod | *(empty -> PGlite)* | Pooled Neon/PostgreSQL connection string. Automatically strips accidental `psql '...'` or `DATABASE_URL=` wrappers and enables SSL for remote hosts. |
| `SESSION_SECRET` | Prod | Ephemeral random hex | Secret for signing `pulseroom.sid` cookies. Use `openssl rand -hex 32` in production. |
| `ADMIN_USERNAME` | Optional | *(empty)* | Auto-seeds (or restores) the initial Admin account on startup when paired with `ADMIN_PASSWORD`. |
| `ADMIN_PASSWORD` | Optional | *(empty)* | Initial password for `ADMIN_USERNAME`. |
| `YOUTUBE_API_KEY` | Optional | *(empty)* | Optional free YouTube Data API v3 key for extra metadata resilience; app runs completely keyless without it. |
| `MYMEMORY_EMAIL` | Optional | *(empty)* | Optional contact email passed to MyMemory translation API (`de` param) to raise free daily word quota. |
| `PGLITE_DATA_DIR` | Optional | `.data/pglite` | Custom directory for local embedded PGlite storage. |
| `UPLOAD_DIR` | Optional | `.data/uploads` | Directory for uploaded and remuxed room media files. |
| `MAX_ROOMS` | Optional | `50` | Maximum concurrent persisted rooms. |
| `MAX_USERS_PER_ROOM` | Optional | `30` | Maximum simultaneous listeners per room. |
| `MAX_PLAYLIST_IMPORT` | Optional | `100` | Maximum tracks imported in a single playlist or batch paste. |
| `CHAT_PAGE_SIZE` | Optional | `100` | Chat messages loaded per page. |
| `MAX_UPLOAD_MB` | Optional | `1024` | Max single uploaded file size in MB. |
| `MAX_UPLOAD_STORAGE_MB` | Optional | `3072` | Total disk storage cap for uploaded media before LRU pruning. |
| `MAX_EXTERNAL_CACHE_MB` | Optional | `3072` | Total disk cache cap for warmed external media URLs. |
| `EXTERNAL_CACHE_CONCURRENCY` | Optional | `16` | Parallel range-fetch workers for warming external direct media URLs (`4–24`). |
| `TELEGRAM_API_ID` | Optional | *(empty)* | Telegram MTProto API ID from `my.telegram.org` (enables Telegram movie channel streaming). |
| `TELEGRAM_API_HASH` | Optional | *(empty)* | Telegram MTProto API Hash from `my.telegram.org`. |
| `TELEGRAM_BOT_TOKEN` | Optional | *(empty)* | Bot token from `@BotFather` (add bot as Admin to your private movie channel). |
| `TELEGRAM_CHANNEL_ID` | Optional | *(empty)* | Private Telegram channel ID (e.g. `-1001234567890`). |
| `TELEGRAM_EXTRA_BOT_TOKENS` | Optional | *(empty)* | Comma-separated additional helper bot tokens (channel Admins) for higher parallel throughput. |
| `TELEGRAM_WORKER_SESSIONS` | Optional | `4` | Independent MTProto worker sessions (`1–8`). |
| `TELEGRAM_PARALLEL_SENDERS` | Optional | `10` | Max concurrent MTProto senders (`<= 16`). |
| `TELEGRAM_PIPELINE_DEPTH` | Optional | `3` | Pipelined 1 MB chunks per worker socket (`<= 6`). |

---

## Free Production Deployment (Neon Postgres + Render)

### 1. Provision Neon Postgres (Free Tier)
1. Create a free project at [neon.tech](https://neon.tech) in a region close to your Render service.
2. Open **Connection Details**, toggle **Pooled connection** (hostname contains `-pooler`), and copy the URI (`postgresql://...?sslmode=require`).
3. SQL migrations in `migrations/` (`001`–`012`) run automatically on startup and are recorded in `schema_migrations`. `pg.Pool` is capped at `max: 5` with exponential retry backoff for Neon's free-tier auto-suspend wakeups.

### 2. Deploy on Render (Free Web Service)
1. Connect your GitHub repository via **New + -> Web Service** (or use the included `render.yaml` Blueprint).
2. Set:
   - **Runtime**: `Node` (Node 20+)
   - **Instance Type**: `Free`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/health`
3. Configure environment variables: `NODE_ENV=production`, `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD` (plus optional media/Telegram settings).
4. Sign in as Admin, open the **Admin** tab, and create user accounts for your group.

### 3. Optional Keep-Awake Pinger
Render's free tier spins down after ~15 minutes of inactivity. Point a free monitor (UptimeRobot, cron-job.org, Better Stack) at `GET https://<your-service>.onrender.com/health` every 10–14 minutes. `/health` responds immediately from memory without touching Postgres, keeping the web process warm while still allowing Neon to auto-suspend when idle.

---

## Known Limitations

- **Render Free Tier Cold Starts**: Without an external pinger, waking a sleeping service takes 20–50 seconds. PulseRoom displays a *"Server waking up, reconnecting..."* overlay with exponential backoff and restores rooms, queues, and playback timestamps from Postgres once online.
- **Spotify Matched via YouTube**: Spotify links are resolved via public oEmbed/embed metadata and matched to YouTube (`"artist - title"`). Matched tracks display a **"Playing via YouTube"** badge. If Spotify blocks embed scraping on a playlist, PulseRoom offers a **Track List** fallback tab for batch line matching.
- **Embed-Restricted YouTube Videos**: Playback uses the official YouTube IFrame Player API. Videos with embedding disabled (`error 101` / `150`) are skipped automatically with a room-wide toast notification.
- **Browser Autoplay Policies**: Modern desktop and mobile browsers block unmuted audio until a user gesture occurs. Every room shows a one-time **"Tap to join the music"** prompt to unlock audio and jump straight to the synchronized timestamp.
