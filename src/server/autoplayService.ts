import { logger } from './logger';
import { searchYouTube } from './providers/youtube';
import type { ResolvedTrackMetadata } from './providers/types';
import { roomManager, type RoomRuntime } from './roomManager';
import {
  areSameSong,
  buildAutoplaySearchQueries,
  buildAutoplayTasteProfile,
  extractSongIdentity,
  normalizeArtistKey,
  rankAutoplayCandidates,
  selectLikedSongsForAutoplay,
  type AutoplayQuerySource,
  type SongIdentity,
} from '../shared/autoplay';

export interface AutoplayPickResult {
  metadata: ResolvedTrackMetadata;
  reason: string;
}

interface TaggedCandidate extends ResolvedTrackMetadata {
  sourceTag: AutoplayQuerySource;
  reason: string;
  query: string;
}

const SOURCE_PRIORITY: Record<AutoplayQuerySource, number> = {
  mood: 5,
  artist_blend: 4,
  related_artists: 3,
  familiar_artist: 2,
  starter: 1,
};

function toMetadata(candidate: TaggedCandidate): ResolvedTrackMetadata {
  const { sourceTag: _sourceTag, reason: _reason, query: _query, ...metadata } = candidate;
  return metadata;
}

function selectDiversePicksFromRanked(
  ranked: ReadonlyArray<{ candidate: TaggedCandidate; score: number }>,
  needed: number,
  alreadySelected: AutoplayPickResult[]
): AutoplayPickResult[] {
  if (needed <= 0 || ranked.length === 0) return [];
  const chosen: AutoplayPickResult[] = [];
  const usedIds = new Set<string>(alreadySelected.map((p) => p.metadata.youtubeId));
  const usedIdentities: SongIdentity[] = alreadySelected.map((p) =>
    extractSongIdentity(p.metadata)
  );
  const usedArtistKeys = new Set<string>(
    alreadySelected
      .map((p) => normalizeArtistKey(p.metadata.artist))
      .filter(Boolean)
  );

  const isDuplicateSong = (cand: TaggedCandidate, identity: SongIdentity): boolean => {
    if (usedIds.has(cand.youtubeId)) return true;
    for (const prevIdentity of usedIdentities) {
      if (areSameSong(identity, prevIdentity)) return true;
    }
    return false;
  };

  // Pass 1: strictly distinct artists across the picked batch
  for (const item of ranked) {
    if (chosen.length >= needed) break;
    const cand = item.candidate;
    const identity = extractSongIdentity(cand);
    if (isDuplicateSong(cand, identity)) continue;
    const artistKey = normalizeArtistKey(cand.artist);
    if (artistKey && usedArtistKeys.has(artistKey)) continue;
    usedIds.add(cand.youtubeId);
    usedIdentities.push(identity);
    if (artistKey) usedArtistKeys.add(artistKey);
    chosen.push({
      metadata: toMetadata(cand),
      reason: cand.reason || 'Autoplay pick',
    });
  }

  // Pass 2: if pool didn't have enough distinct artists, fill remaining slots with non-duplicate songs
  if (chosen.length < needed) {
    for (const item of ranked) {
      if (chosen.length >= needed) break;
      const cand = item.candidate;
      const identity = extractSongIdentity(cand);
      if (isDuplicateSong(cand, identity)) continue;
      usedIds.add(cand.youtubeId);
      usedIdentities.push(identity);
      chosen.push({
        metadata: toMetadata(cand),
        reason: cand.reason || 'Autoplay pick',
      });
    }
  }

  return chosen;
}

/**
 * Selects up to `count` diverse upcoming Autoplay tracks for a room in a single
 * pooled search pass, ensuring distinct artists and zero duplicate songs while
 * respecting mode, moodHint, likes, dislikes, and duration/repeat filters.
 */
