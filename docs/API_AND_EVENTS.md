# PulseRoom — REST API & Socket.IO Reference

Complete protocol reference for PulseRoom's HTTP REST endpoints and real-time Socket.IO events.

---

## Global Conventions

- **Authentication**: Cookie-based session (`pulseroom.sid`). Every `/api/*` route except `/api/auth/setup-status`, `/api/auth/setup-admin`, `/api/auth/login`, and `/api/auth/logout` requires an authenticated, non-disabled user (`401` otherwise).
- **CSRF Header**: All state-changing HTTP requests (`POST`, `PUT`, `PATCH`, `DELETE`) to `/api/*` must include `X-Requested-With: XMLHttpRequest` (or a same-origin `Origin` header).
- **Content Type**: JSON (`application/json`, max body `256kb`), except binary file uploads to `/api/media/rooms/:code/upload`.
- **Error Format**: `{ "error": "Human-readable error message." }`

---

## Part 1: HTTP REST API

### Health Check

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Lightweight memory-only liveness probe (never hits Postgres). Returns `{ status: "ok", uptimeSec }`. |

---

### Authentication (`/api/auth`)

| Method | Path | Auth | Rate Limit | Body / Query | Response |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/auth/setup-status` | Public | — | — | `{ needsAdminSetup: boolean }` |
| `POST` | `/api/auth/setup-admin` | Public (1-time lock) | 20 / 15m | `{ username, password }` (username `2–32` `[a-zA-Z0-9._-]`, password `>= 8`) | `201 { user }` (creates first admin & starts session; permanently returns `403` once any admin exists) |
| `POST` | `/api/auth/login` | Public | 20 / 15m | `{ username, password }` | `200 { user }` (regenerates session) |
| `POST` | `/api/auth/logout` | Any | — | — | `200 { ok: true }` (destroys session & clears cookie) |
| `GET` | `/api/auth/me` | User | — | — | `200 { user }` |
| `PATCH` | `/api/auth/username` | User | 15 / 15m | `{ username }` | `200 { user }` (updates DB + broadcasts live rename across all rooms & sockets) |

---

### Admin Management (`/api/admin`)
*Requires authenticated user with `role === 'admin'` (`403` otherwise).*

| Method | Path | Body | Response | Notes |
| --- | --- | --- | --- | --- |
| `GET` | `/api/admin/users` | — | `{ users: AdminUserRecord[] }` | Includes live `online`, `currentRoomCode`, `currentRoomName`. |
| `POST` | `/api/admin/users` | `{ username, password, role?: "admin" \| "user" }` | `201 { user }` | Password min 6 chars. Returns `409` on duplicate username. |
| `POST` | `/api/admin/users/:id/reset-password` | `{ password }` | `{ ok: true }` | Revokes target's sessions & disconnects sockets (for non-self resets). |
| `PATCH` | `/api/admin/users/:id/username` | `{ username }` | `{ user }` | Updates DB & syncs live across rooms/sockets. |
| `PATCH` | `/api/admin/users/:id/disable` | `{ disabled: boolean }` | `{ ok: true, disabled }` | Cannot disable self. When `true`, revokes sessions & disconnects sockets. |
| `DELETE` | `/api/admin/users/:id` | — | `{ ok: true }` | Cannot delete self. Revokes sessions, disconnects sockets, cascades DB deletion. |
| `GET` | `/api/admin/rooms` | — | `{ rooms: AdminRoomRecord[] }` | Lists all rooms with online counts, host info, `totalSongsPlayed`, and `storeAllTimeHistory` flag. |
| `PATCH` | `/api/admin/rooms/:code/all-time-history` | `{ enabled: boolean }` | `{ ok: true, roomCode, storeAllTimeHistory }` | Admin-only toggle for permanent per-room song history archiving; broadcasts `room:all_time_history_updated`. |

---

### Rooms, Invites, Rename & Cross-Room Queueing (`/api/rooms`)
*Requires authenticated user.*

| Method | Path | Body / Query | Response | Notes |
| --- | --- | --- | --- | --- |
| `GET` | `/api/rooms` | — | `{ rooms: RoomSummary[] }` | **Scoped visibility**: Admins receive all rooms; non-admins receive only rooms they created, were invited to, or have joined. Includes `accessStatus`, `canRename`, `canInvite`, `canDelete`, `canAddToQueue`. |
| `POST` | `/api/rooms` | `{ name, controlMode?: "everyone" \| "dj_only" }` | `201 { room }` | Creates an invite-only room (no password) with unique 6-char code and assigns creator as `host`. Broadcasts `rooms:updated`. |
| `PATCH` | `/api/rooms/:code` | `{ name }` (`2–60` chars) | `{ ok: true, room: { code, name } }` | **Room creator (`host`) or Admin only** (`403`). Validates with `validateRoomName`, persists to DB, broadcasts `room:renamed`, `rooms:updated`, `room:toast`, and `presence:directory`. |
| `DELETE` | `/api/rooms/:code` | — | `{ ok: true }` | Room creator (`host`) or Admin only (`403`). Broadcasts closure toast, `rooms:updated`, and refreshes online directory. |
| `POST` | `/api/rooms/:code/tracks` | `{ input?, resolvedTrack?, playNow?, importId? }` | `201 { roomCode, roomName, addedCount, tracks, playedNow, playlistTitle?, truncated, failedCount, maxPlaylistImport }` | Enforces `canAddTracksToRoom` (invite-only access + `controlMode`; blocks remote `playNow` unless current member/host/DJ/admin). Emits live `playlist:import_progress`. |
| `POST` | `/api/rooms/:code/batch-tracks` | `{ lines, importId? }` | `201 { roomCode, roomName, addedCount, failedCount, tracks }` | Parses newline-separated song names (up to `MAX_PLAYLIST_IMPORT`), matches each on YouTube, enqueues before Autoplay lookahead. |
| `GET` | `/api/rooms/:code/invitable-users` | `?q=...` | `{ users: InvitableUser[] }` | **Room creator (`host`) or Admin only** (`403`). Lists users with `online`, `alreadyInRoom`, `alreadyInvited` (allows re-inviting previously kicked users). |
| `POST` | `/api/rooms/:code/invites` | `{ targetUserId }` | `201 { ok: true, invite, targetUsername }` | **Room creator (`host`) or Admin only** (`403`). Persists invite, pushes live `room:invite_received` & `rooms:updated` to target. |
| `DELETE` | `/api/rooms/:code/invites/:userId` | — | `{ ok: true, roomCode, targetUserId }` | **Room creator (`host`) or Admin only** (`403`). Revokes a pending invite, emits `room:invite_revoked` & `rooms:updated` to target. |
| `GET` | `/api/rooms/:code/chat` | `?beforeId=...&limit=...` | `{ messages: ChatMessage[], hasMore: boolean }` | Paginated chat history for accessible room members. |

---

### Invitations (`/api/invites`)
*Requires authenticated user.*

| Method | Path | Body | Response | Notes |
| --- | --- | --- | --- | --- |
| `GET` | `/api/invites` | — | `{ invites: RoomInvite[] }` | Pending room invitations for the signed-in user. |
| `POST` | `/api/invites/:id/respond` | `{ action: "accept" \| "decline" }` | `{ ok: true, action, ... }` | Accepting clears any prior `kicked` flag and grants room entry; broadcasts `rooms:updated` to the user. |

---

### Music Search, Lyrics & Stream Proxy (`/api/music`)
*Requires authenticated user.*

| Method | Path | Query / Params | Response |
| --- | --- | --- | --- |
| `GET` | `/api/music/search` | `q` (1–160 chars), `limit` (1–12, default `6`) | `{ results: ResolvedTrackMetadata[] }` |
| `GET` | `/api/music/lyrics` | `title` (required), `artist?`, `durationSec?`, `youtubeId?`, `lang?` (default `'auto'`) | `{ lyrics: LyricsPayload }` |
| `GET` | `/api/music/stream/:youtubeId` | `:youtubeId` | Rate-limited audio stream helper when available. |

Supported `lang` values: `auto`, `original`, `hinglish`, `en`, `hi`, `es`, `fr`, `ko`, `ja`, `ar`, `pt`, `de`, `pa`, `ta`, `te`, `zh`, `ru`, `it`, `tr`, `id`.

---

### Media Uploads, Local Sync, External Cache & Telegram Movies (`/api/media`)
*Requires authenticated user + invite-only room access for all room-scoped endpoints.*

| Method | Path | Body / Query | Response / Notes |
| --- | --- | --- | --- |
| `GET` | `/api/media/rooms/:code` | — | `{ items: UploadedMediaItem[] }` — Lists uploaded media files in an accessible room. |
| `POST` | `/api/media/rooms/:code/upload` | Raw binary upload + headers (`x-file-name`, `x-title`, `x-play-now`, `x-duration-sec`) | Validates magic bytes & size cap (`MAX_UPLOAD_MB`), stores file, auto-remuxes MKV/HEVC/DDP 5.1 if needed, and enqueues into the room. |
| `POST` | `/api/media/rooms/:code/local-sync` | `{ title, filename, sizeBytes, durationSec?, playNow? }` | Enqueues a Local File Sync track so all members sync playback against their own local copy. |
| `POST` | `/api/media/rooms/:code/:mediaId/enqueue` | `{ playNow? }` | Re-enqueues an existing uploaded/imported media item into the room. |
| `GET` | `/api/media/:mediaId` | `Range` header supported | Authenticated `206 Partial Content` byte-range media stream. |
| `GET` | `/api/media/:mediaId/h264` | `Range` header supported | Browser-compatible H.264/AAC remuxed stream. |
| `DELETE` | `/api/media/:mediaId` | — | Deletes an uploaded media file (uploader, room host, or admin). |
| `GET` | `/api/media/external/status` | `?url=...` | Reports cache/warm readiness for an external media URL. |
| `POST` | `/api/media/external/warm` | `{ url }` | Starts parallel range pre-fetching for an external direct media URL. |
| `GET` | `/api/media/external/stream` | `?url=...` (`Range` supported) | Proxies/streams a validated external media URL through local cache. |
| `GET` | `/api/media/telegram/status` | `?refresh=1` | Returns Telegram MTProto connection status, channel title, and catalog of available movies + active download progress. |
| `POST` | `/api/media/rooms/:code/telegram/:itemId/import` | `{ playNow? }` | Downloads a Telegram channel movie via parallel MTProto lanes, auto-remuxes if MKV/HEVC/DDP 5.1, and enqueues into the room. |
| `POST` | `/api/media/telegram/:itemId/pause` | — | Pauses an active Telegram movie download. |
| `POST` | `/api/media/telegram/:itemId/resume` | — | Resumes a paused Telegram movie download. |
| `POST` | `/api/media/telegram/:itemId/cancel` | — | Cancels an active/paused Telegram movie download immediately. |

---

### Listening Stats, Milestones & All-Time Room History (`/api/stats`)
*Requires authenticated user.*

| Method | Path | Query Params | Response |
| --- | --- | --- | --- |
| `GET` | `/api/stats` | `range` (`daily` \| `weekly` \| `monthly` \| `all`), `roomCode?` | `ListeningStatsResponse` (`summary`, `timeline`, `buddies`, `topSongs`, `topArtists`, `topRooms`, `availableRooms`). Returns `403` if `roomCode` is inaccessible. |
| `GET` | `/api/stats/milestones` | `roomCode?` | Returns user milestones and (when `roomCode` is given) room milestones (`1st`, `10th`, `25th`, `50th`, `100th`, ...). |
| `GET` | `/api/stats/room-history` | `roomCode` (required), `q?`, `page?`, `limit?` | Paginated, searchable all-time song history archive for an accessible room. |

---

### Per-Pair Nicknames (`/api/nicknames`)
*Requires authenticated user.*

| Method | Path | Rate Limit | Body | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/nicknames` | — | — | `{ seenByMe: NicknameEntry[], howOthersSeeMe: NicknameEntry[], peers: NicknamePeer[] }` |
| `PUT` | `/api/nicknames` | 60 / 1m | `{ viewerId, targetId, nickname }` | `{ viewerId, targetId, entry: NicknameEntry \| null, actorUserId, actorUsername }` |

