# PulseRoom — REST API & Socket.IO Reference

Complete protocol reference for PulseRoom's HTTP REST endpoints and real-time Socket.IO events.

---

## Global Conventions

- **Authentication**: Cookie-based session (`pulseroom.sid`). Every `/api/*` route except `/api/auth/setup-status`, `/api/auth/setup-admin`, `/api/auth/login`, and `/api/auth/logout` requires an authenticated, non-disabled user (`401` otherwise).
- **CSRF Header**: All state-changing HTTP requests (`POST`, `PUT`, `PATCH`, `DELETE`) to `/api/*` must include `X-Requested-With: XMLHttpRequest` (or a same-origin `Origin` header).
- **Content Type**: JSON (`application/json`, max body `256kb`).
- **Error Format**: `{ "error": "Human-readable error message." }`

---

## Part 1: HTTP REST API

### Health Check

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Lightweight memory-only liveness probe (does not query Postgres). Returns `{ status: "ok", uptimeSec }`. |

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

---

### Rooms & Cross-Room Queueing (`/api/rooms`)
*Requires authenticated user.*

| Method | Path | Body / Query | Response | Notes |
| --- | --- | --- | --- | --- |
| `GET` | `/api/rooms` | — | `{ rooms: RoomSummary[] }` | Includes per-room `canAddToQueue` flag computed for the signed-in actor. |
| `POST` | `/api/rooms` | `{ name, password?, controlMode?: "everyone" \| "dj_only" }` | `201 { room }` | Creates room with unique 6-char code and assigns creator as `host`. |
| `DELETE` | `/api/rooms/:code` | — | `{ ok: true }` | Host or Admin only (`403`). Broadcasts closure toast & refreshes online directory. |
| `POST` | `/api/rooms/:code/tracks` | `{ input?, resolvedTrack?, playNow?, importId? }` | `201 { roomCode, roomName, addedCount, tracks, playedNow, playlistTitle?, truncated, failedCount, maxPlaylistImport }` | Enforces `canAddTracksToRoom` (allows authorized cross-room queueing; blocks remote `playNow` unless current member/host/DJ). Emits live `playlist:import_progress`. Returns `422 { error, fallbackPasteSupported }` if unresolvable. |
| `POST` | `/api/rooms/:code/batch-tracks` | `{ lines, importId? }` | `201 { roomCode, roomName, addedCount, failedCount, tracks }` | Parses newline-separated song names (up to `MAX_PLAYLIST_IMPORT`), matches each on YouTube, enqueues before Autoplay lookahead. |
| `GET` | `/api/rooms/:code/invitable-users` | `?q=...` | `{ users: InvitableUser[] }` | Active room members only (`403`). Lists users with `online`, `alreadyInRoom`, `alreadyInvited`. |
| `POST` | `/api/rooms/:code/invites` | `{ targetUserId }` | `201 { ok: true, invite, targetUsername }` | Active room members only. Persists invite & pushes live `room:invite_received` to target. |

---

### Invitations (`/api/invites`)
*Requires authenticated user.*

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| `GET` | `/api/invites` | — | `{ invites: RoomInvite[] }` (pending invites for current user) |
| `POST` | `/api/invites/:id/respond` | `{ action: "accept" \| "decline" }` | `{ ok: true, action, ... }` |

---

### Music Search & Lyrics (`/api/music`)
*Requires authenticated user.*

| Method | Path | Query Params | Response |
| --- | --- | --- | --- |
| `GET` | `/api/music/search` | `q` (1–160 chars), `limit` (1–12, default `6`) | `{ results: ResolvedTrackMetadata[] }` |
| `GET` | `/api/music/lyrics` | `title` (required), `artist?`, `durationSec?`, `youtubeId?`, `lang?` (default `'auto'`) | `{ lyrics: LyricsPayload }` |

Supported `lang` values: `auto`, `original`, `hinglish`, `en`, `hi`, `es`, `fr`, `ko`, `ja`, `ar`, `pt`, `de`, `pa`, `ta`, `te`, `zh`, `ru`, `it`, `tr`, `id`.

---

### Listening Stats (`/api/stats`)
*Requires authenticated user.*

| Method | Path | Query Params | Response |
| --- | --- | --- | --- |
| `GET` | `/api/stats` | `range` (`daily` \| `weekly` \| `monthly` \| `all`, default `daily`), `roomCode?` | `ListeningStatsResponse` (`summary`, `timelineMode`, `timeline`, `buddies`, `topSongs`, `topArtists`, `topRooms`, `availableRooms`, `generatedAt`). Returns `403` if `roomCode` belongs to a room the user is not a non-kicked member of. |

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
| `presence:get_directory` | — | `{ ok, members, outgoingRoomCodes, myStatus }` | Fetches current global online members & user's own status. |
| `presence:set_status` | `{ availability?, customText?, showRoomActivity? }` | `{ ok, status }` | Updates availability (`online\|idle\|dnd\|invisible`), custom text, and room activity visibility. |
| `presence:update` | `{ tabActive, inChat, audioJoined? }` | — | Updates in-room presence & triggers auto-pause / auto-resume evaluation. |

#### Room Lifecycle & Join Requests
| Event | Payload | Ack Response | Purpose |
| --- | --- | --- | --- |
| `room:join` | `{ code, password?, inviteId?, tabActive?, inChat? }` | `{ ok, state: RoomFullState }` or `{ ok: false, code?, error }` | Joins room channel, validates password/invite/approval, returns complete state snapshot. |
| `room:leave` | — | — | Leaves current room channel & evaluates auto-pause. |
| `room:request_join` | `{ roomCode, targetUserId? }` | `{ ok, request, alreadyPending }` | Sends knock/join request to online approvers in a protected room. |
| `room:join_request_respond` | `{ requestId, action: "approve" \| "decline" }` | `{ ok, action, request }` | Host/DJ approves or declines a pending join request. |