export async function pickAutoplayTracksForRoom(
  room: RoomRuntime,
  count: number,
  options?: {
    extraExcludedYoutubeIds?: string[];
    extraExcludedTracks?: Array<{ youtubeId?: string; title: string; artist: string }>;
    avoidArtists?: string[];
  }
): Promise<AutoplayPickResult[]> {
  const targetCount = Math.max(1, Math.min(5, Math.floor(count)));
  const memberLikes = await roomManager.getOnlineMemberLikesForAutoplay(room);
  const profile = buildAutoplayTasteProfile(
    room.history,
    room.playback.currentTrack,
    room.autoplay,
    memberLikes
  );

  for (const id of options?.extraExcludedYoutubeIds || []) {
    if (id) profile.dislikedVideoIds.add(id);
  }

  // Also avoid repeating artists already queued as Autoplay lookahead tracks
  const queuedAutoplayArtists = room.playback.queue
    .filter((t) => t.autoplay)
    .map((t) => t.artist);
  const avoidArtistKeys = [...(options?.avoidArtists || []), ...queuedAutoplayArtists];

  const rotation = room.autoplayRotationIndex;
  room.autoplayRotationIndex = (room.autoplayRotationIndex + 1) % 1000;

  if (room.autoplay.mode === 'liked') {
    const youtubeMemberLikes = memberLikes.filter((l) => /^[a-zA-Z0-9_-]{11}$/.test(l.youtubeId));
    const likedPicks = selectLikedSongsForAutoplay(youtubeMemberLikes, {
      config: room.autoplay,
      currentTrack: room.playback.currentTrack,
      queue: room.playback.queue,
      history: room.history,
      count: targetCount,
      extraExcludedYoutubeIds: options?.extraExcludedYoutubeIds,
      extraExcludedTracks: options?.extraExcludedTracks,
      avoidArtistKeys,
      jitterSeed: Date.now() ^ rotation,
    });

    if (likedPicks.length > 0) {
      const results: AutoplayPickResult[] = likedPicks.map((pick) => ({
        metadata: {
          youtubeId: pick.youtubeId,
          title: pick.title,
          artist: pick.artist,
          durationSec: pick.durationSec,
          thumbnailUrl: `https://i.ytimg.com/vi/${pick.youtubeId}/hqdefault.jpg`,
          source: 'youtube',
          sourceUrl: `https://www.youtube.com/watch?v=${pick.youtubeId}`,
        },
        reason: pick.reason,
      }));
      logger.info('autoplay_track_selected', {
        roomCode: room.code,
        mode: room.autoplay.mode,
        moodHint: room.autoplay.moodHint || null,
        poolSize: memberLikes.length,
        pickedCount: results.length,
        topTitle: results[0].metadata.title,
        topArtist: results[0].metadata.artist,
      });
      return results;
    }

    // If all liked songs are already playing or queued (e.g. a small liked library of 1-2 tracks),
    // do not pad the Liked-songs queue with unrelated YouTube search picks.
    const likedIds = new Set(memberLikes.map((l) => l.youtubeId));
    const likedAlreadyActive =
      (room.playback.currentTrack && likedIds.has(room.playback.currentTrack.youtubeId)) ||
      room.playback.queue.some((t) => likedIds.has(t.youtubeId));
    if (likedAlreadyActive) {
      return [];
    }
  }

  const queries = buildAutoplaySearchQueries(profile, room.autoplay, rotation).slice(0, 3);
  const mergedById = new Map<string, TaggedCandidate>();

  const addBatchToPool = (
    items: ResolvedTrackMetadata[],
    sourceTag: AutoplayQuerySource,
    reason: string,
    query: string
  ) => {
    for (const item of items) {
      if (!item.youtubeId) continue;
      const existing = mergedById.get(item.youtubeId);
      if (!existing || SOURCE_PRIORITY[sourceTag] > SOURCE_PRIORITY[existing.sourceTag]) {
        mergedById.set(item.youtubeId, {
          ...item,
          sourceTag,
          reason,
          query,
        });
      }
    }
  };

  // Run all generated queries in parallel so Autoplay ranks across a genuinely diverse
  // artist + mood pool instead of stopping on the first query's single-artist hits.
  const settled = await Promise.allSettled(
    queries.map(async (q) => {
      const results = await searchYouTube(q.query, 12);
      return { q, results };
    })
  );

  for (let i = 0; i < settled.length; i++) {
    const outcome = settled[i];
    if (outcome.status === 'fulfilled') {
      const { q, results } = outcome.value;
      addBatchToPool(results, q.sourceTag, q.reason, q.query);
    } else {
      logger.warn('autoplay_query_failed', {
        roomCode: room.code,
        query: queries[i]?.query,
        message:
          outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
      });
    }
  }

  const picked: AutoplayPickResult[] = [];
  const primaryPool = Array.from(mergedById.values());
  if (primaryPool.length > 0) {
    const ranked = rankAutoplayCandidates(primaryPool, {
      profile,
      config: room.autoplay,
      currentTrack: room.playback.currentTrack,
      queue: room.playback.queue,
      history: room.history,
      extraExcludedTracks: options?.extraExcludedTracks,
      avoidArtistKeys,
      jitterSeed: Date.now() ^ rotation,
    });

    const batch = selectDiversePicksFromRanked(ranked, targetCount, picked);
    picked.push(...batch);
    if (picked.length > 0) {
      logger.info('autoplay_track_selected', {
        roomCode: room.code,
        mode: room.autoplay.mode,
        moodHint: room.autoplay.moodHint || null,
        poolSize: primaryPool.length,
        pickedCount: picked.length,
        topTitle: picked[0].metadata.title,
        topArtist: picked[0].metadata.artist,
      });
    }
  }

  if (picked.length >= targetCount) {
    return picked.slice(0, targetCount);
  }

  // Fallback pass 1: broader song query matching mood if set
  const mood = room.autoplay.moodHint.trim();
  try {
    const fallbackQuery = mood
      ? `${mood} popular songs official audio`
      : 'indie electronic chill songs official audio';
    const fallbackReason = mood ? `Mood · ${mood}` : 'Autoplay discovery pick';
    const fallbackSourceTag: AutoplayQuerySource = mood ? 'mood' : 'related_artists';
    const fallbackResults = await searchYouTube(fallbackQuery, 15);
    addBatchToPool(fallbackResults, fallbackSourceTag, fallbackReason, fallbackQuery);

    const taggedFallback: TaggedCandidate[] = fallbackResults.map((item) => ({
      ...item,
      sourceTag: fallbackSourceTag,
      reason: fallbackReason,
      query: fallbackQuery,
    }));

    const strictFallback = rankAutoplayCandidates(taggedFallback, {
      profile,
      config: room.autoplay,
      currentTrack: room.playback.currentTrack,
      queue: room.playback.queue,
      history: room.history,
      extraExcludedTracks: options?.extraExcludedTracks,
      avoidArtistKeys,
      jitterSeed: Date.now(),
    });
    picked.push(...selectDiversePicksFromRanked(strictFallback, targetCount - picked.length, picked));
    if (picked.length >= targetCount) {
      return picked.slice(0, targetCount);
    }
  } catch (err) {
    logger.warn('autoplay_fallback_failed', {
      roomCode: room.code,
      message: err instanceof Error ? err.message : String(err),
    });
  }

  // Fallback pass 2: relax duration/mix limits while STILL strictly respecting dislikes,
  // duplicate songs, & blocked/avoided artists
  const fullPool = Array.from(mergedById.values());
  if (fullPool.length > 0 && picked.length < targetCount) {
    const relaxed = rankAutoplayCandidates(fullPool, {
      profile,
      config: room.autoplay,
      currentTrack: room.playback.currentTrack,
      queue: room.playback.queue,
      history: room.history,
      extraExcludedTracks: options?.extraExcludedTracks,
      avoidArtistKeys,
      relaxDurationAndLiveFilters: true,
      jitterSeed: Date.now(),
    });
    picked.push(...selectDiversePicksFromRanked(relaxed, targetCount - picked.length, picked));
  }

  return picked.slice(0, targetCount);
}

/**
 * Selects a single next Autoplay track for a room.
 */
export async function pickAutoplayTrackForRoom(
  room: RoomRuntime,
  options?: {
    extraExcludedYoutubeIds?: string[];
    extraExcludedTracks?: Array<{ youtubeId?: string; title: string; artist: string }>;
    avoidArtists?: string[];
  }
): Promise<AutoplayPickResult | null> {
  const picks = await pickAutoplayTracksForRoom(room, 1, options);
  return picks[0] ?? null;
}