- Strictly authorized for `actor.id === viewerId || actor.id === targetId` (`403` otherwise).
- Sending `nickname: ""` or `nickname === targetUsername` removes the custom override (`entry: null`).
- Emits live `nicknames:updated` exclusively to `viewerId` and `targetId`.

---

## Part 2: Socket.IO Real-Time Protocol

Socket.IO connects to the same origin with cookie credentials (`transports: ['websocket', 'polling']`, `pingInterval: 20_000`, `pingTimeout: 20_000`). The handshake runs the Express session middleware and rejects unauthenticated or disabled users with `UNAUTHORIZED`.

### Client -> Server Events

#### Clock Sync & Presence
| Event | Payload | Ack Response | Purpose |
| --- | --- | --- | --- |
| `sync:ping` | `{ clientSendTime: number }` | `{ clientSendTime, serverTime }` | NTP clock offset sample (also emits `sync:pong` if no ack). |
| `presence:get_directory` | — | `{ ok, members, outgoingRoomCodes, myStatus }` | Fetches viewer-scoped online members directory & user's own status. |
| `presence:set_status` | `{ availability?, customText?, showRoomActivity? }` | `{ ok, status }` | Updates availability (`online\|idle\|dnd\|invisible`), custom text, and room activity visibility. |
| `presence:update` | `{ tabActive, inChat, audioJoined? }` | — | Updates in-room presence & triggers auto-pause / auto-resume evaluation. |

