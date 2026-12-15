import { db } from './db';
import { logger } from './logger';
import { roomManager, type RoomRuntime } from './roomManager';
import { sanitizeThumbnailUrl } from './providers/youtubeSearchParsers';
import {
  buildListeningPairs,
  computeListeningStreak,
  computeTogetherPercentage,
  fillDailyTimeline,
  fillMonthlyTimeline,
  getTimeframeWindow,
  normalizeDateKey,
  toUtcDateString,
} from '../shared/listeningStats';
import { escapeLikePattern, isSongMilestone } from '../shared/milestones';
import type {
  GlobalRole,
  ListeningStatsResponse,
  MilestonesResponse,
  RoomAllTimeHistoryEntry,
  RoomAllTimeHistoryResponse,
  SongMilestoneRecord,
  StatsTimeframe,
  TogetherBuddyStat,
  TopArtistStat,
  TopRoomStat,
  TopSongStat,
  Track,
  TrackSource,
} from '../shared/types';

export class StatsAccessError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface RoomSampleAnchor {
  atMs: number;
  trackId: string | null;
}

interface AccessibleRoomRow {
  id: number;
  code: string;
  name: string;
  host_user_id: number;
  store_all_time_history: boolean;
  total_songs_played: number;
}

const SAMPLE_INTERVAL_MS = 5_000;
const MAX_DELTA_SEC = 30;
const INITIAL_START_WINDOW_MS = 15_000;

class ListeningStatsService {
  private timer: NodeJS.Timeout | null = null;
  private anchors = new Map<string, RoomSampleAnchor>();
  private inFlightFlush: Promise<void> | null = null;
  private trackHookRegistered = false;

