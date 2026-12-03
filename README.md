# PulseRoom

**PulseRoom** is a self-hosted, real-time **Listen Together** web application built with **Express**, **Socket.IO**, **PostgreSQL** (Neon Postgres in production / embedded PGlite locally), and **React + Vite + Tailwind CSS**. Groups can create private or open listening rooms, queue YouTube and Spotify tracks, follow synced lyrics with automatic translation and Hinglish support, chat with threaded replies and lyric verse tags, set custom per-user nicknames, and track listening stats together — all engineered to run on free-tier infrastructure (**Render Free Web Service + Neon Free Postgres**).

---

## Documentation Index

| Document | Description |
| --- | --- |
| **[README.md](./README.md)** | Overview, tech stack, folder structure, local setup, environment variables, and Render + Neon deployment guide. |
| **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)** | Deep dive into internal mechanics: NTP clock sync & drift correction, Auto-Pause state machine, Autoplay recommendation engine, Lyrics translation & Hinglish cascade, Per-pair Nicknames, Cross-room queueing RBAC, Listening Stats sampler, Database schema (all 9 migrations), and Security architecture. |
| **[docs/API_AND_EVENTS.md](./docs/API_AND_EVENTS.md)** | Complete reference for all REST endpoints (`/api/*`, `/health`) and all Socket.IO client/server events with payloads, auth requirements, and rate limits. |
| **[docs/FEATURES.md](./docs/FEATURES.md)** | End-to-end functional walkthrough of every user-facing feature across Lobby, Room Stage, Queue, Chat, Lyrics, Autoplay, Nicknames, Stats, and Admin Console. |

---

## Core Capabilities

- **Millisecond-Level Synchronized Playback**: Official YouTube IFrame Player API backed by NTP-style client clock offset estimation (`sync:ping` / `sync:pong`) and a 3-tier drift correction loop (`< 0.3s` ignore, `0.3s–2.0s` gentle `0.95x`/`1.05x` playback-rate nudge, `> 2.0s` hard seek).
- **Audio, Video & Synced Lyrics Stage**: Switch freely between **Audio**, **Video**, and **Lyrics** modes. Synced LRC lyrics highlight live, auto-scroll, group into taggable verses, and support **20 language modes** including **Hinglish** (Roman Hindi) and **Auto (Eng / Hindi / Hinglish)** smart fallback.
- **Smart Auto-Pause & Auto-Resume**: Automatically pauses rooms when empty or when nobody has tapped **"Join the music"** to unlock browser audio, and seamlessly auto-resumes when the first listener joins audio (never overriding an explicit manual pause).
- **Multi-Source Music Queue & Cross-Room Queueing**: Queue YouTube videos/playlists, Spotify tracks/albums/playlists (matched to YouTube), search queries, or pasted bulk track lists. View **Now Playing** + up to 3 upcoming **Autoplay** tracks inside `Up Next`, reorder/replay history, or send tracks directly to **other accessible rooms' queues**.
- **Intelligent Autoplay Engine**: Parallel multi-query taste profiling combining room history, currently playing track, online members' likes, mood hints, blocked artists, and dislikes (`Similar`, `Discovery`, and `Familiar` modes) with strict artist diversity and duplicate-song suppression.
- **Real-Time Room Chat & Live Reactions**: Persistent room chat with threaded replies, message editing (`(edited)`), deletion, **Lyric Verse Tagging** cards, and throttled floating emoji reaction bursts.
- **Bidirectional Per-Pair Nicknames**: Any user pair `(viewer, target)` can hold a custom display name editable by **both** the viewer and the target user, synced live over Socket.IO across Lobby, Room People, Chat, Queue, History, and Invites.
- **Presence, Statuses, Invites & Join Requests**: Discord-style availability (`Online`, `Idle`, `Do Not Disturb`, `Invisible`), custom status text, room activity visibility toggle, direct room invitations, and host/DJ-approved join requests for password-protected rooms.
- **Server-Authoritative Listening Analytics**: Periodic 5-second server sampler tracks solo vs. together listening time, co-listening buddies, top songs/artists/rooms, streaks, and daily/weekly/monthly/all-time timelines.
- **Invite-Only Auth & Admin Console**: No public signup. Admin-managed accounts with `bcryptjs` hashing, Postgres-backed sessions (`connect-pg-simple` / PGlite), CSRF protection, instant session/socket revocation on disable/delete/password reset, and live room/online presence monitoring.