#### Room Lifecycle, Rename & Join Requests
| Event | Payload | Ack Response | Purpose |
| --- | --- | --- | --- |
| `room:join` | `{ code, inviteId?, tabActive?, inChat? }` | `{ ok, state: RoomFullState }` or `{ ok: false, code: "INVITE_REQUIRED" \| ..., error }` | Joins room channel after verifying invite-only access (admin, creator, non-kicked member, invite, or approved pass). Returns full state including `offlineMembers`. |
| `room:leave` | — | — | Leaves current room channel & evaluates auto-pause. |
| `room:rename` | `{ name }` (`2–60` chars) | `{ ok, name }` | Room creator (`host`) or Admin renames the active room live. |
| `room:request_join` | `{ roomCode, targetUserId? }` | `{ ok, request, alreadyPending }` | Sends join request to the online room creator (`host`) or admins. |
| `room:join_request_respond` | `{ requestId, action: "approve" \| "decline" }` | `{ ok, action, request }` | **Room creator (`host`) or Admin only** approves or declines a pending join request. |

#### Playback, Queue, History & Likes
| Event | Payload | Ack Response | Permissions |
| --- | --- | --- | --- |
| `playback:play` | `{ clientEventId? }` | `{ ok }` | `canControlPlayback` (also marks caller `audioJoined = true`) |
| `playback:pause` | `{ clientEventId? }` | `{ ok }` | `canControlPlayback` (clears `autoPausedReason`) |
| `playback:seek` | `{ positionSec, clientEventId? }` | `{ ok }` | `canControlPlayback` |
| `playback:rate` | `{ playbackRate, clientEventId? }` | `{ ok, playbackRate }` | `canControlPlayback` (clamped `0.25x`–`5.0x`) |
| `playback:skip` | `{ clientEventId? }` | `{ ok }` | `canControlPlayback` (advances track + tops up Autoplay) |
| `playback:track_ended` | `{ trackId }` | — | Any room member (idempotent via `expectedTrackId`) |
| `playback:embed_error` | `{ trackId }` | — | Any room member (auto-skips unembeddable video + toast) |
| `playback:report_duration` | `{ trackId, durationSec }` | — | Any room member (backfills missing track duration) |
| `queue:play_now` | `{ trackId, clientEventId? }` | `{ ok }` | `canControlPlayback` |
| `queue:remove` | `{ trackId }` | `{ ok }` | `canControlPlayback` (tops up Autoplay if an Autoplay track was removed) |
| `queue:reorder` | `{ fromIndex, toIndex, clientEventId? }` | `{ ok }` | `canControlPlayback` |
| `queue:repeat` | `{ repeatMode: "off" \| "one" \| "all" }` | `{ ok }` | `canControlPlayback` |
| `queue:shuffle` | `{ shuffleEnabled: boolean }` | `{ ok }` | `canControlPlayback` |
| `history:replay` | `{ historyId, playNow?, clientEventId? }` | `{ ok, trackTitle, startedImmediately }` | `canControlPlayback` (if `playNow`) or `canAddTracks` |
| `history:remove` | `{ historyId }` | `{ ok }` | `canControlPlayback` |
| `history:clear` | `{}` | `{ ok }` | `canControlPlayback` |
| `track:toggle_like` | `{ youtubeId, title, artist?, durationSec? }` | `{ ok, liked }` | All active room members (Host, DJ, Listener) |