  start(): void {
    if (!this.trackHookRegistered) {
      this.trackHookRegistered = true;
      roomManager.onTrackActivated((room, track) => {
        void this.recordTrackForOnlineUsers(room, track).catch((err) => {
          logger.error('user_track_milestone_hook_error', {
            roomCode: room.code,
            trackId: track.id,
            message: err instanceof Error ? err.message : String(err),
          });
        });
      });
    }
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flushAll();
    }, SAMPLE_INTERVAL_MS);
    this.timer.unref();
    logger.info('listening_stats_tracker_started', { intervalMs: SAMPLE_INTERVAL_MS });
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.flushAll();
  }

  private async recordUserTrackPlay(params: {
    userId: number;
    room: RoomRuntime;
    track: Track;
    dayDate: string;
    isTogether: boolean;
    deltaSec: number;
  }): Promise<void> {
    const { userId, room, track, dayDate, isTogether, deltaSec } = params;
    const togetherDelta = isTogether ? deltaSec : 0;
    const safeTitle = (track.title || 'Untitled Track').slice(0, 200);
    const safeArtist = (track.artist || 'Unknown Artist').slice(0, 120);

    const insertTrackRes = await db.query<{ id: number }>(
      `INSERT INTO listening_track_events (
         day_date, room_id, user_id, track_instance_id, youtube_id, title, artist, listened_sec, was_together
       )
       VALUES ($1::date, $2, $3, $4, $5, $6, $7, 0, $8)
       ON CONFLICT (user_id, track_instance_id) DO NOTHING
       RETURNING id`,
      [dayDate, room.id, userId, track.id, track.youtubeId, safeTitle, safeArtist, isTogether]
    );
    const isNewTrackPlay = insertTrackRes.rowCount > 0;

    if (isNewTrackPlay) {
      const countRes = await db.query<{ total_songs_played: number }>(
        `UPDATE users
         SET total_songs_played = total_songs_played + 1
         WHERE id = $1
         RETURNING total_songs_played`,
        [userId]
      );
      const userPlayNumber = Number(countRes.rows[0]?.total_songs_played) || 0;
      if (isSongMilestone(userPlayNumber)) {
        const safeThumb = sanitizeThumbnailUrl(track.thumbnailUrl, track.youtubeId);
        await db.query(
          `INSERT INTO song_milestones (
             scope_type, user_id, room_id, milestone_number, track_instance_id,
             youtube_id, title, artist, duration_sec, thumbnail_url,
             added_by_username, reached_at
           )
           VALUES ('user', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
           ON CONFLICT DO NOTHING`,
          [
            userId,
            room.id,
            userPlayNumber,
            track.id,
            track.youtubeId,
            safeTitle,
            safeArtist,
            Math.max(0, Math.round(track.durationSec || 0)),
            safeThumb,
            (track.addedByUsername || 'Unknown').slice(0, 64),
          ]
        );
      }
    }

    if (deltaSec > 0 || isTogether) {
      await db.query(
        `UPDATE listening_track_events
         SET listened_sec = listened_sec + $1,
             was_together = was_together OR $2
         WHERE user_id = $3 AND track_instance_id = $4`,
        [deltaSec, isTogether, userId, track.id]
      );
    }

    if (deltaSec > 0 || isNewTrackPlay) {
      await db.query(
        `INSERT INTO listening_daily_stats (
           day_date, user_id, room_id, listened_sec, together_sec, tracks_played, updated_at
         )
         VALUES ($1::date, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (day_date, user_id, room_id) DO UPDATE SET
           listened_sec = listening_daily_stats.listened_sec + EXCLUDED.listened_sec,
           together_sec = listening_daily_stats.together_sec + EXCLUDED.together_sec,
           tracks_played = listening_daily_stats.tracks_played + EXCLUDED.tracks_played,
           updated_at = NOW()`,
        [dayDate, userId, room.id, deltaSec, togetherDelta, isNewTrackPlay ? 1 : 0]
      );
    }
  }

  private async recordTrackForOnlineUsers(room: RoomRuntime, track: Track): Promise<void> {
    const onlineUserIds = Array.from(room.onlineSockets.keys());
    if (onlineUserIds.length === 0) return;

    const dayDate = toUtcDateString(new Date());
    const isTogether = onlineUserIds.length >= 2;
    for (const userId of onlineUserIds) {
      await this.recordUserTrackPlay({
        userId,
        room,
        track,
        dayDate,
        isTogether,
        deltaSec: 0,
      });
    }
  }

  /**
   * Samples all currently loaded rooms and persists real elapsed playback seconds
   * and co-listening pairs without double-counting concurrent flushes.
   */
  async flushAll(): Promise<void> {
    if (this.inFlightFlush) {
      return this.inFlightFlush;
    }
    this.inFlightFlush = this.doFlushAll().finally(() => {
      this.inFlightFlush = null;
    });
    return this.inFlightFlush;
  }

  private async doFlushAll(): Promise<void> {
    const rooms = roomManager.listLoadedRooms();
    const nowMs = Date.now();
    const activeCodes = new Set<string>();

    for (const room of rooms) {
      activeCodes.add(room.code);
      try {
        await this.sampleRoom(room, nowMs);
      } catch (err) {
        logger.error('listening_stats_sample_error', {
          roomCode: room.code,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Prune anchors for unloaded rooms
    for (const code of this.anchors.keys()) {
      if (!activeCodes.has(code)) {
        this.anchors.delete(code);
      }
    }
  }

  private async sampleRoom(room: RoomRuntime, nowMs: number): Promise<void> {
    const track = room.playback.currentTrack;
    const onlineUserIds = Array.from(room.onlineSockets.keys());

    if (!room.playback.isPlaying || !track || onlineUserIds.length === 0) {
      this.anchors.delete(room.code);
      return;
    }

    const prev = this.anchors.get(room.code);
    let deltaSec = 0;

    if (prev) {
      const elapsedMs = Math.max(0, nowMs - prev.atMs);
      deltaSec = Math.min(MAX_DELTA_SEC, Math.floor(elapsedMs / 1000));
    } else if (room.playback.serverTimestamp > 0) {
      // First sample right after playback starts: capture exact seconds since start
      // only if playback began within the recent window (prevents stale DB timestamps inflating stats).
      const sinceStartMs = nowMs - room.playback.serverTimestamp;
      if (sinceStartMs >= 1000 && sinceStartMs <= INITIAL_START_WINDOW_MS) {
        deltaSec = Math.min(MAX_DELTA_SEC, Math.floor(sinceStartMs / 1000));
      }
    }

    // Advance anchor only by consumed whole seconds (or initialize on track change/first see)
    if (!prev || prev.trackId !== track.id) {
      this.anchors.set(room.code, { atMs: nowMs, trackId: track.id });
    } else if (deltaSec > 0) {
      this.anchors.set(room.code, { atMs: prev.atMs + deltaSec * 1000, trackId: track.id });
    }

    const dayDate = toUtcDateString(new Date(nowMs));
    const isTogether = onlineUserIds.length >= 2;

    for (const userId of onlineUserIds) {
      await this.recordUserTrackPlay({
        userId,
        room,
        track,
        dayDate,
        isTogether,
        deltaSec,
      });
    }

    if (isTogether && deltaSec > 0) {
      const pairs = buildListeningPairs(onlineUserIds);
      for (const [userA, userB] of pairs) {
        await db.query(
          `INSERT INTO listening_together_daily (
             day_date, room_id, user_a_id, user_b_id, together_sec, updated_at
           )
           VALUES ($1::date, $2, $3, $4, $5, NOW())
           ON CONFLICT (day_date, room_id, user_a_id, user_b_id) DO UPDATE SET
             together_sec = listening_together_daily.together_sec + EXCLUDED.together_sec,
             updated_at = NOW()`,
          [dayDate, room.id, userA, userB, deltaSec]
        );
      }
    }
  }

  private async listAccessibleRoomsForStats(
    userId: number,
    userRole: GlobalRole
  ): Promise<AccessibleRoomRow[]> {
    if (userRole === 'admin') {
      const res = await db.query<AccessibleRoomRow>(
        `SELECT r.id, r.code, r.name, r.host_user_id, r.store_all_time_history, r.total_songs_played
         FROM rooms r
         ORDER BY r.updated_at DESC
         LIMIT 60`
      );
      return res.rows;
    }

    const res = await db.query<AccessibleRoomRow>(
      `SELECT r.id, r.code, r.name, r.host_user_id, r.store_all_time_history, r.total_songs_played
       FROM rooms r
       LEFT JOIN room_members rm ON rm.room_id = r.id AND rm.user_id = $1
       WHERE r.host_user_id = $1 OR (rm.user_id = $1 AND rm.kicked = FALSE)
       ORDER BY r.updated_at DESC
       LIMIT 60`,
      [userId]
    );
    return res.rows;
  }

  private async assertRoomStatsAccess(
    rawRoomCode: string,
    userId: number,
    userRole: GlobalRole
  ): Promise<AccessibleRoomRow> {
    const normalizedCode = rawRoomCode.trim().toUpperCase();
    const roomRes = await db.query<AccessibleRoomRow>(
      `SELECT id, code, name, host_user_id, store_all_time_history, total_songs_played
       FROM rooms
       WHERE code = $1`,
      [normalizedCode]
    );
    const roomRow = roomRes.rows[0];
    if (!roomRow) {
      throw new StatsAccessError(404, 'Room not found.');
    }

    if (userRole !== 'admin' && roomRow.host_user_id !== userId) {
      const memberRes = await db.query<{ kicked: boolean }>(
        'SELECT kicked FROM room_members WHERE room_id = $1 AND user_id = $2',
        [roomRow.id, userId]
      );
      const member = memberRes.rows[0];
      if (!member || member.kicked) {
        throw new StatsAccessError(403, 'Join this room to view its stats and history.');
      }
    }

    return roomRow;
  }

  async getUserStats(
    userId: number,
    userRole: GlobalRole,
    timeframe: StatsTimeframe,
    rawRoomCode?: string
  ): Promise<ListeningStatsResponse> {
    // Flush any live elapsed listening time so the stats view reflects the current session immediately
    await this.flushAll();

    let selectedRoomId: number | null = null;
    let selectedRoomCode: string | null = null;
    let selectedRoomName: string | null = null;

    if (rawRoomCode && rawRoomCode.trim()) {
      const roomRow = await this.assertRoomStatsAccess(rawRoomCode, userId, userRole);
      selectedRoomId = roomRow.id;
      selectedRoomCode = roomRow.code;
      selectedRoomName = roomRow.name;
    }

    const now = new Date();
    const win = getTimeframeWindow(timeframe, now);

    // 1. Rooms available for filtering
    const accessibleRooms = await this.listAccessibleRoomsForStats(userId, userRole);
    const availableRooms = accessibleRooms.map((r) => ({
      code: r.code,
      name: r.name,
      storeAllTimeHistory: Boolean(r.store_all_time_history),
      totalSongsPlayed: Number(r.total_songs_played) || 0,
    }));

    // Helper for optional date/room filter clauses using strictly parameterized placeholders
    const buildScopeFilter = (
      alias: string,
      dateCol: string,
      startDate: string | null,
      baseParams: unknown[]
    ): { clause: string; params: unknown[] } => {
      const clauses: string[] = [];
      const params = [...baseParams];
      if (startDate) {
        params.push(startDate);
        clauses.push(`${alias}.${dateCol} >= $${params.length}::date`);
      }
      if (selectedRoomId !== null) {
        params.push(selectedRoomId);
        clauses.push(`${alias}.room_id = $${params.length}`);
      }
      return {
        clause: clauses.length > 0 ? ` AND ${clauses.join(' AND ')}` : '',
        params,
      };
    };

    // 2. Summary KPIs
    const kpiFilter = buildScopeFilter('lds', 'day_date', win.kpiStartDate, [userId]);
    const summaryRes = await db.query<{
      total_listened_sec: string | number;
      together_listened_sec: string | number;
      tracks_played: string | number;
      active_days: string | number;
    }>(
      `SELECT
         COALESCE(SUM(lds.listened_sec), 0) AS total_listened_sec,
         COALESCE(SUM(lds.together_sec), 0) AS together_listened_sec,
         COALESCE(SUM(lds.tracks_played), 0) AS tracks_played,
         COUNT(DISTINCT CASE WHEN lds.listened_sec > 0 OR lds.tracks_played > 0 THEN lds.day_date END) AS active_days
       FROM listening_daily_stats lds
       WHERE lds.user_id = $1${kpiFilter.clause}`,
      kpiFilter.params
    );

    const trackFilter = buildScopeFilter('lte', 'day_date', win.kpiStartDate, [userId]);
    const togetherTracksRes = await db.query<{ count: string | number }>(
      `SELECT COUNT(*) AS count
       FROM listening_track_events lte
       WHERE lte.user_id = $1 AND lte.was_together = TRUE${trackFilter.clause}`,
      trackFilter.params
    );

    // Liked songs count in timeframe
    const likeParams: unknown[] = [userId];
    let likeClause = '';
    if (win.kpiStartDate) {
      likeParams.push(win.kpiStartDate);
      likeClause += ` AND (tl.created_at AT TIME ZONE 'UTC')::date >= $${likeParams.length}::date`;
    }
    if (selectedRoomId !== null) {
      likeParams.push(selectedRoomId);
      likeClause += ` AND tl.room_id = $${likeParams.length}`;
    }
    const likesCountRes = await db.query<{ count: string | number }>(
      `SELECT COUNT(DISTINCT tl.youtube_id) AS count
       FROM track_likes tl
       WHERE tl.user_id = $1${likeClause}`,
      likeParams
    );

    // 3. Streak across all active days (optionally scoped to selected room)
    const streakParams: unknown[] = [userId];
    let streakRoomClause = '';
    if (selectedRoomId !== null) {
      streakParams.push(selectedRoomId);
      streakRoomClause = ` AND room_id = $${streakParams.length}`;
    }
    const streakDaysRes = await db.query<{ day_date: string | Date }>(
      `SELECT DISTINCT day_date
       FROM listening_daily_stats
       WHERE user_id = $1
         AND (listened_sec > 0 OR tracks_played > 0)${streakRoomClause}
       ORDER BY day_date ASC`,
      streakParams
    );
    const activeDayStrings = streakDaysRes.rows
      .map((r) => normalizeDateKey(r.day_date))
      .filter(Boolean);
    const { currentStreakDays, longestStreakDays } = computeListeningStreak(
      activeDayStrings,
      win.todayDate
    );

    // 4. Activity timeline rows
    const timelineFilter = buildScopeFilter('lds', 'day_date', win.chartStartDate, [userId]);
    const timelineRes = await db.query<{
      day_date: string | Date;
      listened_sec: string | number;
      together_sec: string | number;
      tracks_played: string | number;
    }>(
      `SELECT
         lds.day_date,
         COALESCE(SUM(lds.listened_sec), 0) AS listened_sec,
         COALESCE(SUM(lds.together_sec), 0) AS together_sec,
         COALESCE(SUM(lds.tracks_played), 0) AS tracks_played
       FROM listening_daily_stats lds
       WHERE lds.user_id = $1${timelineFilter.clause}
       GROUP BY lds.day_date
       ORDER BY lds.day_date ASC`,
      timelineFilter.params
    );

    const rawTimelineRows = timelineRes.rows.map((r) => ({
      dayDate: normalizeDateKey(r.day_date),
      listenedSec: Number(r.listened_sec) || 0,
      togetherSec: Number(r.together_sec) || 0,
      tracksPlayed: Number(r.tracks_played) || 0,
    }));

    const timelineMode: 'daily' | 'monthly' = win.chartDays !== null ? 'daily' : 'monthly';
    const timeline =
      win.chartDays !== null
        ? fillDailyTimeline(rawTimelineRows, win.todayDate, win.chartDays, timeframe === 'daily')
        : fillMonthlyTimeline(rawTimelineRows, win.todayDate, 12);

    // 5. Listened together buddies
    const buddyFilter = buildScopeFilter('ltd', 'day_date', win.kpiStartDate, [userId]);
    const buddiesRes = await db.query<{
      partner_id: number;
      username: string;
      together_sec: string | number;
      shared_rooms_count: string | number;
      last_room_name: string | null;
    }>(
      `SELECT
         CASE WHEN ltd.user_a_id = $1 THEN ltd.user_b_id ELSE ltd.user_a_id END AS partner_id,
         u.username,
         COALESCE(SUM(ltd.together_sec), 0) AS together_sec,
         COUNT(DISTINCT ltd.room_id) AS shared_rooms_count,
         MAX(r.name) AS last_room_name
       FROM listening_together_daily ltd
       JOIN users u
         ON u.id = CASE WHEN ltd.user_a_id = $1 THEN ltd.user_b_id ELSE ltd.user_a_id END
       JOIN rooms r ON r.id = ltd.room_id
       WHERE (ltd.user_a_id = $1 OR ltd.user_b_id = $1)
         AND u.disabled = FALSE${buddyFilter.clause}
       GROUP BY partner_id, u.username
       HAVING SUM(ltd.together_sec) > 0
       ORDER BY together_sec DESC, u.username ASC
       LIMIT 8`,
      buddyFilter.params
    );
    const buddies: TogetherBuddyStat[] = buddiesRes.rows.map((r) => ({
      userId: r.partner_id,
      username: r.username,
      togetherSec: Number(r.together_sec) || 0,
      sharedRoomsCount: Number(r.shared_rooms_count) || 0,
      lastRoomName: r.last_room_name ?? null,
    }));

    // 6. Top Songs
    const topSongsRes = await db.query<{
      youtube_id: string;
      title: string;
      artist: string;
      play_count: string | number;
      listened_sec: string | number;
      together_play_count: string | number;
    }>(
      `SELECT
         lte.youtube_id,
         MAX(lte.title) AS title,
         MAX(lte.artist) AS artist,
         COUNT(*) AS play_count,
         COALESCE(SUM(lte.listened_sec), 0) AS listened_sec,
         SUM(CASE WHEN lte.was_together THEN 1 ELSE 0 END) AS together_play_count
       FROM listening_track_events lte
       WHERE lte.user_id = $1${trackFilter.clause}
       GROUP BY lte.youtube_id
       ORDER BY play_count DESC, listened_sec DESC
       LIMIT 8`,
      trackFilter.params
    );
    const topSongs: TopSongStat[] = topSongsRes.rows.map((r) => ({
      youtubeId: r.youtube_id,
      title: r.title,
      artist: r.artist,
      playCount: Number(r.play_count) || 0,
      listenedSec: Number(r.listened_sec) || 0,
      togetherPlayCount: Number(r.together_play_count) || 0,
    }));

    // 7. Top Artists
    const topArtistsRes = await db.query<{
      artist: string;
      play_count: string | number;
      listened_sec: string | number;
    }>(
      `SELECT
         lte.artist,
         COUNT(*) AS play_count,
         COALESCE(SUM(lte.listened_sec), 0) AS listened_sec
       FROM listening_track_events lte
       WHERE lte.user_id = $1
         AND TRIM(lte.artist) <> ''${trackFilter.clause}
       GROUP BY lte.artist
       ORDER BY listened_sec DESC, play_count DESC
       LIMIT 8`,
      trackFilter.params
    );
    const topArtists: TopArtistStat[] = topArtistsRes.rows.map((r) => ({
      artist: r.artist,
      playCount: Number(r.play_count) || 0,
      listenedSec: Number(r.listened_sec) || 0,
    }));

    // 8. Top Rooms
    const topRoomsRes = await db.query<{
      room_id: number;
      room_code: string;
      room_name: string;
      listened_sec: string | number;
      together_sec: string | number;
      tracks_played: string | number;
    }>(
      `SELECT
         r.id AS room_id,
         r.code AS room_code,
         r.name AS room_name,
         COALESCE(SUM(lds.listened_sec), 0) AS listened_sec,
         COALESCE(SUM(lds.together_sec), 0) AS together_sec,
         COALESCE(SUM(lds.tracks_played), 0) AS tracks_played
       FROM listening_daily_stats lds
       JOIN rooms r ON r.id = lds.room_id
       JOIN room_members rm ON rm.room_id = r.id AND rm.user_id = $1 AND rm.kicked = FALSE
       WHERE lds.user_id = $1${kpiFilter.clause}
       GROUP BY r.id, r.code, r.name
       HAVING SUM(lds.listened_sec) > 0 OR SUM(lds.tracks_played) > 0
       ORDER BY listened_sec DESC, tracks_played DESC
       LIMIT 6`,
      kpiFilter.params
    );
    const topRooms: TopRoomStat[] = topRoomsRes.rows.map((r) => ({
      roomId: r.room_id,
      roomCode: r.room_code,
      roomName: r.room_name,
      listenedSec: Number(r.listened_sec) || 0,
      togetherSec: Number(r.together_sec) || 0,
      tracksPlayed: Number(r.tracks_played) || 0,
    }));

    const sumRow = summaryRes.rows[0];
    const totalListenedSec = Number(sumRow?.total_listened_sec) || 0;
    const togetherListenedSec = Math.min(
      totalListenedSec,
      Number(sumRow?.together_listened_sec) || 0
    );
    const soloListenedSec = Math.max(0, totalListenedSec - togetherListenedSec);

    return {
      timeframe,
      selectedRoomCode,
      selectedRoomName,
      summary: {
        totalListenedSec,
        togetherListenedSec,
        soloListenedSec,
        togetherPct: computeTogetherPercentage(totalListenedSec, togetherListenedSec),
        tracksPlayed: Number(sumRow?.tracks_played) || 0,
        togetherTracksPlayed: Number(togetherTracksRes.rows[0]?.count) || 0,
        likedTracksCount: Number(likesCountRes.rows[0]?.count) || 0,
        activeDays: Number(sumRow?.active_days) || 0,
        currentStreakDays,
        longestStreakDays,
      },
      timelineMode,
      timeline,
      buddies,
      topSongs,
      topArtists,
      topRooms,
      availableRooms,
      generatedAt: now.toISOString(),
    };
  }

  async getMilestones(
    userId: number,
    userRole: GlobalRole,
    rawRoomCode?: string
  ): Promise<MilestonesResponse> {
    await this.flushAll();

    const userCountRes = await db.query<{ total_songs_played: number }>(
      'SELECT total_songs_played FROM users WHERE id = $1',
      [userId]
    );
    const userTotalSongsPlayed = Number(userCountRes.rows[0]?.total_songs_played) || 0;

    const userMilestonesRes = await db.query<{
      id: number;
      milestone_number: number;
      youtube_id: string;
      title: string;
      artist: string;
      duration_sec: number;
      thumbnail_url: string;
      added_by_username: string;
      room_code: string | null;
      room_name: string | null;
      reached_at: string | Date;
    }>(
      `SELECT
         sm.id,
         sm.milestone_number,
         sm.youtube_id,
         sm.title,
         sm.artist,
         sm.duration_sec,
         sm.thumbnail_url,
         sm.added_by_username,
         r.code AS room_code,
         r.name AS room_name,
         sm.reached_at
       FROM song_milestones sm
       LEFT JOIN rooms r ON r.id = sm.room_id
       WHERE sm.scope_type = 'user' AND sm.user_id = $1
       ORDER BY sm.milestone_number ASC`,
      [userId]
    );

    const userMilestones: SongMilestoneRecord[] = userMilestonesRes.rows.map((row) => ({
      id: row.id,
      scopeType: 'user',
      milestoneNumber: Number(row.milestone_number),
      youtubeId: row.youtube_id,
      title: row.title,
      artist: row.artist,
      durationSec: Number(row.duration_sec) || 0,
      thumbnailUrl: sanitizeThumbnailUrl(row.thumbnail_url, row.youtube_id),
      addedByUsername: row.added_by_username || '',
      roomCode: row.room_code ?? null,
      roomName: row.room_name ?? null,
      reachedAt:
        row.reached_at instanceof Date ? row.reached_at.toISOString() : String(row.reached_at),
    }));

    const accessibleRooms = await this.listAccessibleRoomsForStats(userId, userRole);
    const availableRooms = accessibleRooms.map((r) => ({
      code: r.code,
      name: r.name,
      storeAllTimeHistory: Boolean(r.store_all_time_history),
      totalSongsPlayed: Number(r.total_songs_played) || 0,
    }));

    let selectedRoom: AccessibleRoomRow | null = null;
    if (rawRoomCode && rawRoomCode.trim()) {
      selectedRoom = await this.assertRoomStatsAccess(rawRoomCode, userId, userRole);
    } else if (accessibleRooms.length > 0) {
      selectedRoom = accessibleRooms[0];
    }

    let roomMilestones: SongMilestoneRecord[] = [];
    if (selectedRoom) {
      const roomMilestonesRes = await db.query<{
        id: number;
        milestone_number: number;
        youtube_id: string;
        title: string;
        artist: string;
        duration_sec: number;
        thumbnail_url: string;
        added_by_username: string;
        reached_at: string | Date;
      }>(
        `SELECT
           sm.id,
           sm.milestone_number,
           sm.youtube_id,
           sm.title,
           sm.artist,
           sm.duration_sec,
           sm.thumbnail_url,
           sm.added_by_username,
           sm.reached_at
         FROM song_milestones sm
         WHERE sm.scope_type = 'room' AND sm.room_id = $1
         ORDER BY sm.milestone_number ASC`,
        [selectedRoom.id]
      );

      roomMilestones = roomMilestonesRes.rows.map((row) => ({
        id: row.id,
        scopeType: 'room',
        milestoneNumber: Number(row.milestone_number),
        youtubeId: row.youtube_id,
        title: row.title,
        artist: row.artist,
        durationSec: Number(row.duration_sec) || 0,
        thumbnailUrl: sanitizeThumbnailUrl(row.thumbnail_url, row.youtube_id),
        addedByUsername: row.added_by_username || '',
        roomCode: selectedRoom!.code,
        roomName: selectedRoom!.name,
        reachedAt:
          row.reached_at instanceof Date ? row.reached_at.toISOString() : String(row.reached_at),
      }));
    }

    return {
      userTotalSongsPlayed,
      userMilestones,
      selectedRoomCode: selectedRoom?.code ?? null,
      selectedRoomName: selectedRoom?.name ?? null,
      selectedRoomTotalSongsPlayed: Number(selectedRoom?.total_songs_played) || 0,
      selectedRoomStoreAllTimeHistory: Boolean(selectedRoom?.store_all_time_history),
      roomMilestones,
      availableRooms,
    };
  }

  async getRoomAllTimeHistory(
    userId: number,
    userRole: GlobalRole,
    params: {
      roomCode: string;
      page: number;
      limit: number;
      query?: string;
    }
  ): Promise<RoomAllTimeHistoryResponse> {
    const roomRow = await this.assertRoomStatsAccess(params.roomCode, userId, userRole);
    const trimmedQuery = (params.query || '').trim();
    const limit = Math.min(100, Math.max(1, Math.floor(params.limit || 25)));
    const requestedPage = Math.max(1, Math.floor(params.page || 1));

    const whereClauses: string[] = ['room_id = $1'];
    const queryParams: unknown[] = [roomRow.id];

    if (trimmedQuery) {
      queryParams.push(`%${escapeLikePattern(trimmedQuery)}%`);
      const p = `$${queryParams.length}`;
      whereClauses.push(
        `(title ILIKE ${p} ESCAPE '\\' OR artist ILIKE ${p} ESCAPE '\\' OR added_by_username ILIKE ${p} ESCAPE '\\')`
      );
    }

    const whereSql = whereClauses.join(' AND ');

    const countRes = await db.query<{ count: string | number }>(
      `SELECT COUNT(*) AS count FROM room_all_time_history WHERE ${whereSql}`,
      queryParams
    );
    const totalArchived = Number(countRes.rows[0]?.count) || 0;
    const totalPages = Math.max(1, Math.ceil(totalArchived / limit));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * limit;

    const listParams = [...queryParams, limit, offset];
    const itemsRes = await db.query<{
      id: number;
      play_number: number;
      youtube_id: string;
      title: string;
      artist: string;
      duration_sec: number;
      thumbnail_url: string;
      source: string;
      source_url: string;
      added_by_user_id: number | null;
      added_by_username: string;
      played_at: string | Date;
    }>(
      `SELECT
         id,
         play_number,
         youtube_id,
         title,
         artist,
         duration_sec,
         thumbnail_url,
         source,
         source_url,
         added_by_user_id,
         added_by_username,
         played_at
       FROM room_all_time_history
       WHERE ${whereSql}
       ORDER BY play_number DESC, id DESC
       LIMIT $${listParams.length - 1}
       OFFSET $${listParams.length}`,
      listParams
    );

    const items: RoomAllTimeHistoryEntry[] = itemsRes.rows.map((row) => {
      const playNumber = Number(row.play_number) || 0;
      const source: TrackSource =
        row.source === 'spotify' ? 'spotify' : row.source === 'direct' ? 'direct' : 'youtube';
      return {
        id: row.id,
        playNumber,
        youtubeId: row.youtube_id,
        title: row.title,
        artist: row.artist,
        durationSec: Number(row.duration_sec) || 0,
        thumbnailUrl:
          source === 'direct' ? '' : sanitizeThumbnailUrl(row.thumbnail_url, row.youtube_id),
        source,
        sourceUrl:
          row.source_url ||
          (source === 'direct' ? '' : `https://www.youtube.com/watch?v=${row.youtube_id}`),
        addedByUserId: row.added_by_user_id ?? null,
        addedByUsername: row.added_by_username || '',
        playedAt:
          row.played_at instanceof Date ? row.played_at.toISOString() : String(row.played_at),
        isMilestone: isSongMilestone(playNumber),
      };
    });

    return {
      roomCode: roomRow.code,
      roomName: roomRow.name,
      storeAllTimeHistory: Boolean(roomRow.store_all_time_history),
      totalSongsPlayed: Number(roomRow.total_songs_played) || 0,
      totalArchived,
      page,
      limit,
      totalPages,
      query: trimmedQuery,
      items,
    };
  }
}

export const listeningStatsService = new ListeningStatsService();