---

## High-Level System Architecture

```mermaid
flowchart LR
  subgraph Client["Browser Client (React 19 + Vite + Tailwind)"]
    UI["Views: Lobby · Room · Stats · Admin"]
    YT["YouTube IFrame Player API"]
    Clock["NTP Clock Sync Hook"]
    NickCtx["Nickname Context"]
    SockC["Socket.IO Client"]
    ApiC["Fetch API Client (CSRF + Cookies)"]
  end

  subgraph Server["Single Node.js Service (server.ts)"]
    Express["Express + Helmet + Adaptive Session"]
    Routes["REST Routes (/api/* + /health)"]
    SIO["Socket.IO Server (Auth Handshake)"]
    RM["RoomManager (In-Memory Live State)"]
    AP["AutoplayService"]
    Stats["ListeningStatsService (5s Sampler)"]
    Prov["Music & Lyrics Providers"]
  end

  subgraph External["Free External APIs (Keyless)"]
    YTS["YouTube (youtube-sr / oEmbed / optional Data API)"]
    Spot["Spotify Public oEmbed / Embed"]
    LRC["LRCLIB Synced Lyrics"]
    Trans["Translation Cascade (Mozhi → MyMemory → Google GTX)"]
  end

  subgraph Storage["PostgreSQL"]
    PG["Neon Postgres (Prod) / PGlite (Local)"]
  end

  ApiC -->|HTTP + Cookie + X-Requested-With| Express
  SockC <-->|WebSocket / Polling| SIO
  Clock <-->|sync:ping / ack| SIO
  Express --> Routes
  Routes --> RM
  Routes --> Prov
  SIO --> RM
  SIO --> AP
  AP --> Prov
  Stats --> RM
  RM --> PG
  Stats --> PG
  Prov --> PG
  Prov --> YTS
  Prov --> Spot
  Prov --> LRC
  Prov --> Trans
```

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide Icons, Motion (`motion/react`), Socket.IO Client |
| **Backend** | Node.js (ESM + `tsx`), Express 4, Socket.IO 4, Zod 4, Helmet 8, `express-session`, `express-rate-limit`, `bcryptjs` |
| **Database** | PostgreSQL via `pg` (`Pool` max 5, Neon auto-suspend retry) + `connect-pg-simple`; automatic local fallback to embedded `@electric-sql/pglite` |
| **Media & Lyrics** | Official YouTube IFrame Player API, `youtube-sr`, YouTube oEmbed, optional YouTube Data API v3, Spotify public oEmbed/embed, LRCLIB, Mozhi / MyMemory / Google GTX translation cascade, offline Devanagari-to-Hinglish transliterator |
| **Testing** | Node built-in test runner (`node:test` via `tsx --test`), 18 unit test suites covering pure domain logic & server security/parsers |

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
│   └── 009_user_nicknames.sql        # user_nicknames bidirectional per-pair table
├── public/
│   ├── favicon.svg                   # Custom PulseRoom SVG favicon
│   └── favicon.jpg                   # Raster favicon / apple-touch-icon
├── src/
│   ├── shared/                       # Pure, isomorphic domain logic (unit-tested with node:test)
│   │   ├── types.ts                  # Shared TypeScript interfaces across client & server
│   │   ├── sync.ts                   # NTP clock offset, expected position, drift correction, queue transitions
│   │   ├── autoPause.ts              # Auto-pause & auto-resume state evaluation
│   │   ├── autoplay.ts               # Taste profile, mood lexicon, query planner, candidate scoring & dedup
│   │   ├── lyrics.ts                 # LRC/plain parser, verse grouper, language detection, Hinglish transliterator, UTF-8 batching
│   │   ├── nicknames.ts              # Pair validation, authorization & display name resolution
│   │   ├── queueOrder.ts             # Reordering, manual-before-autoplay insertion, history replay normalization
│   │   ├── chatActions.ts            # Chat edit/delete permissions & validation
│   │   ├── likesAndInvites.ts        # Like aggregation & invite helper logic
│   │   ├── listeningStats.ts         # Timeframe windows, streak calculation, timeline filling, buddy pairs
│   │   ├── playerViewMode.ts         # Audio/Video/Lyrics view mode persistence
│   │   ├── presence.ts               # Room listener status labels & sorting
│   │   ├── userStatus.ts             # Availability, custom status & room activity visibility
│   │   ├── notificationSound.ts      # Notification audio trigger rules
│   │   ├── validation.ts             # Username & reaction emoji validation
│   │   └── *.test.ts                 # 14 shared unit test suites
│   ├── server/
│   │   ├── config.ts                 # Env var parsing, DATABASE_URL sanitizer & operational caps
│   │   ├── db.ts                     # pg.Pool (max 5, SSL, retry) + PGlite fallback + migration runner
│   │   ├── sessionStore.ts           # Postgres session store (connect-pg-simple / SQL PGlite store)
│   │   ├── auth.ts                   # bcryptjs, env admin seeding, CSRF verification, requireAuth/requireAdmin
│   │   ├── permissions.ts            # RBAC for playback, room management, role changes, kicks & cross-room queueing
│   │   ├── roomManager.ts            # Live in-memory room state + Postgres persistence + presence directory
│   │   ├── socket.ts                 # Socket.IO server, session handshake, NTP sync, all real-time handlers
│   │   ├── autoplayService.ts        # Pooled multi-query YouTube search & diverse Autoplay picker
│   │   ├── statsService.ts           # 5s server-authoritative listening stats sampler & analytics queries
│   │   ├── logger.ts                 # Structured JSON logger
│   │   ├── providers/
│   │   │   ├── index.ts              # Music input router & batch line resolver
│   │   │   ├── types.ts              # Provider contracts & ResolvedTrackMetadata
│   │   │   ├── parsers.ts            # SSRF-safe YouTube & Spotify URL allowlist parsers
│   │   │   ├── cache.ts              # Postgres TTL lookup cache helpers
│   │   │   ├── youtube.ts            # Keyless youtube-sr + oEmbed + optional YouTube Data API v3
│   │   │   ├── youtubeSearchParsers.ts # Search result normalization & thumbnail URL sanitizer
│   │   │   ├── spotify.ts            # Keyless Spotify oEmbed + embed scraper -> YouTube matcher
│   │   │   └── lyrics.ts             # LRCLIB lookup + 3-provider translation cascade + Hinglish engine
│   │   └── routes/
│   │       ├── authRoutes.ts         # /api/auth/* (setup-status, setup-admin, login, logout, me, username)
│   │       ├── adminRoutes.ts        # /api/admin/* (CRUD users, reset password, disable, rename)
│   │       ├── roomRoutes.ts         # /api/rooms/* (list, create, delete, tracks, batch-tracks, invites)
│   │       ├── inviteRoutes.ts       # /api/invites/* (pending invites, accept/decline)
│   │       ├── musicRoutes.ts        # /api/music/* (YouTube search, lyrics + translation)
│   │       ├── statsRoutes.ts        # /api/stats (timeframe & room-scoped listening analytics)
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
│   ├── components/                   # 24 modular React components (RoomView, LobbyView, QueuePanel, etc.)
│   ├── App.tsx                       # Root application shell, routing, socket lifecycle & global banners
│   ├── index.css                     # Tailwind v4 global stylesheet & theme tokens
│   └── main.tsx                      # React entrypoint
├── server.ts                         # Single-service Express + Socket.IO + Vite/dist HTTP server & SIGTERM handler
├── .env.example                      # Environment variable template
├── index.html                        # HTML entry point & favicon links
└── package.json                      # Scripts & dependencies
```

---

## Local Development

### Prerequisites
- **Node.js 20+**
- **npm** (or bun)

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
| `npm run build` | Bundles the production React SPA into `dist/`. |
| `npm start` | Starts `server.ts` (`NODE_ENV=production` serves prebuilt `dist/` statically when present). |
| `npm run lint` | Runs TypeScript type-checking (`tsc --noEmit`). |
| `npm test` | Runs all 18 `node:test` suites across shared domain logic, permissions, config, and parsers. |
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
| `PGLITE_DATA_DIR` | Optional | `.data/pglite` | Custom directory for local embedded PGlite storage (useful for isolated test runs). |
| `MAX_ROOMS` | Optional | `50` | Maximum concurrent persisted rooms. |
| `MAX_USERS_PER_ROOM` | Optional | `30` | Maximum simultaneous listeners per room. |
| `MAX_PLAYLIST_IMPORT` | Optional | `100` | Maximum tracks imported in a single playlist or batch paste. |
| `MAX_CHAT_MESSAGES` | Optional | `100` | Maximum retained chat messages per room. |

---

## Free Production Deployment (Neon Postgres + Render)

### 1. Provision Neon Postgres (Free Tier)
1. Create a free project at [neon.tech](https://neon.tech) in a region close to your Render service.
2. Open **Connection Details**, toggle **Pooled connection** (hostname contains `-pooler`), and copy the URI (`postgresql://...?sslmode=require`).
3. SQL migrations in `migrations/` run automatically on startup and are recorded in `schema_migrations`. `pg.Pool` is capped at `max: 5` with exponential retry backoff for Neon's free-tier auto-suspend wakeups.

