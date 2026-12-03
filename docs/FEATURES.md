# PulseRoom — Complete Feature & Functional Guide

This guide walks through how every feature in **PulseRoom** behaves from the user's perspective and how the UI components connect to the backend.

---

## 1. Authentication, Profiles & Top Navigation

- **Sign In & First-Run Admin Setup (`AuthView.tsx`)**:
  - PulseRoom is private/invite-only — there is no public signup form.
  - On a fresh database without `ADMIN_USERNAME`/`ADMIN_PASSWORD`, a one-time **Create Admin Account** form appears and permanently locks after creation.
- **Top Bar (`TopBar.tsx`)**:
  - Quick navigation between **Rooms** (Lobby), **Live Room** (when active), **Stats**, and **Admin** (administrators only).
  - Light/dark theme switcher (`useTheme.ts`).
  - Profile dropdown with **Availability & Custom Status** (`UserStatusPopover.tsx`), **Nicknames** (`NicknamesModal.tsx`), **Change Username** (`ChangeUsernameModal.tsx`), and **Sign Out**.
- **Reconnection Handling (`ReconnectingOverlay.tsx`)**:
  - If the server restarts or wakes from a Render free-tier cold start, an overlay automatically tracks exponential reconnect backoff and restores the user's active room state once connected.

---

## 2. Lobby, Online Members & Room Discovery

- **Active Rooms (`LobbyView.tsx`)**:
  - Lists all persisted rooms with live listener counts, currently playing track title/playing indicator, lock badge (for password-protected rooms), and Host display name.
  - Supports **Create Room** (room name, optional password, and initial control mode: `Everyone` or `Host & DJs only`), **Join by 6-Character Code**, and **Delete Room** (Host/Admin).
  - Accessible room cards include a **Queue** button that opens `AddMusicModal` pre-targeted to that room, letting users queue songs without leaving the Lobby.
- **Online Members Directory (`OnlineMembersPanel.tsx`)**:
  - Displays all currently online (non-invisible) members with their availability dot (`Online`, `Idle`, `Do Not Disturb`), custom status text, and live room/track activity (when enabled).
  - Provides one-click **Join** (for open rooms), **Request to Join** (for locked rooms), and quick **Nickname** editing for any member.

---

## 3. Room Stage: Audio, Video & Synced Lyrics

Inside `RoomView.tsx`, listeners can toggle between three synchronized stage modes (persisted via `playerViewMode.ts`):

1. **Audio Mode**: Clean album-artwork focused stage with playback controls, seek bar, volume slider, Autoplay toggle & settings trigger, Like / Not Interested buttons, and Send-to-Room action.
2. **Video Mode**: Embedded official YouTube IFrame player (`YouTubeSyncPlayer.tsx`) synced seamlessly to the shared server clock.
3. **Lyrics Mode (`LyricsStage.tsx`)**:
   - Fetches synced (LRC) or plain lyrics from LRCLIB and groups lines into numbered verses (`Verse 1`, `Verse 2`, ...).
   - **Live Auto-Scroll & Highlight**: Automatically highlights the active lyric line as playback advances; listeners can toggle `Auto-scroll` or jump/search verses manually.
   - **Tag in Chat**: Every verse card includes a **Tag in chat** button that attaches a formatted lyric quote card (with song title, artist, verse label, and timestamp) directly to the Room Chat composer.
   - **Language Selector & Smart Default**:
     - Defaults to **`Auto (Eng / Hindi / Hinglish)`**: displays English or Hindi natively when available, and automatically translates/transliterates other languages (such as Korean, Japanese, Spanish, etc.) into **Hinglish** (Roman Hindi).
     - Supports **20 language choices**: `Auto`, `Original`, `Hinglish`, `English`, `Hindi`, `Spanish`, `French`, `Korean`, `Japanese`, `Arabic`, `Portuguese`, `German`, `Punjabi`, `Tamil`, `Telugu`, `Chinese`, `Russian`, `Italian`, `Turkish`, and `Indonesian`.
     - Translated lines display the translated text prominently with the original lyric as a subtle reference subline beneath it. If translation is temporarily unavailable, a retry banner is shown.

### One-Time Audio Unlock & Auto-Pause
- Upon entering a room, browsers require a user click before unmuted audio can play. Clicking **"Tap to join the music"** unlocks the YouTube player, jumps straight to the synchronized timestamp, and marks the listener as `audioJoined`.
- If nobody has joined the music audio (or everyone leaves the room), PulseRoom automatically pauses playback and displays an Auto-Pause status badge (`Auto-paused · no one has joined the music` / `Auto-paused while room was empty`). As soon as the first listener joins the music, playback automatically resumes.

---

## 4. Queue, History, Likes & Cross-Room Queueing

Inside `QueuePanel.tsx` (with three tabs: `Up Next`, `History`, `Liked`):
- **Now Playing Card**: Pinned at the top of `Up Next` showing the currently playing track, live playing/paused badge, attribution (with custom nickname resolution), Autoplay reason badge (if auto-selected), and a **Send to another room** button.
- **Upcoming Queue + Autoplay Lookahead**:
  - Manually queued songs appear first (`#1`, `#2`, ...) with drag/arrow reordering, `Play Now`, `Send to another room`, and `Remove` actions.
  - When Autoplay is enabled, up to **3 upcoming Autoplay tracks** appear cleanly below manual additions with an `Autoplay` badge and reason label (e.g., `Mood · chill`, `Similar to ...`). Adding a manual track automatically places it ahead of upcoming Autoplay picks.