#### Autoplay Controls
| Event | Payload | Ack Response | Permissions |
| --- | --- | --- | --- |
| `autoplay:update` | `{ enabled?, mode?, moodHint?, allowRepeats?, minDurationSec?, maxDurationSec?, blockedArtists?, dislikedTracks? }` | `{ ok, autoplay }` | `canControlPlayback` |
| `autoplay:dislike` | `{ trackId?, blockArtist? }` | `{ ok, autoBlockedArtist }` | `canControlPlayback` (skips current track & updates Autoplay taste filters) |

#### Moderation, Chat & Reactions
| Event | Payload | Ack Response | Permissions / Throttle |
| --- | --- | --- | --- |
| `room:control_mode` | `{ controlMode: "everyone" \| "dj_only" }` | `{ ok }` | Host or Admin (`canManageRoom`) |
| `member:role` | `{ targetUserId, role: "dj" \| "listener" }` | `{ ok }` | Host or Admin (`canChangeMemberRole`) |
| `member:kick` | `{ targetUserId }` | `{ ok }` | Host or Admin (`canKickMember`) — works on both online and previously joined offline members; revokes invites & visibility. |
| `chat:send` | `{ body, clientMessageId?, replyToId?, lyricTag? }` | `{ ok }` | Room member; 400ms cooldown; requires text (1–500 chars) or `lyricTag` |
| `chat:edit` | `{ messageId, body }` | `{ ok, message }` | Message author only |
| `chat:delete` | `{ messageId }` | `{ ok, messageId }` | Message author, Room Host, or Global Admin |
| `reaction:send` | `{ emoji }` | `{ ok, throttled? }` | Room member; 180ms cooldown; validated Twemoji or personalised reaction token |