### 2. Deploy on Render (Free Web Service)
1. Connect your GitHub repository via **New + -> Web Service**.
2. Set:
   - **Runtime**: `Node` (Node 20+)
   - **Instance Type**: `Free`
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/health`
3. Configure environment variables: `NODE_ENV=production`, `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD` (plus optional caps/keys).
4. Sign in as Admin, open the **Admin** tab, and create user accounts for your group.

### 3. Optional Keep-Awake Pinger
Render's free tier spins down after ~15 minutes of inactivity. Point a free monitor (UptimeRobot, cron-job.org, Better Stack) at `GET https://<your-service>.onrender.com/health` every 10–14 minutes. `/health` responds immediately from memory without touching Postgres, keeping the web process warm while still allowing Neon to auto-suspend when idle.

---

## Known Limitations

- **Render Free Tier Cold Starts**: Without an external pinger, waking a sleeping service takes 20–50 seconds. PulseRoom displays a *"Server waking up, reconnecting..."* overlay with exponential backoff and restores rooms, queues, and playback timestamps from Postgres once online.
- **Spotify Matched via YouTube**: Spotify links are resolved via public oEmbed/embed metadata and matched to YouTube (`"artist - title"`). Matched tracks display a **"Playing via YouTube"** badge. If Spotify blocks embed scraping on a playlist, PulseRoom offers a **Track List** fallback tab for batch line matching.
- **Embed-Restricted YouTube Videos**: Playback strictly uses the official YouTube IFrame Player API. Videos with embedding disabled (`error 101` / `150`) are skipped automatically with a room-wide toast notification.
- **Browser Autoplay Policies**: Modern desktop and mobile browsers block unmuted audio until a user gesture occurs. Every room shows a one-time **"Tap to join the music"** prompt to unlock audio and jump straight to the synchronized timestamp.
