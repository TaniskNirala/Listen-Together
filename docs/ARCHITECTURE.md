# PulseRoom — System Architecture & Internals

This document explains how every core subsystem of **PulseRoom** functions internally, how client and server stay synchronized, how state is persisted, and what security invariants are enforced.

---

## Table of Contents

1. [Process Model & Boot Lifecycle](#1-process-model--boot-lifecycle)
2. [Database Layer & Schema (9 Migrations)](#2-database-layer--schema-9-migrations)
3. [Real-Time Playback Sync & Drift Correction](#3-real-time-playback-sync--drift-correction)
4. [Smart Auto-Pause & Auto-Resume Engine](#4-smart-auto-pause--auto-resume-engine)
5. [Queue Management, Autoplay Lookahead & Recommendation Engine](#5-queue-management-autoplay-lookahead--recommendation-engine)
6. [Cross-Room Queueing & Permission Matrix (RBAC)](#6-cross-room-queueing--permission-matrix-rbac)
7. [Synced Lyrics, Multi-Provider Translation Cascade & Hinglish Engine](#7-synced-lyrics-multi-provider-translation-cascade--hinglish-engine)
8. [Per-Pair Bidirectional Nickname System](#8-per-pair-bidirectional-nickname-system)
9. [Presence, User Statuses, Direct Invites & Join Requests](#9-presence-user-statuses-direct-invites--join-requests)
10. [Server-Authoritative Listening Analytics Sampler](#10-server-authoritative-listening-analytics-sampler)
11. [Music Providers, SSRF Protection & Lookup Caching](#11-music-providers-ssrf-protection--lookup-caching)
12. [Authentication, Sessions, CSRF & Security Model](#12-authentication-sessions-csrf--security-model)

---

## 1. Process Model & Boot Lifecycle

PulseRoom runs as a **single Node.js HTTP server** (`server.ts`) that hosts:
- **Express REST API** (`/api/*` + `/health`)
- **Socket.IO WebSocket/Polling server** attached to the same `http.Server` and sharing the exact same Express session middleware
- **Frontend SPA**:
  - Production (`NODE_ENV=production` + built `dist/index.html`): serves static assets from `dist/` with SPA catch-all fallback
  - Development: mounts Vite in `middlewareMode: true` directly onto Express

### Startup Sequence (`bootstrap()` in `server.ts`)
1. `db.init()` initializes either a Neon/Postgres `pg.Pool` (`max: 5`) or local embedded `@electric-sql/pglite` (`.data/pglite`) and runs all unapplied SQL files in `migrations/` in lexical order.
2. `ensureEnvAdmin()` seeds or restores the admin user if `ADMIN_USERNAME` and `ADMIN_PASSWORD` are set.
3. `roomManager.loadAllFromDb()` hydrates existing rooms, queues, members, history, chat, likes, and autoplay configs into in-memory `RoomRuntime` objects.
4. Starts a 1-hour background interval (`pruneExpiredCache`) to remove expired entries from `lookup_cache`.
5. Starts `listeningStatsService.start()` (5-second playback sampling loop).
6. Configures `trust proxy`, `/health`, `helmet` CSP headers, adaptive HTTP/HTTPS session cookies, CSRF middleware, REST routers, and Socket.IO handlers.
7. Registers `SIGTERM` and `SIGINT` graceful shutdown handlers that flush pending listening stats, close Socket.IO & HTTP servers, close DB connections, and exit cleanly (with an 8-second safety timer).

---

## 2. Database Layer & Schema (9 Migrations)

### Dual-Mode PostgreSQL Abstraction (`src/server/db.ts`)
- **Remote Postgres (`DATABASE_URL` set)**: Uses `pg.Pool` (`max: 5`, `idleTimeoutMillis: 30_000`, `connectionTimeoutMillis: 15_000`). Automatically enables SSL for non-localhost hosts and retries transient Neon auto-suspend errors (`08000`, `08006`, `57P01`, `57P03`, `ECONNRESET`, *"endpoint is disabled"*, etc.) up to **3 attempts** with exponential backoff + jitter.
- **Local PGlite (`DATABASE_URL` empty)**: Runs real PostgreSQL inside Node via `@electric-sql/pglite` in `.data/pglite` (or `PGLITE_DATA_DIR`), sharing the exact same SQL dialect and migration files.

### Schema Overview

| Table | Introduced In | Purpose & Key Columns |
| --- | --- | --- |
| `schema_migrations` | `db.ts` | Tracks applied migration filenames (`filename` PK, `applied_at`). |
| `user_sessions` | `001` | Persistent Express sessions (`sid` PK, `sess` JSON, `expire`). |
| `users` | `001` | Accounts (`id`, `username`, `username_lower` UNIQUE, `password_hash`, `role` `admin\|user`, `disabled`). |
| `rooms` | `001`, `004` | Room metadata & persisted playback state (`code` UNIQUE, `name`, `password_hash`, `host_user_id`, `control_mode`, `repeat_mode`, `shuffle_enabled`, `current_track_json`, `is_playing`, `position_at_timestamp`, `server_timestamp`, `state_version`, `autoplay_json`). |
| `room_members` | `001` | Room membership & moderation (`(room_id, user_id)` PK, `role` `host\|dj\|listener`, `kicked`, `joined_at`). |
| `queue_items` | `001` | Ordered room queue (`id` PK, `room_id`, `position`, `track_json`, `added_by_user_id`, `added_by_username`). |
| `play_history` | `001` | Recently played tracks per room (`id`, `room_id`, `track_json`, `added_by_username`, `played_at`). |
| `chat_messages` | `001`, `003`, `007`, `008` | Room chat (`id` PK, `room_id`, `user_id`, `username`, `body`, `created_at`, `reply_to_id`, `reply_to_username`, `reply_to_body`, `lyric_tag_json`, `edited_at`). |
| `lookup_cache` | `002` | TTL cache for YouTube/Spotify lookups, LRCLIB lyrics, and translated lyrics (`cache_key` PK, `provider`, `payload_json`, `expires_at`). |
| `room_invites` | `005` | Direct user-to-room invites (`id`, `room_id`, `inviter_user_id`, `invitee_user_id`, `status`, UNIQUE `(room_id, invitee_user_id)`). |
| `track_likes` | `005` | Per-user song likes inside rooms (`(room_id, user_id, youtube_id)` UNIQUE, `title`, `artist`, `duration_sec`). |
| `listening_daily_stats` | `006` | Aggregated daily playback time per user & room (`(day_date, user_id, room_id)` PK, `listened_sec`, `together_sec`, `tracks_played`). |
| `listening_together_daily` | `006` | Co-listening seconds between ordered user pairs (`(day_date, room_id, user_a_id, user_b_id)` PK with `CHECK (user_a_id < user_b_id)`). |
| `listening_track_events` | `006` | Per-track listening logs (`UNIQUE (user_id, track_instance_id)`, `youtube_id`, `title`, `artist`, `listened_sec`, `was_together`). |
| `user_nicknames` | `009` | Per-pair custom display names (`(viewer_id, target_id)` PK with `CHECK (viewer_id <> target_id)`, `nickname`, `updated_by`, `updated_at`). |

---

## 3. Real-Time Playback Sync & Drift Correction

Playback is **server-authoritative**. The server never streams audio; instead, it broadcasts a compact canonical playback anchor (`RoomPlaybackState`):
- `currentTrack` (including `youtubeId`, `durationSec`, unique instance `id`)
- `isPlaying` (`boolean`)
- `positionAtTimestamp` (seconds)
- `serverTimestamp` (epoch ms when that position was anchored)
- `version` (monotonically increasing state version)

### NTP-Style Clock Offset Estimation (`src/hooks/useClockSync.ts`, `src/shared/sync.ts`)
1. Every connected client periodically sends `sync:ping` with `clientSendTime = Date.now()`.
2. The server immediately acknowledges with `{ clientSendTime, serverTime: Date.now() }`.
3. Client computes:
   ```text
   rttMs    = clientReceiveTime - clientSendTime
   offsetMs = serverTime - (clientSendTime + rttMs / 2)
   ```
4. Keeping a rolling window of samples, `estimateClockOffsetMs()` sorts by `rttMs`, discards the slowest half (network jitter spikes), and takes the **median** `offsetMs` of the fastest half.
5. Estimated authoritative server time at any moment is `Date.now() + offsetMs`.

### Authoritative Position & 3-Tier Drift Correction (`evaluateDriftCorrection`)
Expected playback position:
```text
expectedPositionSec = isPlaying
  ? min(durationSec, positionAtTimestamp + max(0, (estimatedServerNowMs - serverTimestamp) / 1000))
  : positionAtTimestamp
```

Every sync tick inside `YouTubeSyncPlayer.tsx` compares `actualPositionSec` (from YouTube IFrame `getCurrentTime()`) against `expectedPositionSec`:

| Condition (`|driftSec|`) | Action | Playback Rate | Behavior |
| --- | --- | --- | --- |
| `< 0.30s` (playing) | `none` | `1.0x` | In sync — no stutter or rate change |
| `0.30s <= |drift| <= 2.00s` (playing) | `gentle` | `1.05x` (behind) or `0.95x` (ahead) | Smoothly catches up or slows down without audible jump |
| `> 2.00s` (playing) | `seek` | `1.0x` | Immediate `seekTo(expectedPositionSec)` |
| `> 0.30s` (paused) | `seek` | `1.0x` | Snaps paused playhead to exact shared frame |

### Idempotency & Edge Cases
- Mutating playback events (`playback:play`, `playback:pause`, `playback:seek`, `playback:skip`, `queue:play_now`, `history:replay`) accept an optional `clientEventId` deduplicated in `roomManager.markEventProcessed()` to prevent double-skips on flaky mobile connections.
- `playback:track_ended` and `playback:embed_error` pass `expectedTrackId` so multiple listeners finishing a song simultaneously trigger only **one** track advance.
- If a YouTube video fails with embed error `101` or `150`, the client emits `playback:embed_error`; the server skips to the next track and broadcasts a warning toast.

---

## 4. Smart Auto-Pause & Auto-Resume Engine

Implemented in `src/shared/autoPause.ts` and orchestrated in `src/server/socket.ts` + `src/server/roomManager.ts`:

```mermaid
stateDiagram-v2
  [*] --> Playing: Track starts with >= 1 audio-joined listener
  [*] --> AutoPausedNoAudio: Track starts with 0 audio-joined listeners
  Playing --> GraceTimerEmpty: Last socket disconnects (4s grace)
  Playing --> AutoPausedEmpty: Last user explicitly leaves or is kicked (0ms)
  Playing --> GraceTimerNoAudio: Online >= 1, audioJoined drops to 0 (3s grace)
  GraceTimerEmpty --> AutoPausedEmpty: Timer expires
  GraceTimerEmpty --> Playing: Listener reconnects & joins audio
  GraceTimerNoAudio --> AutoPausedNoAudio: Timer expires + room toast
  GraceTimerNoAudio --> Playing: Any listener taps "Join the music"
  AutoPausedNoAudio --> Playing: First listener joins audio (auto-resume + toast)
  AutoPausedEmpty --> Playing: First listener joins audio (auto-resume + toast)
  Playing --> ManualPaused: User clicks Pause (autoPausedReason = null)
  ManualPaused --> ManualPaused: Listener joins audio (never auto-resumes!)
```

Key guarantees:
- Tracks whether each connected socket has unlocked browser audio (`audioJoined` in `presence:update`, automatically set `true` when clicking Play).
- Distinguishes `autoPausedReason: 'no_audio_listeners' | 'room_empty'` from an explicit user pause (`autoPausedReason: null`).
- **Auto-resume strictly fires only when `autoPausedReason` is non-null** and `audioJoinedCount` transitions from `0` to `>= 1` (`shouldAutoResumeOnAudioJoin`), so a deliberate pause by the host or DJ is never overridden.

---

## 5. Queue Management, Autoplay Lookahead & Recommendation Engine

### Queue Ordering & Lookahead (`src/shared/queueOrder.ts`, `src/server/socket.ts`)
- **Manual Priority**: Manually queued tracks are always inserted immediately **before** the first trailing Autoplay suggestion (`insertManualTracksBeforeAutoplay`), so user requests play ahead of Autoplay picks.
- **Up Next Lookahead (`AUTOPLAY_QUEUE_LOOKAHEAD = 3`)**: Whenever Autoplay is enabled, `ensureAutoplayQueueFilled()` maintains up to **3 upcoming Autoplay tracks** visible inside the `Up Next` queue (below manual tracks and beneath the dedicated **Now Playing** card).
- **Dynamic Refresh**:
  - Turning Autoplay **off** immediately strips queued Autoplay tracks while preserving manual tracks.
  - Changing selection criteria (mode, mood hint, repeats, duration limits, blocked artists, dislikes) clears stale Autoplay lookahead picks and immediately regenerates fresh matches.
  - Skipping, ending, removing an Autoplay track, or marking "Not interested" automatically tops up the lookahead queue while excluding the removed/disliked track and steering away from its artist.

### Autoplay Taste Profiling & Candidate Scoring (`src/shared/autoplay.ts`, `src/server/autoplayService.ts`)
1. **Taste Profile (`buildAutoplayTasteProfile`)**: Aggregates weighted artist/keyword signals from the current track, recent play history, and **currently online room members' liked tracks** (`track_likes`), while recording blocked artists and disliked video IDs.
2. **Mood Lexicon Expansion**: Recognizes 25+ mood presets/keywords (`chill`, `lofi`, `upbeat`, `workout`, `late night`, `sad`, `romantic`, `bollywood`, `hindi`, `punjabi`, `kpop`, `anime`, `synthwave`, `indie`, etc.) and actively shapes both search queries and candidate scoring.
3. **Parallel Multi-Query Pool**: Generates up to 3 rotated search queries (`mood`, `artist_blend`, `related_artists`, `familiar_artist`, `starter`) tailored to the selected mode:
   - `similar`: Blends room artists with related discoveries and mood.
   - `discovery`: Actively penalizes recently played artists to surface fresh voices.
   - `familiar`: Favors artists from room history and member likes.
4. **Parallel Execution & Deduplication**: Executes queries via `Promise.allSettled(searchYouTube(q, 12))`, merges candidates into a deduplicated pool, filters out non-music clutter (`10 hours`, `podcast`, `interview`, `24/7 livestream`, `slowed + reverb`, `karaoke`, `nightcore`), enforces `minDurationSec`–`maxDurationSec`, and checks song-identity similarity (`extractSongIdentity` / `areSameSong`) so covers or re-uploads of the exact same song are never repeated.
5. **Diverse Selection (`selectDiversePicksFromRanked`)**: Two-pass selector that strictly enforces **distinct artists** across the selected batch on Pass 1 before falling back to distinct non-duplicate songs on Pass 2.
6. **Dislike Steering**: Clicking **Not interested** skips the track, records it in `dislikedTracks`, and automatically blocks the artist if repeated dislikes occur (or immediately if "Block artist" is selected).

---

## 6. Cross-Room Queueing & Permission Matrix (RBAC)

Server-side authorization lives in `src/server/permissions.ts` and is enforced on every REST route and Socket.IO event:

| Capability | Host | DJ | Listener (`everyone`) | Listener (`dj_only`) | Global Admin |
| --- | :---: | :---: | :---: | :---: | :---: |
| Play / Pause / Seek / Skip / Repeat / Shuffle | Yes | Yes | Yes | No | Only if Host/DJ or `everyone` |
| Reorder / Remove Queue & Edit History | Yes | Yes | Yes | No | Only if Host/DJ or `everyone` |
| Customize Autoplay / Mark Not Interested | Yes | Yes | Yes | No | Only if Host/DJ or `everyone` |
| Change Control Mode / Promote-Demote DJ / Kick / Delete Room | Yes | No | No | No | Yes |
| Like Songs / Chat / Reactions | Yes | Yes | Yes | Yes | Yes |
| Delete Any Chat Message | Yes | No | Own only | Own only | Yes |
| Manage User Accounts (`/api/admin/*`) | No | No | No | No | Yes |

### Cross-Room Queueing Rules (`canAddTracksToRoom`)
Authenticated users can queue tracks into **other rooms** via `POST /api/rooms/:code/tracks` and `POST /api/rooms/:code/batch-tracks` (surfaced in `AddMusicModal`, `SendToRoomModal`, and Lobby room cards). The server enforces four strict checks:
1. **Kick Check**: Kicked users (`memberKicked === true`) are always blocked (`403`).
2. **Password Privacy**: If a room has a password, outsiders who have never joined the room are blocked unless they are the room Host, an existing non-kicked member, or a Global Admin.
3. **Control Mode**: If the room is set to `dj_only`, only the Host or a DJ in that room can queue tracks remotely.
4. **Remote `playNow` Guard**: Even when allowed to append to another room's queue, `playNow: true` (interrupting live playback) is **blocked (`403`)** unless the actor is currently connected to that room (`isCurrentMember`) or is that room's Host/DJ.

---

## 7. Synced Lyrics, Multi-Provider Translation Cascade & Hinglish Engine

Implemented in `src/shared/lyrics.ts` and `src/server/providers/lyrics.ts`:

### Step 1: Metadata Cleaning & LRCLIB Resolution
1. `buildLyricsSearchCandidates()` strips YouTube clutter (`(Official Music Video)`, `[4K]`, `ft. ...`, `7clouds`, `- Topic`, `VEVO`, etc.) and generates up to 5 ordered `{ trackName, artistName }` search candidates.
2. Queries LRCLIB (`/api/get` exact match with duration, then `/api/search` ranked by synced availability + duration proximity).
3. Parses LRC timestamps (`[mm:ss.xx]`) via `parseSyncedLrc()` or plain lines via `parsePlainLyrics()`, and groups lines into 2–4 line taggable stanzas (`groupLinesIntoVerses()`, splitting on `>= 4.5s` musical gaps for synced tracks).
4. Caches base payloads in `lookup_cache` (`lyrics:v1:...`: **7 days** on hit, **15 minutes** on miss).

### Step 2: Language Detection, Smart `auto` Default & Hinglish
Supported language codes (20 total): `auto`, `original`, `hinglish`, `en`, `hi`, `es`, `fr`, `ko`, `ja`, `ar`, `pt`, `de`, `pa`, `ta`, `te`, `zh`, `ru`, `it`, `tr`, `id`.

- **Smart `auto` Default (`Auto (Eng / Hindi / Hinglish)`)**:
  - If detected lyrics are natively **English** (`en`), **Hindi** (`hi`), or **Hinglish** (`hinglish`), serves them directly with zero external translation latency.
  - If lyrics are in any other language (e.g., Korean, Japanese, Spanish, Arabic, etc.), automatically defaults to **Hinglish** (`fallbackReason: 'hinglish_default'`).
- **Hinglish Engine (`translateLyricsToHinglish`)**:
  - **Devanagari lyrics**: Uses an instant, offline phonetic transliterator (`transliterateDevanagariToHinglish`) — 100% reliable, zero API latency, handles matras, halant/virama conjuncts, nukta consonants, chandrabindu/anusvara, and inherent schwa deletion.
  - **Already Romanized Hinglish**: Detected heuristically and returned directly.
  - **Other languages**: Translates lines to Hindi (`hi`) via the provider cascade, then Romanizes the resulting Devanagari to Hinglish.
- **Graceful Devanagari Fallback**: If an explicit English or Hindi translation fails because all external providers are unreachable, Devanagari lyrics automatically fall back to readable Hinglish (`fallbackReason: 'hinglish_fallback'`) rather than failing blank.

### Step 3: UTF-8 Byte-Safe Batching & 3-Provider Translation Cascade
- `buildTranslationBatches()` deduplicates unique lyric lines and chunks them strictly by **UTF-8 byte length (`420 bytes` max)** — critical for 3-byte scripts like Devanagari, CJK, and Arabic that would otherwise breach MyMemory's 500-byte query limit.
- Runs up to 3 concurrent batch workers through a fallback cascade:
  1. **Mozhi** (`mozhi.aryak.me` DuckDuckGo engine)
  2. **MyMemory** (`api.mymemory.translated.net`, validating `Number(responseStatus) === 200`, `quotaFinished`, and warning banners; skips chunks > 470 bytes)
  3. **Google GTX** (`translate.googleapis.com/translate_a/single?client=gtx`)
- **Timestamp Alignment Protection**: If a multi-line translated batch returns a shifted line count, the worker falls back to line-by-line translation (within a 24-line budget) so synced lyric timestamps never drift out of alignment.
- Successful translations are cached for **7 days** in `lookup_cache` (`lyrics:v3:tr:...`).

---

## 8. Per-Pair Bidirectional Nickname System

Implemented across `migrations/009_user_nicknames.sql`, `src/shared/nicknames.ts`, `src/server/routes/nicknameRoutes.ts`, `src/server/socket.ts`, and `src/contexts/NicknameContext.tsx`:

- **Directed Pair Model**: Each row `(viewer_id, target_id, nickname)` defines how `viewer_id` sees `target_id` displayed across the UI.
  - Example: Alice (`viewer`) can see Bob (`target`) as `"DJ Bobby"`, while Charlie sees Bob as `"Bob"`, and Bob sees Alice as `"Queen Alice"`.
- **Bidirectional Editability**: `canEditNicknamePair(actorId, viewerId, targetId)` authorizes **strictly** `actorId === viewerId || actorId === targetId` (no third party can view or edit another pair's nickname, and `viewerId !== targetId` is enforced at both API and Postgres `CHECK` constraint levels).
- **Clearing Overrides**: Saving an empty string or a nickname identical to `targetUsername` deletes the row from `user_nicknames`, reverting display back to the real username.
- **Scoped Real-Time Sync**: `emitNicknameUpdate()` delivers `nicknames:updated` exclusively to the active Socket.IO connections of `viewerId` and `targetId`. `NicknameContext` updates immediately across Lobby Online Members, Room People, Chat messages & replies, Now Playing/Queue/History attribution, Invites, and Join Requests without page reloads.

---

## 9. Presence, User Statuses, Direct Invites & Join Requests

- **Global Online Directory (`presence:directory`)**: `RoomManager` tracks every active socket per user. Users can configure their `UserStatusPreference` (`online`, `idle`, `dnd`, `invisible`, custom status text up to 80 chars, and `showRoomActivity` toggle). Invisible users are hidden from the online directory while still retaining full room access.
- **Per-Room Listener Presence (`presence:update`)**: Tracks `tabActive`, `inChat`, and `audioJoined` per socket and merges across multiple tabs of the same user.
- **Direct Room Invites (`room_invites`)**: Active room members can search users (`GET /api/rooms/:code/invitable-users`) and send persistent invites (`POST /api/rooms/:code/invites`), delivered live via `room:invite_received`. Accepting an invite bypasses the room's password gate cleanly on `room:join` via `inviteId`.
- **Knock / Join Requests (`room:request_join`)**: Users can request entry to a password-protected room where someone is currently online. Eligible approvers (Host/DJs online in that room) receive live `room:join_request_received` banners and can `approve` or `decline` via `room:join_request_respond`. Approved requests grant temporary passwordless join clearance and notify the requester via `room:join_request_result`.

---

## 10. Server-Authoritative Listening Analytics Sampler

Implemented in `src/server/statsService.ts` and `src/shared/listeningStats.ts`:

- **Why Server-Authoritative?** Clients never report fake listening durations. Every **5 seconds** (`SAMPLE_INTERVAL_MS = 5000`), `ListeningStatsService.flushAll()` inspects every loaded `RoomRuntime`:
  - Only rooms with `isPlaying === true`, a valid `currentTrack`, and `>= 1` connected user socket accrue seconds.
  - Elapsed seconds since the room's last sample anchor are clamped (`MAX_DELTA_SEC = 30`) and tracked per whole second to avoid drift or double-counting.
  - **Solo vs. Together**: When `onlineUserIds.length >= 2`, seconds credit both `listened_sec` and `together_sec`, mark `was_together = TRUE` on `listening_track_events`, and increment every ordered buddy pair `(min(a,b), max(a,b))` in `listening_together_daily`.
  - **Fresh Reads & Graceful Shutdown**: `getUserStats()` flushes live elapsed seconds before querying so the Stats page reflects the active song immediately; `SIGTERM` also flushes before exit.
  - **Access Control**: Filtering stats by `roomCode` verifies non-kicked `room_members` membership (`403` otherwise).

---

## 11. Music Providers, SSRF Protection & Lookup Caching

Implemented in `src/server/providers/`:
- **Strict URL Allowlists (`parsers.ts`)**: Before any outbound HTTP request, input URLs are parsed with `safeParseHttpUrl()` (`http:` / `https:` only, max 2048 chars) and strictly allowlisted to:
  - YouTube: `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtu.be` (supports `/watch`, `/shorts/`, `/embed/`, `/live/`, `/playlist`, and `youtu.be/<id>`).
  - Spotify: `open.spotify.com` (including `/intl-*/` locale prefixes for `track`, `album`, and `playlist`).
  - Arbitrary external URLs are rejected to eliminate SSRF vectors.
- **YouTube Resolution (`youtube.ts`)**: Keyless search and playlist resolution via `youtube-sr`, oEmbed metadata fallback, optional YouTube Data API v3 enhancement when `YOUTUBE_API_KEY` is configured, and strict thumbnail URL sanitization (`sanitizeThumbnailUrl`).
- **Spotify Resolution (`spotify.ts`)**: Keyless oEmbed + public embed metadata extraction, matching each track to YouTube (`"artist - title"`) with real-time `playlist:import_progress` updates pushed over Socket.IO to the importing user. If Spotify blocks scraping, returns `fallbackPasteSupported: true` so the UI offers the **Track List** batch paste tab (`POST /api/rooms/:code/batch-tracks`).
- **Postgres TTL Cache (`cache.ts`)**: All YouTube, Spotify, LRCLIB, and translation lookups are cached in `lookup_cache` to minimize external API calls and handle datacenter rate limits gracefully.

---

## 12. Authentication, Sessions, CSRF & Security Model

- **Closed Membership**: No self-registration route exists. Accounts are provisioned by Administrators (or initial bootstrap via env vars / one-time `/api/auth/setup-admin` which uses an atomic `WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')` insert).
- **Password Hashing**: `bcryptjs` (10 rounds) for both user accounts and optional room passwords.
- **Postgres Session Storage (`sessionStore.ts`)**: Uses `connect-pg-simple` on Neon/Postgres and a matching SQL store on PGlite — sessions survive server restarts and Render cold starts (never in-memory). Session IDs are regenerated on login and admin setup (`req.session.regenerate`).
- **Adaptive Cookie Security (`server.ts`)**:
  - HTTPS / proxied TLS requests: `httpOnly: true`, `secure: true`, `sameSite: 'none'`, `partitioned: true` (supports embedded iframe previews and standard browsers).
  - Local HTTP requests: `httpOnly: true`, `secure: false`, `sameSite: 'lax'`.
- **CSRF Protection (`verifyCsrf` in `auth.ts`)**: All non-GET/HEAD/OPTIONS requests to `/api/*` require either `X-Requested-With: XMLHttpRequest` or an `Origin` header matching `Host` / `X-Forwarded-Host`.
- **Rate Limiting**:
  - `/api/auth/login` & `/api/auth/setup-admin`: 20 requests / 15 min
  - `/api/auth/username`: 15 requests / 15 min
  - `PUT /api/nicknames`: 60 requests / 1 min
  - Socket chat (`chat:send`): 400ms cooldown; reactions (`reaction:send`): 180ms cooldown
- **Instant Revocation**: Disabling, deleting, or resetting a user's password in the Admin console immediately deletes their rows from `user_sessions` and emits `auth:revoked` before forcibly disconnecting all their active sockets.
- **Security Headers**: `helmet` configures Content Security Policy restricting scripts, frames, and images strictly to `'self'`, YouTube, Spotify CDN, and Google Fonts.