- **History Tab**: Lists up to 50 recently played tracks with one-click **Play Now**, **Add to Queue**, **Send to another room**, **Remove**, and **Clear History**.
- **Liked Tab**: Displays songs liked by room members (`track:toggle_like`), showing who liked each song and feeding directly into the room's Autoplay taste profile.
- **Adding Music (`AddMusicModal.tsx` & `SendToRoomModal.tsx`)**:
  - **Search Tab**: Live YouTube search with one-click **Add to Queue** or **Play Now**.
  - **Link / Playlist Tab**: Paste any YouTube video/playlist URL or Spotify track/album/playlist URL; multi-track imports stream real-time progress bars via Socket.IO.
  - **Track List Tab**: Paste multiple song names (one per line) for batch YouTube matching.
  - **Target Room Selector**: Choose either the current room or any other accessible room directly inside `AddMusicModal`, or click the **Send** button on any track in Now Playing / Queue / History to open `SendToRoomModal` and queue it into another room in one click.

---

## 5. Autoplay Studio (`AutoplaySettingsModal.tsx`)

Accessible from the playback bar whenever Autoplay is enabled or being configured:
- **Mode**:
  - **Similar**: Balances room history and liked artists with fresh neighboring tracks.
  - **Discovery**: Prioritizes new artists not recently played in the room.
  - **Familiar**: Leans toward artists from room history and online members' likes.
- **Mood / Vibe Hint**: Free-text or quick-chip mood steering (e.g., `chill`, `late night`, `upbeat`, `romantic`, `bollywood`, `synthwave`, `workout`) that actively drives parallel search queries and candidate ranking.
- **Duration Filters & Repeats**: Configure `minDurationSec` / `maxDurationSec` and whether past tracks may repeat.
- **Taste Feedback**: Manage **Blocked Artists** and **Disliked Tracks** (populated via the **Not interested** button on Now Playing), with one-click unblock/remove controls.

---

## 6. Room Chat & Live Reactions

- **Persistent Room Chat (`ChatPanel.tsx`)**:
  - Threaded **Replies** quoting the parent author and message preview.
  - **Inline Editing** (by the original sender, persisting an `(edited)` badge).
  - **Message Deletion** (by the sender, Room Host, or Admin).
  - **Tagged Lyric Verse Cards** inserted directly from `LyricsStage.tsx`.
  - Real-time notification chimes (`sound.ts`, `notificationSound.ts`) for incoming messages when the tab or chat pane isn't focused.
- **Floating Reactions (`ReactionPicker.tsx`)**:
  - Quick emoji bar + expanded picker sending throttled `reaction:burst` animations across everyone in the room.

---

## 7. Per-User Editable Nicknames (`NicknamesModal.tsx` & `NicknameContext.tsx`)

PulseRoom supports **per-pair custom display names** so every user can have a distinct nickname with every other user:
- **Two Views in the Nicknames Modal**:
  1. **Names I see**: Customize how each member's name appears to **you**.
  2. **How others see me**: Customize how **your** name appears to each specific member.
- **Bidirectional Editing**: Both the viewer and the target user can edit or reset (clear) their shared pair's nickname at any time.
- **Everywhere Live**: Updates propagate instantaneously via `nicknames:updated` to Lobby Online Members, Room People, Room Chat (messages & replies), Now Playing, Queue, History, Invites, and Join Requests.

---

## 8. Room Controls, Invites & Join Requests

- **Listeners & Moderation (`ListenersPanel.tsx`)**:
  - Shows every connected listener with role badge (`Host`, `DJ`, `Listener`), live presence indicator (`On screen`, `In chat`, `Away`, `Audio joined`), availability, and custom status.
  - Hosts (and Admins) can toggle **Playback Controls** (`Everyone` vs. `Host & DJs only`), promote/demote **DJ** roles, and **Kick** members.
- **Direct Invitations (`InviteRoomModal.tsx`, `InviteNotificationBanner.tsx`)**:
  - Searchable user picker showing who is online, already in the room, or already invited.
  - Invitees receive a live top banner with **Accept & Join** (bypasses room password) or **Decline**.
- **Join Requests (`JoinRequestNotificationBanner.tsx`)**:
  - Outsiders trying to enter a password-protected room can click **Request to Join**; online Hosts/DJs see an instant Approve/Decline banner.

---

## 9. Listening Analytics (`StatsView.tsx`)

- **Timeframe Switcher**: `Daily`, `Weekly`, `Monthly`, and `All Time`.
- **Room Scope Filter**: Filter analytics across **All Rooms** or any individual room you belong to.
- **Metrics & Visualizations**:
  - KPI summary: Total Listening Time, Listened Together Time & Percentage, Solo Time, Tracks Played, Liked Tracks, Active Days, Current & Longest Daily Streaks.
  - Interactive **Activity Timeline** (daily bars for Daily/Weekly/Monthly; 12-month bars for All Time) splitting together vs. solo listening time.
  - **Listening Buddies** leaderboard showing top co-listeners and shared rooms.
  - **Top Songs**, **Top Artists**, and **Top Rooms** breakdowns.

---

## 10. Admin Console (`AdminPanel.tsx`)

Available only to accounts with `role === 'admin'`:
- **Create User Accounts** (choose `user` or `admin` role).
- **Live Presence Table**: View every registered account, online indicator, and the exact room they are currently listening in.
- **Account Lifecycle Controls**: Rename users (synced live across sockets), reset passwords, disable/re-enable accounts, or delete accounts (immediately revoking sessions and disconnecting sockets).
