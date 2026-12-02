import { logger } from './logger';
import { searchYouTube } from './providers/youtube';
import type { ResolvedTrackMetadata } from './providers/types';
import { roomManager, type RoomRuntime } from './roomManager';
import {
  buildAutoplaySearchQueries,
  buildAutoplayTasteProfile,
  rankAutoplayCandidates,
  type AutoplayQuerySource,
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

/**
 * Selects the next Autoplay track for a room by reading its play history
 * and the individual song likes of room members, pooling results across
 * multiple diverse queries, respecting customization (mode, moodHint,
 * duration, repeats), and adapting away from dislikes & artist loops.
 */
export async function pickAutoplayTrackForRoom(
  room: RoomRuntime,
  options?: {
    extraExcludedYoutubeIds?: string[];
    extraExcludedTracks?: Array<{ youtubeId?: string; title: string; artist: string }>;
    avoidArtists?: string[];
  }
): Promise<AutoplayPickResult | null> {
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

  const rotation = room.autoplayRotationIndex;
  room.autoplayRotationIndex = (room.autoplayRotationIndex + 1) % 1000;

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

  const primaryPool = Array.from(mergedById.values());
  if (primaryPool.length > 0) {
    const ranked = rankAutoplayCandidates(primaryPool, {
      profile,
      config: room.autoplay,
      currentTrack: room.playback.currentTrack,
      queue: room.playback.queue,
      history: room.history,
      extraExcludedTracks: options?.extraExcludedTracks,
      avoidArtistKeys: options?.avoidArtists,
      jitterSeed: Date.now() ^ rotation,
    });

    if (ranked.length > 0) {
      const top = ranked[0];
      logger.info('autoplay_track_selected', {
        roomCode: room.code,
        mode: room.autoplay.mode,
        moodHint: room.autoplay.moodHint || null,
        sourceTag: top.candidate.sourceTag,
        query: top.candidate.query,
        poolSize: primaryPool.length,
        youtubeId: top.candidate.youtubeId,
        title: top.candidate.title,
        artist: top.candidate.artist,
        score: Math.round(top.score * 10) / 10,
      });
      return {
        metadata: toMetadata(top.candidate),
        reason: top.candidate.reason,
      };
    }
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
      avoidArtistKeys: options?.avoidArtists,
      jitterSeed: Date.now(),
    });
    if (strictFallback.length > 0) {
      return {
        metadata: toMetadata(strictFallback[0].candidate),
        reason: strictFallback[0].candidate.reason,
      };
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
  if (fullPool.length > 0) {
    const relaxed = rankAutoplayCandidates(fullPool, {
      profile,
      config: room.autoplay,
      currentTrack: room.playback.currentTrack,
      queue: room.playback.queue,
      history: room.history,
      extraExcludedTracks: options?.extraExcludedTracks,
      avoidArtistKeys: options?.avoidArtists,
      relaxDurationAndLiveFilters: true,
      jitterSeed: Date.now(),
    });
    if (relaxed.length > 0) {
      return {
        metadata: toMetadata(relaxed[0].candidate),
        reason: relaxed[0].candidate.reason || 'Autoplay pick',
      };
    }
  }

  return null;
}
