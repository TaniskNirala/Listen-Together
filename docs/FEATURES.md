# PulseRoom — Complete Feature & Functional Guide

This guide walks through how every feature in **PulseRoom** behaves from the user's perspective and how the UI components connect to the backend.

---

## 1. Authentication, Profiles, PWA & Top Navigation

- **Sign In & First-Run Admin Setup (`AuthView.tsx`)**:
  - PulseRoom is private/invite-only — there is no public signup form.
  - On a fresh database without `ADMIN_USERNAME`/`ADMIN_PASSWORD`, a one-time **Create Admin Account** form appears and permanently locks after creation.
- **Top Bar (`TopBar.tsx`)**:
  - Quick navigation between **Rooms** (Lobby), **Live Room** (when active), **Stats**, and **Admin** (administrators only).
  - **PWA Install Button (`PWAInstallButton.tsx`)**: Prompts supported browsers to install PulseRoom as a standalone desktop/mobile app.
  - Light/dark theme switcher (`useTheme.ts`).
  - Profile dropdown with **Availability & Custom Status** (`UserStatusPopover.tsx`), **Nicknames** (`NicknamesModal.tsx`), **Change Username** (`ChangeUsernameModal.tsx`), and **Sign Out**.
- **Reconnection Handling (`ReconnectingOverlay.tsx`)**:
  - If the server restarts or wakes from a Render free-tier cold start, an overlay automatically tracks exponential reconnect backoff and restores the user's active room state once connected.

---

## 2. Lobby, Invite-Only Rooms & Online Members

- **Scoped Room Directory (`LobbyView.tsx`)**:
  - Rooms require **no passwords** and are strictly **invite-only by their creator**.
  - **Administrators** see **All Rooms (Admin)** across the entire server.
  - **Standard users** see **Your Rooms** — exclusively rooms they **created**, **were invited to**, or **have joined**. Rooms belonging to other users stay completely hidden unless an invitation is sent.
  - Room cards display the room title, 6-character code, host name, access status (`Created by you`, `Invited`, `Joined`), live listener count, playback control mode, and current track.
  - **Creator & Admin Actions on Lobby Cards**:
    - **Rename** (pencil button -> opens `RenameRoomModal.tsx` to update the room name live).
    - **Invite** (opens `InviteRoomModal.tsx` directly from the Lobby to invite users or revoke pending invites).
    - **Delete** (trash icon to delete the room).
  - **Create Room**: Enter a room name (`2–60` chars) and choose playback control mode (`Everyone` or `Host & DJs only`) — no password needed.
  - **Join by Code or Link**: Paste a 6-character code or room URL. If you have not been invited (or were kicked), PulseRoom displays a clear invite-only error instead of letting outsiders in.
  - **Pending Invitations Panel**: When a creator invites you, an invite card appears at the top of the Lobby (as well as in the live banner) with **Join room** and **Decline** buttons.
  - **Quick Cross-Room Queue**: Accessible room cards include a **Queue** button that opens `AddMusicModal` pre-targeted to that room.
- **Online Members Directory (`OnlineMembersPanel.tsx`)**:
  - Displays currently online (non-invisible) members with availability dot (`Online`, `Idle`, `Do Not Disturb`), custom status text, and live room/track activity — **scoped to rooms the viewer is allowed to see**, so hidden rooms are never exposed.
  - Provides **Join**, **Request to Join**, and quick **Nickname** editing for any member.

---

## 3. Room Stage: Audio, Video, Movies & Synced Lyrics

Inside `RoomView.tsx`, listeners can toggle between three synchronized stage modes (persisted via `playerViewMode.ts`) plus an **Expand** theater mode:

1. **Audio Mode**: Clean album-artwork focused stage with playback controls, seek bar, synchronized **Playback Speed** (`0.25x`–`5x`) and **Quality** popovers (`PlaybackControlsPopover.tsx`), local volume slider, Autoplay toggle & settings trigger, Like / Not Interested buttons, and Send-to-Room action.
2. **Video Mode**: Synchronized YouTube IFrame player or HTML5 `<video>` player (`YouTubeSyncPlayer.tsx`) for YouTube videos, uploaded movies, direct video URLs, local synced files, and Telegram channel movies.
3. **Lyrics Mode (`LyricsStage.tsx`)**:
   - Fetches synced (LRC) or plain lyrics from LRCLIB and groups lines into numbered verses (`Verse 1`, `Verse 2`, ...).
   - **Live Auto-Scroll & Highlight**: Highlights the active lyric line as playback advances; toggle `Auto-scroll` or jump/search verses manually.
   - **Tag in Chat**: Every verse card includes a **Tag in chat** button that attaches a formatted lyric quote card (song title, artist, verse label, timestamp) directly to the Room Chat composer.
   - **Language Selector & Smart Default**:
     - Defaults to **`Auto (Eng / Hindi / Hinglish)`**: displays English or Hindi natively, and automatically translates/transliterates other languages into **Hinglish** (Roman Hindi).
     - Supports **20 language choices**: `Auto`, `Original`, `Hinglish`, `English`, `Hindi`, `Spanish`, `French`, `Korean`, `Japanese`, `Arabic`, `Portuguese`, `German`, `Punjabi`, `Tamil`, `Telugu`, `Chinese`, `Russian`, `Italian`, `Turkish`, and `Indonesian`.

### One-Time Audio Unlock & Auto-Pause
- Clicking **"Tap to join the music"** unlocks browser audio, jumps straight to the synchronized timestamp, and marks the listener as `audioJoined`.
- If nobody has unlocked audio or everyone leaves, PulseRoom automatically pauses playback and resumes as soon as the first listener joins audio (never overriding a manual pause).

---

## 4. Queue, Multi-Source Media, History, Likes & Cross-Room Queueing

Inside `QueuePanel.tsx` (`Up Next`, `History`, `Liked`):
- **Now Playing Card**: Pinned at the top of `Up Next` with live playing/paused badge, attribution (with nickname resolution), Autoplay reason badge, and **Send to another room**.
- **Upcoming Queue + Autoplay Lookahead**:
  - Manually queued items appear first with reordering, `Play Now`, `Send to another room`, and `Remove` actions.
  - When Autoplay is enabled, up to **3 upcoming Autoplay tracks** appear below manual items; manual additions always jump ahead of Autoplay picks.
- **History & Liked Tabs**: Replay, queue, send, or clear up to 50 recent tracks, and browse songs liked by room members (`track:toggle_like`).
- **Adding Music & Movies (`AddMusicModal.tsx` & `SendToRoomModal.tsx`)**:
  - **Search Tab**: Live YouTube search with one-click **Add to Queue** or **Play Now**.
  - **Link Tab**: Paste any YouTube video/playlist URL, Spotify track/album/playlist URL, or direct MP4/WebM/audio URL.
  - **Upload Tab**: Upload video/audio files up to `1 GB` (MKV/HEVC/DDP 5.1 automatically converts to smooth browser-ready MP4) or start a **Local File Sync** session where every member selects the same local movie file from disk with zero upload wait.
  - **Telegram Tab**: Browse movies forwarded to your configured private Telegram channel, start parallel MTProto downloads with live speed & progress bars, **Pause / Resume / Cancel** transfers, and click **Load & Play** or **Queue**.
  - **List Tab**: Paste multiple song names (one per line) for batch YouTube matching.
  - **Target Room Selector**: Queue into the current room or any other room you have access to.

---

## 5. Autoplay Studio (`AutoplaySettingsModal.tsx`)

- **Modes**: `Similar`, `Discovery` (fresh artists), and `Familiar` (room history & member likes).
- **Mood / Vibe Hint**: Free-text or quick-chip mood steering (`chill`, `late night`, `upbeat`, `romantic`, `bollywood`, `synthwave`, `workout`, etc.).
- **Duration Filters & Repeats**: Configure min/max track lengths and repeat policy.
- **Taste Feedback**: Manage **Blocked Artists** and **Disliked Tracks** (populated via **Not interested**).

---

## 6. Room Chat, Bundled Vector Emojis & Personalised Reactions

- **Persistent Room Chat (`ChatPanel.tsx`)**:
  - Threaded **Replies**, **Inline Editing** (`(edited)`), **Message Deletion** (author, Host, or Admin), and **Tagged Lyric Verse Cards**.
  - Chat messages render bundled Twemoji vector SVGs (`EmojiGlyph.tsx`) so emojis look crisp and consistent across Windows, macOS, Linux, Android, and iOS.
  - Real-time notification chimes (`sound.ts`, `notificationSound.ts`) when the tab or chat pane isn't focused.
