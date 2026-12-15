export type GlobalRole = 'admin' | 'user';
export type RoomRole = 'host' | 'dj' | 'listener';
export type ControlMode = 'everyone' | 'dj_only';
export type RepeatMode = 'off' | 'one' | 'all';
export type TrackSource = 'youtube' | 'spotify' | 'direct';

export interface AuthUser {
  id: number;
  username: string;
  role: GlobalRole;
  disabled: boolean;
  createdAt?: string;
}

export interface AdminUserRecord extends AuthUser {
  online: boolean;
  currentRoomCode: string | null;
  currentRoomName: string | null;
}

export type AutoplayMode = 'similar' | 'discovery' | 'familiar' | 'liked';

export interface AutoplayDislike {
  youtubeId: string;
  title: string;
  artist: string;
  dislikedAt: string;
}

export interface AutoplayConfig {
  enabled: boolean;
  mode: AutoplayMode;
  moodHint: string;
  allowRepeats: boolean;
  minDurationSec: number;
  maxDurationSec: number;
  blockedArtists: string[];
  dislikedTracks: AutoplayDislike[];
}

export interface Track {
  id: string;
  youtubeId: string;
  title: string;
  artist: string;
  durationSec: number;
  thumbnailUrl: string;
  source: TrackSource;
  sourceUrl: string;
  mediaKind?: 'video' | 'audio';
  fileSizeBytes?: number;
  originalFilename?: string;
  matchedVia?: 'youtube';
  addedByUserId: number | null;
  addedByUsername: string;
  addedAt: string;
  autoplay?: boolean;
  autoplayReason?: string;
}

export interface HistoryItem {
  id: number;
  track: Track;
  addedByUsername: string;
  playedAt: string;
}

export interface ChatReplyReference {
  id: string;
  username: string;
  body: string;
}

export interface ChatLyricTag {
  verseText: string;
  trackTitle: string;
  trackArtist: string;
  youtubeId?: string | null;
  timestampSec?: number | null;
  verseLabel?: string | null;
}

export type LyricsLanguageCode =
  | 'auto'
  | 'original'
  | 'hinglish'
  | 'en'
  | 'hi'
  | 'es'
  | 'fr'
  | 'ko'
  | 'ja'
  | 'ar'
  | 'pt'
  | 'de'
  | 'pa'
  | 'ta'
  | 'te'
  | 'zh'
  | 'ru'
  | 'it'
  | 'tr'
  | 'id';

export interface LyricLine {
  timeSec: number | null;
  text: string;
  originalText?: string | null;
}

export interface LyricVerse {
  id: string;
  index: number;
  label: string;
  startSec: number | null;
  lines: LyricLine[];
  text: string;
}

export type LyricsFallbackReason =
  | 'hinglish_default'
  | 'hinglish_fallback'
  | 'translation_unavailable';

export interface LyricsPayload {
  found: boolean;
  synced: boolean;
  instrumental: boolean;
  trackName: string;
  artistName: string;
  source: 'lrclib' | 'none';
  verses: LyricVerse[];
  lines: LyricLine[];
  language?: LyricsLanguageCode;
  requestedLanguage?: LyricsLanguageCode;
  detectedLanguage?: string | null;
  translated?: boolean;
  fallbackReason?: LyricsFallbackReason | null;
}

export interface ChatMessage {
  id: string;
  roomId: number;
  userId: number | null;
  username: string;
  body: string;
  createdAt: string;
  editedAt?: string | null;
  replyTo?: ChatReplyReference | null;
  lyricTag?: ChatLyricTag | null;
}

export type UserAvailability = 'online' | 'idle' | 'dnd' | 'invisible';

export interface UserStatusPreference {
  availability: UserAvailability;
  customText: string;
  showRoomActivity: boolean;
}

export interface OnlineMemberRoomActivity {
  code: string;
  name: string;
  hasPassword: boolean;
  listenerCount: number;
  currentTrackTitle: string | null;
  currentTrackArtist: string | null;
  isPlaying: boolean;
}