---

### Server -> Client Events

| Event | Scope | Payload | Description |
| --- | --- | --- | --- |
| `presence:directory` | Per-viewer tailored | `{ members: OnlineMemberPresence[] }` | Live online users with viewer-scoped room activity (hidden rooms are never leaked). |
| `presence:my_status` | User's sockets | `{ status: UserStatusPreference }` | Synchronizes the user's own status settings across tabs. |
| `rooms:updated` | All or targeted sockets | `{ at: number }` | Signals Lobby views to refresh their scoped room list (on create, rename, delete, invite, revoke, kick, or approval). |
| `room:renamed` | Room channel | `{ roomCode, name }` | Live-updates the active room's display title without refresh. |
| `room:playback` | Room channel | `{ playback: RoomPlaybackState, history: HistoryItem[] }` | Authoritative playback state, queue (manual + Autoplay lookahead), playback speed, and history. |
| `room:listeners` | Room channel | `{ listeners: RoomListener[], offlineMembers: RoomOfflineMember[], controlMode }` | Live online members, previously joined offline members (for creator/admin kick management), roles, and control mode. |
| `room:autoplay` | Room channel | `{ autoplay: AutoplayConfig }` | Updated Autoplay configuration, blocked artists, and dislikes. |
| `room:autoplay_status` | Room channel | `{ loading: boolean }` | Indicates when Autoplay is actively searching/populating upcoming picks. |
| `room:likes` | Room channel | `{ likes: TrackLikeRecord[] }` | Updated room song likes list. |
| `room:all_time_history_updated` | Room channel | `{ roomCode, storeAllTimeHistory }` | Syncs admin all-time song history toggle live. |
| `room:toast` | Room channel | `{ message, tone: "info" \| "warning" \| "error" }` | Transient room-wide notification (imports, renames, auto-pause/resume, skips, kicks, closures). |
| `room:my_role` | Target user's room sockets | `{ role: RoomRole }` | Instant notification when promoted to DJ or demoted to Listener. |
| `room:kicked` | All target user's sockets | `{ roomCode, roomName, reason }` | Removes a kicked user from the room view (if inside), clears pending invites for that room, and refreshes their Lobby. |
| `room:invite_received` | Invitee's sockets | `{ invite: RoomInvite }` | Live direct invitation banner + Lobby invite card. |
| `room:invite_revoked` | Invitee's sockets | `{ roomCode }` | Removes a revoked pending invitation and updates Lobby visibility. |
| `room:join_request_received` | Host/Admin sockets | `{ request: RoomJoinRequest }` | Live join request banner for the room creator or admins. |
| `room:join_requests_sync` | Joining socket | `{ roomCode, requests: RoomJoinRequest[] }` | Syncs currently pending join requests upon entering/leaving a room. |
| `room:join_request_resolved` | Room channel | `{ requestId, roomCode, action, responderUsername }` | Clears handled join request across all approver tabs. |
| `room:join_request_result` | Requester's sockets | `{ requestId, roomCode, roomName, action, responderUsername }` | Delivers approval/decline decision so requester can immediately enter. |
| `room:outgoing_join_requests` | Requester's sockets | `{ roomCodes: string[] }` | Keeps requester's pending request button states synced across tabs. |
| `playlist:import_progress` | Importer's sockets | `PlaylistImportProgress` | Live progress updates (`fetching` -> `matching` -> `done`/`error`) for playlist & batch imports. |
| `chat:message` | Room channel | `ChatMessage` | New chat message (with optional `replyTo` and `lyricTag`). |
| `chat:message_edited` | Room channel | `{ message: ChatMessage }` | Live edited message update with `editedAt`. |
| `chat:message_deleted` | Room channel | `{ messageId }` | Live message removal. |
| `chat:user_renamed` | Room channel | `{ userId, username }` | Updates displayed usernames in chat history when an account is renamed. |
| `reaction:burst` | Room channel | `ReactionEvent` | Triggers animated floating emoji or personalised reaction burst. |
| `nicknames:updated` | Viewer & Target sockets only | `NicknameUpdateEvent` | Live per-pair nickname upsert or removal. |
| `auth:user_updated` | User's sockets | `{ user: AuthUser }` | Syncs account username change across all open tabs. |
| `auth:revoked` | Target user's sockets | `{ reason }` | Sent immediately before forced disconnect on disable, delete, or password reset. |