- **Reactions (`ReactionPicker.tsx`, `reactionStyles.ts`)**:
  - Compact quick-react bar with top emoji reactions; the expanded picker provides **110+ categorized vector emojis** plus **Personalised Reactions** (*I Love You*, *Us*, *Relatable*, *Dikho Seekho Kuch*, *Aap*, *Tu*, *Kya Baat*, *Dil Se*).
  - Reactions animate only when sent in live bursts (tailored animations for laughing, fire, love, sob, party, and shock reactions) rather than looping constantly in the picker.

---

## 7. Per-User Editable Nicknames (`NicknamesModal.tsx` & `NicknameContext.tsx`)

- **Two Views**: **Names I see** (how each member appears to you) and **How others see me** (how your name appears to each specific member).
- **Bidirectional Editing**: Both users in a pair can edit or reset their shared nickname at any time, synced instantaneously across Lobby, People, Chat, Queue, History, and Invites.

---

## 8. Room Management: Rename, Invites, Join Requests & Kick

- **Room Header & Rename (`RoomView.tsx`, `RenameRoomModal.tsx`)**:
  - Room creators (`host`) and admins see a **Rename** button next to the room title and an **Invite** button in the header.
  - Renaming updates the title instantaneously for everyone in the room and in the Lobby.
- **People & Moderation (`ListenersPanel.tsx`)**:
  - Lists every online listener with role badge (`Host`, `DJ`, `Listener`), live presence indicator (`On screen`, `In chat`, `Away`, `Audio joined`), availability, and custom status.
  - Creators and admins can toggle **Playback Controls** (`Everyone` vs. `Host & DJs only`), promote/demote **DJ** roles, and click **Kick** on any online listener.
  - **Joined Earlier · Offline Section**: Creators and admins also see previously joined members who are currently offline, with a **Kick** button to revoke their room membership and hide the room from their Lobby at any time.
  - Kicking a user immediately removes them from the room, revokes any pending invites, removes the room from their Lobby, and blocks re-joining unless the creator or an admin re-invites them.
- **Direct Invitations (`InviteRoomModal.tsx`, `InviteNotificationBanner.tsx`)**:
  - Strictly available to the **room creator (host)** and **admins**.
  - Searchable user picker showing who is online, already in the room, or already invited — with a **Revoke** button to cancel pending invites and full support for re-inviting previously kicked users.
  - Invitees receive a live banner with **Join room** or **Decline**.
- **Join Requests (`JoinRequestNotificationBanner.tsx`)**:
  - Users can send a join request to an online room; strictly the room creator or an admin receives the **Approve / Decline** banner.

---

## 9. Listening Analytics, Milestones & All-Time Room History (`StatsView.tsx`)

- **Timeframe Switcher**: `Daily`, `Weekly`, `Monthly`, and `All Time`, filterable across **All Rooms** or any individual accessible room.
- **KPIs & Charts**: Total Listening Time, Listened Together Time & Percentage, Solo Time, Tracks Played, Liked Tracks, Active Days, Current & Longest Streaks, interactive Activity Timeline, **Listening Buddies**, **Top Songs**, **Top Artists**, and **Top Rooms**.
- **Song Milestones (`StatsMilestonesPanel.tsx`)**: Celebrates your **1st, 10th, 25th, 50th, 100th, 250th, 500th, 1000th...** songs played across your profile and inside each room.
- **All-Time Room History (`StatsRoomHistoryPanel.tsx`)**: When enabled by an administrator for a room, lets members search and paginate through every song ever played in that room.

---

## 10. Admin Console (`AdminPanel.tsx`)

Available only to accounts with `role === 'admin'`:
- **Create User Accounts** (`user` or `admin` role).
- **Live Presence Table**: View every registered account, online indicator, and current room.
- **Account Lifecycle Controls**: Rename users (synced live across sockets), reset passwords, disable/re-enable accounts, or delete accounts (immediately revoking sessions and disconnecting sockets).
- **Rooms & All-Time History**: View all rooms across PulseRoom and toggle permanent per-room all-time song history archiving.