export interface OnlineMemberPresence {
  userId: number;
  username: string;
  role: GlobalRole;
  availability: Exclude<UserAvailability, 'invisible'>;
  customText: string;
  room: OnlineMemberRoomActivity | null;
}

export interface RoomJoinRequest {
  id: string;
  roomId: number;
  roomCode: string;
  roomName: string;
  hasPassword: boolean;
  requesterUserId: number;
  requesterUsername: string;
  targetUserId: number | null;
  createdAt: string;
}

export interface RoomListener {
  userId: number;
  username: string;
  role: RoomRole;
  online: boolean;
  tabActive: boolean;
  inChat: boolean;
  audioJoined?: boolean;
  availability?: UserAvailability;
  customText?: string;
}

export type AutoPauseReason = 'no_audio_listeners' | 'room_empty';

export interface RoomPlaybackState {
  currentTrack: Track | null;
  isPlaying: boolean;
  positionAtTimestamp: number;
  serverTimestamp: number;
  queue: Track[];
  repeatMode: RepeatMode;
  shuffleEnabled: boolean;
  playbackRate?: number;
  version: number;
  autoPausedReason?: AutoPauseReason | null;
}

export interface TrackLikeRecord {
  youtubeId: string;
  title: string;
  artist: string;
  durationSec?: number;
  userId: number;
  username: string;
  createdAt: string;
}

export interface RoomInvite {
  id: number;
  roomId: number;
  roomCode: string;
  roomName: string;
  hasPassword: boolean;
  inviterUserId: number;
  inviterUsername: string;
  createdAt: string;
}

export interface InvitableUser {
  id: number;
  username: string;
  online: boolean;
  alreadyInRoom: boolean;
  alreadyInvited: boolean;
}

export interface RoomOfflineMember {
  userId: number;
  username: string;
  role: RoomRole;
  online: false;
}

export type RoomAccessStatus = 'created' | 'joined' | 'invited' | 'admin';

export interface RoomFullState {
  id: number;
  code: string;
  name: string;
  hasPassword: boolean;
  hostUserId: number;
  controlMode: ControlMode;
  storeAllTimeHistory: boolean;
  myRole: RoomRole;
  playback: RoomPlaybackState;
  autoplay: AutoplayConfig;
  listeners: RoomListener[];
  offlineMembers?: RoomOfflineMember[];
  chat: ChatMessage[];
  chatHasMore?: boolean;
  chatTotalCount?: number;
  history: HistoryItem[];
  likes: TrackLikeRecord[];
}

export interface RoomSummary {
  id: number;
  code: string;
  name: string;
  hasPassword: boolean;
  hostUserId?: number;
  hostUsername: string;
  controlMode: ControlMode;
  onlineCount: number;
  currentTrackTitle: string | null;
  isPlaying: boolean;
  createdAt: string;
  myRole?: RoomRole | null;
  accessStatus?: RoomAccessStatus;
  canRename?: boolean;
  canInvite?: boolean;
  canDelete?: boolean;
  canAddToQueue?: boolean;
  storeAllTimeHistory?: boolean;
}

export interface AdminRoomRecord {
  id: number;
  code: string;
  name: string;
  hasPassword: boolean;
  hostUsername: string;
  onlineCount: number;
  storeAllTimeHistory: boolean;
  totalSongsPlayed: number;
  archivedHistoryCount: number;
  createdAt: string;
}

export interface ReactionEvent {
  id: string;
  emoji: string;
  username: string;
  timestamp: number;
  comboCount?: number;
}

export interface PlaylistImportProgress {
  importId: string;
  roomCode: string;
  stage: 'fetching' | 'matching' | 'done' | 'error';
  processed: number;
  total: number;
  added: number;
  failed: number;
  message: string;
}

export interface ClockSample {
  rttMs: number;
  offsetMs: number;
  measuredAt: number;
}

export interface DriftDecision {
  driftSec: number;
  action: 'none' | 'gentle' | 'seek';
  playbackRate: number;
  targetPositionSec: number;
}

export type StatsTimeframe = 'daily' | 'weekly' | 'monthly' | 'all';