#### Playback, Queue, History & Likes
| Event | Payload | Ack Response | Permissions |
| --- | --- | --- | --- |
| `playback:play` | `{ clientEventId? }` | `{ ok }` | `canControlPlayback` (also marks caller `audioJoined = true`) |
| `playback:pause` | `{ clientEventId? }` | `{ ok }` | `canControlPlayback` (clears `autoPausedReason`) |
| `playback:seek` | `{ positionSec, clientEventId? }` | `{ ok }` | `canControlPlayback` |
| `playback:skip` | `{ clientEventId? }` | `{ ok }` | `canControlPlayback` (advances track + tops up Autoplay) |
| `playback:track_ended` | `{ trackId }` | — | Any room member (idempotent via `expectedTrackId`) |
| `playback:embed_error` | `{ trackId }` | — | Any room member (auto-skips unembeddable video + toast) |
| `playback:report_duration` | `{ trackId, durationSec }` | — | Any room member (backfills missing track duration from YouTube player) |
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
| `member:kick` | `{ targetUserId }` | `{ ok }` | Host or Admin (`canKickMember`) |
| `chat:send` | `{ body, clientMessageId?, replyToId?, lyricTag? }` | `{ ok }` | Room member; 400ms cooldown; requires text (1–500 chars) or `lyricTag` |
| `chat:edit` | `{ messageId, body }` | `{ ok, message }` | Message author only |
| `chat:delete` | `{ messageId }` | `{ ok, messageId }` | Message author, Room Host, or Global Admin |
| `reaction:send` | `{ emoji }` | `{ ok, throttled? }` | Room member; 180ms cooldown; validated emoji |

---

### Server -> Client Events

| Event | Scope | Payload | Description |
| --- | --- | --- | --- |
| `presence:directory` | Global broadcast | `{ members: OnlineMemberPresence[] }` | Live directory of visible online users and their current room/track activity. |
| `presence:my_status` | User's sockets | `{ status: UserStatusPreference }` | Synchronizes the user's own status settings across tabs. |
| `room:playback` | Room channel | `{ playback: RoomPlaybackState, history: HistoryItem[] }` | Authoritative playback state, queue (manual + Autoplay lookahead), and history. |
| `room:listeners` | Room channel | `{ listeners: RoomListener[], controlMode }` | Live room member list, roles, presence flags, and control mode. |
| `room:autoplay` | Room channel | `{ autoplay: AutoplayConfig }` | Updated Autoplay configuration, blocked artists, and dislikes. |
| `room:autoplay_status` | Room channel | `{ loading: boolean }` | Indicates when Autoplay is actively searching/populating upcoming picks. |
| `room:likes` | Room channel | `{ likes: TrackLikeRecord[] }` | Updated room song likes list. |
| `room:toast` | Room channel | `{ message, tone: "info" \| "warning" \| "error" }` | Transient room-wide notification (imports, auto-pause/resume, skips, kicks, closures). |
| `room:my_role` | Target user's room sockets | `{ role: RoomRole }` | Instant notification when promoted to DJ or demoted to Listener. |
| `room:kicked` | Target user's room sockets | `{ roomCode, reason }` | Notifies and removes a kicked user from the room view. |
| `room:invite_received` | Invitee's sockets | `{ invite: RoomInvite }` | Live direct invitation banner. |
| `room:join_request_received` | Room approvers' sockets | `{ request: RoomJoinRequest }` | Live knock/join request banner for Host/DJs. |
| `room:join_requests_sync` | Joining socket | `{ roomCode, requests: RoomJoinRequest[] }` | Syncs currently pending join requests upon entering/leaving a room. |
| `room:join_request_resolved` | Room channel | `{ requestId, roomCode, action, responderUsername }` | Clears handled join request across all approver tabs. |
| `room:join_request_result` | Requester's sockets | `{ requestId, roomCode, roomName, action, responderUsername }` | Delivers approval/decline decision so requester can immediately enter. |
| `room:outgoing_join_requests` | Requester's sockets | `{ roomCodes: string[] }` | Keeps requester's pending request button states synced across tabs. |
| `playlist:import_progress` | Importer's sockets | `PlaylistImportProgress` | Live progress updates (`fetching` -> `matching` -> `done`/`error`) for playlist & batch imports. |
| `chat:message` | Room channel | `ChatMessage` | New chat message (with optional `replyTo` and `lyricTag`). |
| `chat:message_edited` | Room channel | `{ message: ChatMessage }` | Live edited message update with `editedAt`. |
| `chat:message_deleted` | Room channel | `{ messageId }` | Live message removal. |
| `chat:user_renamed` | Room channel | `{ userId, username }` | Updates displayed usernames in chat history when an account is renamed. |
| `reaction:burst` | Room channel | `ReactionEvent` | Triggers floating emoji burst animation. |
| `nicknames:updated` | Viewer & Target sockets only | `NicknameUpdateEvent` | Live per-pair nickname upsert or removal. |
| `auth:user_updated` | User's sockets | `{ user: AuthUser }` | Syncs account username change across all open tabs. |
| `auth:revoked` | Target user's sockets | `{ reason }` | Sent immediately before forced disconnect on disable, delete, or password reset. |
