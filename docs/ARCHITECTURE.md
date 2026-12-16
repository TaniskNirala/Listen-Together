# PulseRoom — System Architecture & Internals

This document explains how every core subsystem of **PulseRoom** functions internally, how rooms enforce invite-only visibility and moderation, how client and server stay synchronized, how state and media are stored, and what security invariants are enforced.

---

## Table of Contents

1. [Process Model & Boot Lifecycle](#1-process-model--boot-lifecycle)
2. [Database Layer & Schema (12 Migrations)](#2-database-layer--schema-12-migrations)
3. [Invite-Only Room Visibility, Renaming, Invites & Kicking (RBAC)](#3-invite-only-room-visibility-renaming-invites--kicking-rbac)
4. [Real-Time Playback Sync, Speed & Drift Correction](#4-real-time-playback-sync-speed--drift-correction)
5. [Smart Auto-Pause & Auto-Resume Engine](#5-smart-auto-pause--auto-resume-engine)
6. [Queue Management, Autoplay Lookahead & Recommendation Engine](#6-queue-management-autoplay-lookahead--recommendation-engine)
7. [Multi-Source Media: Uploads, Local File Sync, External Cache & Telegram MTProto](#7-multi-source-media-uploads-local-file-sync-external-cache--telegram-mtproto)
8. [Synced Lyrics, Multi-Provider Translation Cascade & Hinglish Engine](#8-synced-lyrics-multi-provider-translation-cascade--hinglish-engine)
9. [Per-Pair Bidirectional Nickname System](#9-per-pair-bidirectional-nickname-system)
10. [Presence, User Statuses & Viewer-Scoped Directory](#10-presence-user-statuses--viewer-scoped-directory)
11. [Listening Analytics Sampler, All-Time History & Song Milestones](#11-listening-analytics-sampler-all-time-history--song-milestones)
12. [Music Providers, SSRF Protection & Lookup Caching](#12-music-providers-ssrf-protection--lookup-caching)
13. [Authentication, Sessions, CSRF & Security Model](#13-authentication-sessions-csrf--security-model)

---

## 1. Process Model & Boot Lifecycle

PulseRoom runs as a **single Node.js HTTP server** (`server.ts`) that hosts:
- **Express REST API** (`/api/*` + `/health`)
- **Socket.IO WebSocket/Polling server** attached to the same `http.Server` and sharing the exact same Express session middleware
- **Frontend SPA & PWA**:
  - Production (`NODE_ENV=production` + built `dist/index.html`): serves static assets & `sw.js` from `dist/` with SPA catch-all fallback
  - Development: mounts Vite in `middlewareMode: true` directly onto Express

### Startup Sequence (`bootstrap()` in `server.ts`)
1. `db.init()` initializes either a Neon/Postgres `pg.Pool` (`max: 5`) or local embedded `@electric-sql/pglite` (`.data/pglite`) and runs all unapplied SQL files in `migrations/` (`001`–`012`) in lexical order.
2. `ensureEnvAdmin()` seeds or restores the admin user if `ADMIN_USERNAME` and `ADMIN_PASSWORD` are set.
3. `roomManager.loadAllFromDb()` hydrates existing rooms, queues, members, active invites (`invitedUserIds`), history, chat, likes, and autoplay configs into in-memory `RoomRuntime` objects.
4. If Telegram env vars are configured, starts `telegramChannelService.ensureConnected()` in the background to sync the channel catalog.
5. Starts a 1-hour background interval (`pruneExpiredCache`) to remove expired entries from `lookup_cache`.
6. Starts `listeningStatsService.start()` (5-second playback sampling loop).
7. Configures `trust proxy`, `/health`, `helmet` CSP headers, adaptive HTTP/HTTPS session cookies, CSRF middleware, REST routers, and Socket.IO handlers.
8. Registers `SIGTERM` and `SIGINT` graceful shutdown handlers that flush pending listening stats, close Socket.IO & HTTP servers, close DB connections, and exit cleanly (with an 8-second safety timer).

---

## 2. Database Layer & Schema (12 Migrations)

### Dual-Mode PostgreSQL Abstraction (`src/server/db.ts`)
- **Remote Postgres (`DATABASE_URL` set)**: Uses `pg.Pool` (`max: 5`, `idleTimeoutMillis: 30_000`, `connectionTimeoutMillis: 20_000`, TCP `keepAlive`). Automatically enables SSL for non-localhost hosts and retries transient Neon auto-suspend errors (`08000`, `08006`, `57P01`, `57P03`, `ECONNRESET`, *"endpoint is disabled"*, etc.) up to **3 attempts** with exponential backoff + jitter.
- **Local PGlite (`DATABASE_URL` empty)**: Runs real PostgreSQL inside Node via `@electric-sql/pglite` in `.data/pglite` (or `PGLITE_DATA_DIR`), sharing the exact same SQL dialect and migration files.

### Schema Overview

| Table | Introduced In | Purpose & Key Columns |
| --- | --- | --- |
| `schema_migrations` | `db.ts` | Tracks applied migration filenames (`filename` PK, `applied_at`). |
| `user_sessions` | `001` | Persistent Express sessions (`sid` PK, `sess` JSON, `expire`). |
| `users` | `001`, `010` | Accounts (`id`, `username`, `username_lower` UNIQUE, `password_hash`, `role` `admin\|user`, `disabled`, `total_songs_played`). |
| `rooms` | `001`, `004`, `010` | Room metadata & persisted playback state (`code` UNIQUE, `name`, `password_hash` legacy nullable/unused, `host_user_id`, `control_mode`, `repeat_mode`, `shuffle_enabled`, `current_track_json`, `is_playing`, `position_at_timestamp`, `server_timestamp`, `state_version`, `autoplay_json`, `store_all_time_history`, `total_songs_played`). |
| `room_members` | `001` | Room membership & moderation (`(room_id, user_id)` PK, `role` `host\|dj\|listener`, `kicked`, `joined_at`). |
| `queue_items` | `001` | Ordered room queue (`id` PK, `room_id`, `position`, `track_json`, `added_by_user_id`, `added_by_username`). |
| `play_history` | `001` | Recently played tracks per room (last 50; `id`, `room_id`, `track_json`, `added_by_username`, `played_at`). |
| `chat_messages` | `001`, `003`, `007`, `008` | Room chat (`id` PK, `room_id`, `user_id`, `username`, `body`, `created_at`, `reply_to_id`, `reply_to_username`, `reply_to_body`, `lyric_tag_json`, `edited_at`). |
| `lookup_cache` | `002` | TTL cache for YouTube/Spotify lookups, LRCLIB lyrics, and translated lyrics (`cache_key` PK, `provider`, `payload_json`, `expires_at`). |
| `room_invites` | `005` | Creator/admin invitations (`id`, `room_id`, `inviter_user_id`, `invitee_user_id`, `status` `pending\|accepted\|declined`, UNIQUE `(room_id, invitee_user_id)`). |
| `track_likes` | `005` | Per-user song likes inside rooms (`(room_id, user_id, youtube_id)` UNIQUE, `title`, `artist`, `duration_sec`). |
| `listening_daily_stats` | `006` | Aggregated daily playback time per user & room (`(day_date, user_id, room_id)` PK, `listened_sec`, `together_sec`, `tracks_played`). |
| `listening_together_daily` | `006` | Co-listening seconds between ordered user pairs (`(day_date, room_id, user_a_id, user_b_id)` PK with `CHECK (user_a_id < user_b_id)`). |
| `listening_track_events` | `006` | Per-track listening logs (`UNIQUE (user_id, track_instance_id)`, `youtube_id`, `title`, `artist`, `listened_sec`, `was_together`). |
| `user_nicknames` | `009` | Per-pair custom display names (`(viewer_id, target_id)` PK with `CHECK (viewer_id <> target_id)`, `nickname`, `updated_by`, `updated_at`). |
| `room_all_time_history` | `010` | Permanent per-room song archive when `rooms.store_all_time_history = TRUE` (`play_number`, `track_instance_id`, `youtube_id`, `title`, `artist`, `source`, `played_at`). |
| `song_milestones` | `010` | Automatic milestone records (`scope_type` `user\|room`, `milestone_number` 1/10/25/50/100/250/500/1000/2500/5000/10000, track details, `reached_at`). |
| `uploaded_media` | `011` | Uploaded / remuxed media files per room (`id`, `room_code`, `original_filename`, `title`, `extension`, `mime_type`, `media_kind`, `size_bytes`, `duration_sec`). |
| `telegram_channel_videos` | `012` | Persisted catalog of movies discovered in the configured Telegram channel (`id`, `chat_id`, `message_id`, `filename`, `title`, `size_bytes`, `duration_sec`). |

---

## 3. Invite-Only Room Visibility, Renaming, Invites & Kicking (RBAC)

Server-side authorization lives in `src/server/permissions.ts` and `src/server/roomManager.ts`, and is enforced consistently across every REST endpoint, Socket.IO event, presence broadcast, and stats query.

### Invite-Only Access & Scoped Visibility (`canSeeRoom`, `canJoinInviteOnlyRoom`)
Rooms do **not** use passwords (`rooms.password_hash` is kept nullable for schema compatibility and never populated). Every room is **invite-only by its creator**:
- **Admins (`role === 'admin'`)**: Can see and enter **all** rooms across PulseRoom (`All Rooms (Admin)` in the Lobby).
- **Non-admin users**: Can see and enter **only** rooms where they satisfy at least one condition:
  1. **Creator (`hostUserId === user.id`)**
  2. **Invited** (a `pending` or `accepted` row in `room_invites`, cached in `RoomRuntime.invitedUserIds`, or an active approved join pass)
  3. **Joined Member** (a non-kicked row in `room_members`)
- **Zero-Leak Enforcement**:
  - `GET /api/rooms` filters using `canSeeRoom()` and annotates each `RoomSummary` with `accessStatus` (`created` | `invited` | `joined` | `admin`), `canRename`, `canInvite`, `canDelete`, and `canAddToQueue`.
  - `presence:directory` is computed **per viewer** (`getOnlineMembersDirectoryForViewer`) — if User A is inside a room that User B cannot see, User B sees User A as online without exposing the hidden room's name, code, or track.
  - Joining a room by code/URL (`room:join`) without creator/member/invite/admin access returns `INVITE_REQUIRED`.
  - Uploading media, queueing tracks (`canAddTracksToRoom`), importing Telegram videos, and querying room-scoped stats all enforce the same invite-only membership check.

### Room Creator & Admin Management Controls
| Capability | Creator (`host`) | DJ | Listener (`everyone`) | Listener (`dj_only`) | Global Admin |
| --- | :---: | :---: | :---: | :---: | :---: |
| See & Enter Room | Yes | Joined | Joined | Joined | All rooms |
| Invite Users / Revoke Pending Invites | Yes | No | No | No | Yes |
| Approve / Decline Join Requests | Yes (online) | No | No | No | Yes |
| Rename Room (`2–60` chars) | Yes | No | No | No | Yes |
| Kick Online & Offline Members | Yes | No | No | No | Yes |
| Change Control Mode / Promote-Demote DJ / Delete Room | Yes | No | No | No | Yes |
| Toggle All-Time Room History Archive | No | No | No | No | Yes |
| Play / Pause / Seek / Speed / Skip / Queue / Autoplay | Yes | Yes | Yes | No | Host/DJ or `everyone` |
| Like Songs / Chat / Reactions | Yes | Yes | Yes | Yes | Yes |
| Delete Any Chat Message | Yes | No | Own only | Own only | Yes |
| Manage User Accounts (`/api/admin/*`) | No | No | No | No | Yes |

### Rename Flow (`PATCH /api/rooms/:code` & `room:rename`)
- Validated by `validateRoomName()` (`2–60` chars, control characters stripped, whitespace collapsed).
- Updates `rooms.name` in PostgreSQL and in-memory `RoomRuntime.name`, then broadcasts `room:renamed`, `rooms:updated`, `room:toast`, and viewer-scoped `presence:directory` updates so all tabs and Lobby cards update live.

### Kick Flow (`member:kick`) & Re-Inviting
- Works for **both online listeners and previously joined offline members** (surfaced via `RoomFullState.offlineMembers` and `ListenersPanel`).
- Cannot target yourself or the room host (`canKickMember`).
- On kick, the server:
  1. Sets `room_members.kicked = TRUE` and resets `role = 'listener'`.
  2. Deletes any `room_invites` row for `(room_id, targetUserId)` and removes `targetUserId` from `invitedUserIds`, `approvedJoinPasses`, and `pendingJoinRequests`.
  3. Emits `room:kicked` (with `roomCode` and `roomName`) to all active sockets of the kicked user, removes them from the Socket.IO room channel, and emits `rooms:updated` + updated `room:listeners` + `presence:directory`.
- Kicked users immediately lose room visibility and access. If the room creator or an admin later decides to let them back in, `canInviteUserToRoom(..., allowReinviteKicked: true)` allows re-inviting them; accepting/joining with the fresh pending invite clears `kicked = FALSE`.

### Cross-Room Queueing Rules (`canAddTracksToRoom`)
1. **Kick Check**: Kicked users (`memberKicked === true`) are always blocked (`403`).
2. **Invite-Only Membership**: Outsiders without creator/member/invite/admin access are blocked (`403`) even when `controlMode === 'everyone'`.
3. **Control Mode**: In `dj_only` rooms, only the Host, a DJ, or an Admin can queue tracks remotely.
4. **Remote `playNow` Guard**: Interrupting live playback (`playNow: true`) is blocked (`403`) unless the caller is currently in that room (`isCurrentMember`) or is that room's Host/DJ/Admin.

---

## 4. Real-Time Playback Sync, Speed & Drift Correction

Playback is **server-authoritative**. The server broadcasts a compact canonical playback anchor (`RoomPlaybackState`):
- `currentTrack` (including `source`, `youtubeId` / `mediaId` / `mediaUrl`, `durationSec`, unique instance `id`)
- `isPlaying` (`boolean`)
- `positionAtTimestamp` (seconds)
- `playbackRate` (`0.25`–`5.0`, default `1.0`)
- `serverTimestamp` (epoch ms when that position was anchored)
- `version` (monotonically increasing state version)

### NTP-Style Clock Offset Estimation (`src/hooks/useClockSync.ts`, `src/shared/sync.ts`)
1. Clients periodically emit `sync:ping` with `clientSendTime = Date.now()`.
2. The server immediately replies with `{ clientSendTime, serverTime: Date.now() }`.
3. Client computes `rttMs = clientReceiveTime - clientSendTime` and `offsetMs = serverTime - (clientSendTime + rttMs / 2)`.
4. `estimateClockOffsetMs()` sorts rolling samples by `rttMs`, discards the slowest half, and takes the **median** `offsetMs` of the fastest half.

### Authoritative Position & 3-Tier Drift Correction (`evaluateDriftCorrection`)
```text
expectedPositionSec = isPlaying
  ? min(durationSec, positionAtTimestamp + max(0, ((estimatedServerNowMs - serverTimestamp) / 1000) * playbackRate))
  : positionAtTimestamp
```

Every sync tick inside `YouTubeSyncPlayer.tsx` compares actual playback time against `expectedPositionSec`:

| Condition (`|driftSec|`) | Action | Rate Adjustment | Behavior |
| --- | --- | --- | --- |
| `< 0.30s` (playing) | `none` | `playbackRate` | In sync — no stutter or rate change |
| `0.30s <= |drift| <= 2.00s` (playing) | `gentle` | `playbackRate * 1.05` or `* 0.95` | Smoothly catches up or slows down without audible jump |
| `> 2.00s` (playing) | `seek` | `playbackRate` | Immediate seek to `expectedPositionSec` |
| `> 0.30s` (paused) | `seek` | `playbackRate` | Snaps paused playhead to exact shared frame |

### Idempotency & Background Recovery
- Mutating playback events (`playback:play`, `playback:pause`, `playback:seek`, `playback:rate`, `playback:skip`, `queue:play_now`, `history:replay`) accept `clientEventId` deduplicated in `roomManager.markEventProcessed()`.
- `playback:track_ended` and `playback:embed_error` pass `expectedTrackId` so simultaneous client reports trigger only one track advance.
- `backgroundPlayback.ts` and `bufferHealth.ts` handle mobile/background tab wakeups and buffering stalls smoothly without losing room lock.

---

## 5. Smart Auto-Pause & Auto-Resume Engine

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

- Distinguishes `autoPausedReason: 'no_audio_listeners' | 'room_empty'` from explicit user pause (`autoPausedReason: null`).
- Auto-resume only fires when `autoPausedReason` is non-null and `audioJoinedCount` rises from `0` to `>= 1`.

---

## 6. Queue Management, Autoplay Lookahead & Recommendation Engine

- **Manual Priority (`queueOrder.ts`)**: Manually queued tracks are inserted immediately **before** the first trailing Autoplay pick (`insertManualTracksBeforeAutoplay`).
- **Up Next Lookahead (`AUTOPLAY_QUEUE_LOOKAHEAD = 3`)**: When Autoplay is enabled, `ensureAutoplayQueueFilled()` maintains up to 3 upcoming Autoplay suggestions in `Up Next`.
- **Taste Profiling & Parallel Search (`autoplay.ts`, `autoplayService.ts`)**:
  - Combines room history, currently playing track, online members' likes (`track_likes`), 25+ mood keywords, blocked artists, and dislikes across `similar`, `discovery`, and `familiar` modes.
  - Executes up to 3 parallel YouTube queries, filters non-music clutter (`10 hours`, `podcast`, `karaoke`, `nightcore`, etc.), enforces duration bounds and song-identity dedup (`areSameSong`), and selects strictly diverse artists.

---

## 7. Multi-Source Media: Uploads, Local File Sync, External Cache & Telegram MTProto

Implemented across `src/server/routes/mediaRoutes.ts`, `uploadedMediaStore.ts`, `externalMediaCache.ts`, `mediaRemux.ts`, `h264CompatStream.ts`, and `telegramChannelService.ts`:

- **Direct Uploads (`/api/media/rooms/:code/upload`)**:
  - Validates file extensions and container magic bytes (`validateMediaMagicBytes`) to block scripts/HTML/invalid binaries.
  - Enforces per-file (`MAX_UPLOAD_MB`, default `1024 MB`) and total storage (`MAX_UPLOAD_STORAGE_MB`, default `3072 MB`) caps with LRU eviction.
  - Serves authenticated HTTP `206 Partial Content` byte-range streams (`GET /api/media/:mediaId`).
  - Automatically detects MKV, HEVC/H.265, or DDP/AC-3/E-AC-3 5.1 audio streams (`mediaRemuxPlan.ts`, `h264Compat.ts`) and remuxes/transcodes via FFmpeg into fast-start H.264/AAC MP4 (`GET /api/media/:mediaId/h264`) for smooth cross-browser playback.
- **Local File Sync (`/api/media/rooms/:code/local-sync`)**:
  - Enqueues a lightweight metadata descriptor (filename, size, duration) so every listener picks their own matching local video/audio file via the browser file picker (`URL.createObjectURL`) and watches in frame-accurate sync with zero server bandwidth.
- **External Media URL Warming & Proxy (`/api/media/external/*`)**:
  - Validates external MP4/WebM/audio URLs against SSRF blocklists (`externalMediaProxy.ts`), pre-fetches chunks in parallel (`EXTERNAL_CACHE_CONCURRENCY`), and serves local byte-range streams.
- **Telegram Private Channel Movie Sync (`telegramChannelService.ts`)**:
  - Uses GramJS MTProto (`telegram`) to scan and persist movie metadata (`telegram_channel_videos`) from a private Telegram channel where your bot(s) are Admin.
  - Supports files up to `2 GB`, multi-session parallel chunk lanes (`TELEGRAM_WORKER_SESSIONS` + optional `TELEGRAM_EXTRA_BOT_TOKENS`), live transfer speed & progress telemetry, **Pause / Resume / Cancel** transfer gates (`createTelegramTransferGate`), DC migration/fallback handling, and automatic browser-compatible MP4 remuxing.

---

## 8. Synced Lyrics, Multi-Provider Translation Cascade & Hinglish Engine

Implemented in `src/shared/lyrics.ts` and `src/server/providers/lyrics.ts`:
- Strips YouTube title clutter (`(Official Video)`, `[4K]`, `VEVO`, `7clouds`, etc.) and queries **LRCLIB** (`/api/get`, then ranked `/api/search`).
- Parses LRC timestamps (`[mm:ss.xx]`), groups lines into taggable verses, and caches payloads in `lookup_cache` (7 days hit / 15 min miss).
- Supports **20 language modes** with a smart `Auto (Eng / Hindi / Hinglish)` default and an instant offline Devanagari-to-Hinglish phonetic transliterator.
- Uses UTF-8 byte-safe batching (`<= 420 bytes` per chunk) across a 3-provider cascade: **Mozhi -> MyMemory -> Google GTX**, with line-count alignment protection so synced timestamps never drift.

---

## 9. Per-Pair Bidirectional Nickname System

Implemented in `migrations/009_user_nicknames.sql`, `src/shared/nicknames.ts`, `src/server/routes/nicknameRoutes.ts`, and `src/contexts/NicknameContext.tsx`:
- Stores directed `(viewer_id, target_id, nickname)` rows (`CHECK (viewer_id <> target_id)`).
- Strictly authorized for `actorId === viewerId || actorId === targetId` (`canEditNicknamePair`), enabling both parties to edit or clear their shared pair's display name.
- `emitNicknameUpdate()` pushes `nicknames:updated` exclusively to `viewerId` and `targetId`, updating every UI surface live.

---

## 10. Presence, User Statuses & Viewer-Scoped Directory

- **Global Online Directory (`presence:directory`)**: Tracks active sockets per user along with `UserStatusPreference` (`online`, `idle`, `dnd`, `invisible`, custom status text up to 60 chars, and `showRoomActivity`).
- **Viewer-Scoped Room Privacy (`getOnlineMembersDirectoryForViewer`)**: When broadcasting `presence:directory`, the server evaluates `canSeeRoom()` for each recipient so members currently inside a room the recipient has no access to are shown without leaking the hidden room's code, title, or active track.
- **Per-Room Listener Presence (`presence:update`)**: Tracks `tabActive`, `inChat`, and `audioJoined` across tabs.
- **Direct Invites & Join Requests**:
  - Creators and admins invite users (`POST /api/rooms/:code/invites`) and can revoke pending invites (`DELETE /api/rooms/:code/invites/:userId`, pushing `room:invite_revoked` + `rooms:updated`).
  - Users can request to join a visible room via `room:request_join`; strictly the online room creator (`host`) or an admin (`canApproveJoinRequest`) can approve or decline via `room:join_request_respond`.

---

## 11. Listening Analytics Sampler, All-Time History & Song Milestones

Implemented in `src/server/statsService.ts`, `src/shared/listeningStats.ts`, and `src/shared/milestones.ts`:
- **5-Second Authoritative Sampler**: Every 5 seconds (`SAMPLE_INTERVAL_MS = 5000`), credits whole elapsed seconds (clamped at `30s`) for playing rooms with `>= 1` online user, splitting solo vs. together seconds and recording buddy pairs in `listening_together_daily`.
- **Song Milestones (`song_milestones`)**: Automatically captures the **1st, 10th, 25th, 50th, 100th, 250th, 500th, 1000th, 2500th, 5000th, and 10000th** song played both per-user and per-room.
- **Admin-Controlled All-Time Room History (`room_all_time_history`)**: Administrators can toggle `store_all_time_history` per room (`PATCH /api/admin/rooms/:code/all-time-history`) to permanently archive every song played in that room, browsable and searchable in `StatsRoomHistoryPanel.tsx`.
- **Scoped Access**: `listAccessibleRoomsForStats` and `assertRoomStatsAccess` restrict room-scoped stats and archives to admins, room creators, and non-kicked room members.

---

## 12. Music Providers, SSRF Protection & Lookup Caching

Implemented in `src/server/providers/`:
- **Strict URL Allowlists (`parsers.ts`)**: `safeParseHttpUrl()` restricts YouTube/Spotify resolution strictly to allowlisted YouTube (`youtube.com`, `music.youtube.com`, `youtu.be`, etc.) and Spotify (`open.spotify.com`) domains.
- **Keyless Resolution + Optional API**: `youtube-sr` + oEmbed (+ optional `YOUTUBE_API_KEY`) for YouTube; public oEmbed + embed scraper for Spotify with `"artist - title"` YouTube matching and `playlist:import_progress` updates.
- **Postgres TTL Cache (`cache.ts`)**: Caches YouTube, Spotify, LRCLIB, and translation results in `lookup_cache`.

---

## 13. Authentication, Sessions, CSRF & Security Model

- **Closed Membership**: No public signup. Accounts are created by Administrators (or bootstrapped via `ADMIN_USERNAME`/`ADMIN_PASSWORD` or one-time atomic `/api/auth/setup-admin`).
- **Password Hashing**: `bcryptjs` (10 rounds).
- **Postgres Session Storage (`sessionStore.ts`)**: `connect-pg-simple` on Neon/Postgres and matching SQL store on PGlite; session IDs are regenerated on login and admin setup.
- **Adaptive Cookie Security (`server.ts`)**:
  - HTTPS / proxied TLS: `httpOnly: true`, `secure: true`, `sameSite: 'none'`, `partitioned: true`.
  - Local HTTP: `httpOnly: true`, `secure: false`, `sameSite: 'lax'`.
- **CSRF Protection (`verifyCsrf`)**: All non-GET/HEAD/OPTIONS `/api/*` requests require `X-Requested-With: XMLHttpRequest` or a same-origin `Origin` header.
- **Rate Limiting**:
  - `/api/auth/login` & `/api/auth/setup-admin`: 20 req / 15 min
  - `/api/auth/username`: 15 req / 15 min
  - `PUT /api/nicknames`: 60 req / 1 min
  - Media uploads/imports & streams: dedicated rate limiters in `mediaRoutes.ts` and `musicRoutes.ts`
  - Socket chat (`chat:send`): 400ms cooldown; reactions (`reaction:send`): 180ms cooldown
- **Instant Revocation**: Disabling, deleting, or resetting a user's password in Admin Console deletes their `user_sessions` rows and emits `auth:revoked` before forcibly disconnecting all their sockets.
- **Security Headers**: `helmet` CSP restricts scripts, frames, media, and images to `'self'`, YouTube, Spotify CDN, and Google Fonts.