export interface ListeningStatsTimelinePoint {
  key: string;
  label: string;
  fullLabel: string;
  listenedSec: number;
  togetherSec: number;
  soloSec: number;
  tracksPlayed: number;
  isCurrent: boolean;
}

export interface TogetherBuddyStat {
  userId: number;
  username: string;
  togetherSec: number;
  sharedRoomsCount: number;
  lastRoomName: string | null;
}

export interface TopSongStat {
  youtubeId: string;
  title: string;
  artist: string;
  playCount: number;
  listenedSec: number;
  togetherPlayCount: number;
}

export interface TopArtistStat {
  artist: string;
  playCount: number;
  listenedSec: number;
}

export interface TopRoomStat {
  roomId: number;
  roomCode: string;
  roomName: string;
  listenedSec: number;
  togetherSec: number;
  tracksPlayed: number;
}

export interface ListeningStatsSummary {
  totalListenedSec: number;
  togetherListenedSec: number;
  soloListenedSec: number;
  togetherPct: number;
  tracksPlayed: number;
  togetherTracksPlayed: number;
  likedTracksCount: number;
  activeDays: number;
  currentStreakDays: number;
  longestStreakDays: number;
}

export interface ListeningStatsResponse {
  timeframe: StatsTimeframe;
  selectedRoomCode: string | null;
  selectedRoomName: string | null;
  summary: ListeningStatsSummary;
  timelineMode: 'daily' | 'monthly';
  timeline: ListeningStatsTimelinePoint[];
  buddies: TogetherBuddyStat[];
  topSongs: TopSongStat[];
  topArtists: TopArtistStat[];
  topRooms: TopRoomStat[];
  availableRooms: Array<{
    code: string;
    name: string;
    storeAllTimeHistory: boolean;
    totalSongsPlayed: number;
  }>;
  generatedAt: string;
}

export type MilestoneScope = 'user' | 'room';

export interface SongMilestoneRecord {
  id: number;
  scopeType: MilestoneScope;
  milestoneNumber: number;
  youtubeId: string;
  title: string;
  artist: string;
  durationSec: number;
  thumbnailUrl: string;
  addedByUsername: string;
  roomCode: string | null;
  roomName: string | null;
  reachedAt: string;
}

export interface MilestonesResponse {
  userTotalSongsPlayed: number;
  userMilestones: SongMilestoneRecord[];
  selectedRoomCode: string | null;
  selectedRoomName: string | null;
  selectedRoomTotalSongsPlayed: number;
  selectedRoomStoreAllTimeHistory: boolean;
  roomMilestones: SongMilestoneRecord[];
  availableRooms: Array<{
    code: string;
    name: string;
    storeAllTimeHistory: boolean;
    totalSongsPlayed: number;
  }>;
}

export interface RoomAllTimeHistoryEntry {
  id: number;
  playNumber: number;
  youtubeId: string;
  title: string;
  artist: string;
  durationSec: number;
  thumbnailUrl: string;
  source: TrackSource;
  sourceUrl: string;
  addedByUserId: number | null;
  addedByUsername: string;
  playedAt: string;
  isMilestone: boolean;
}

export interface RoomAllTimeHistoryResponse {
  roomCode: string;
  roomName: string;
  storeAllTimeHistory: boolean;
  totalSongsPlayed: number;
  totalArchived: number;
  page: number;
  limit: number;
  totalPages: number;
  query: string;
  items: RoomAllTimeHistoryEntry[];
}

export interface NicknameEntry {
  viewerId: number;
  targetId: number;
  viewerUsername: string;
  targetUsername: string;
  nickname: string;
  updatedByUserId: number | null;
  updatedByUsername: string | null;
  updatedAt: string;
}

export interface NicknamePeer {
  id: number;
  username: string;
}

export interface NicknamesListResponse {
  seenByMe: NicknameEntry[];
  howOthersSeeMe: NicknameEntry[];
  peers: NicknamePeer[];
}

export interface NicknameUpdateEvent {
  viewerId: number;
  targetId: number;
  entry: NicknameEntry | null;
  actorUserId: number;
  actorUsername: string;
}
