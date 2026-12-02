import type {
  AutoplayConfig,
  AutoplayDislike,
  AutoplayMode,
  HistoryItem,
  Track,
  TrackLikeRecord,
} from './types';

export const DEFAULT_AUTOPLAY_CONFIG: AutoplayConfig = {
  enabled: false,
  mode: 'similar',
  moodHint: '',
  allowRepeats: false,
  minDurationSec: 60,
  maxDurationSec: 600,
  blockedArtists: [],
  dislikedTracks: [],
};

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'your',
  'into',
  'official',
  'video',
  'audio',
  'music',
  'lyric',
  'lyrics',
  'visualizer',
  'feat',
  'ft',
  'featuring',
  'prod',
  'topic',
  'vevo',
  'hd',
  'hq',
  '4k',
  'mv',
  'remastered',
  'remaster',
  'version',
  'edit',
  'original',
  'song',
  'songs',
  'track',
  'youtube',
  'records',
  'entertainment',
]);

const NON_MUSIC_CLUTTER_RE =
  /\b(1\s*hour|2\s*hours|10\s*hours|full\s*album|podcast|interview|tutorial|reaction|unboxing|review|behind\s*the\s*scenes|making\s*of|compilation|playlist\s*mix)\b/i;

const LIVESTREAM_RADIO_RE = /\b(24\/7|live\s*stream|livestream|radio|beats\s+to\s+(relax|study|chill|game|sleep))\b/i;

const DERIVATIVE_UPLOAD_RE =
  /\b(slowed|reverb|sped\s*up|speed\s*up|nightcore|8d\s*audio|8d\b|bass\s*boosted|karaoke|instrumental|chipmunk|ringtone|pitched\s*up|pitched\s*down)\b/i;

const VERSION_NOISE_PAREN_RE =
  /\b(official|video|audio|music|lyrics?|visuali[sz]er|hd|hq|uhd|4k|8k|m\/?v|remaster(?:ed)?|explicit|clean|radio\s*edit|single|album|full|song|track|from\b|ost\b|soundtrack|live|acoustic|unplugged|slowed|reverb|sped\s*up|speed\s*up|nightcore|8d|bass|instrumental|karaoke|cover|remix|version|ver\.?|extended|short|clip|teaser|premiere|sessions?|vevo|topic|ft\.?|feat\.?|featuring|prod\.?|with\s+lyrics|on\s+screen|eng\s*sub|sub(?:bed|titles)?|cc|19\d\d|20\d\d)\b/i;

const STANDALONE_NOISE_PHRASES_RE =
  /\b(official\s+music\s+video|official\s+lyric\s+video|official\s+video|official\s+audio|official\s+visuali[sz]er|official\s+mv|lyric\s+video|lyrics\s+video|with\s+lyrics|on\s+screen\s+lyrics|full\s+video\s+song|full\s+audio\s+song|full\s+music\s+video|full\s+video|full\s+audio|full\s+song|music\s+video|audio\s+only|slowed\s*(?:\+|&|and)?\s*reverb|sped\s*up|speed\s*up|nightcore|8d\s+audio|bass\s+boosted|karaoke\s+version|instrumental\s+version|acoustic\s+version|live\s+performance|live\s+session|remastered|remaster|visuali[sz]er|lyrics|lyric|official|audio|video|4k|uhd|hd|hq|mv)\b/gi;

const INLINE_FEAT_RE =
  /\b(?:ft\.?|feat\.?|featuring|prod\.?\s*by|produced\s+by)\b[^|\-—–()[\]]*/gi;

const SONG_TITLE_STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'in',
  'on',
  'at',
  'to',
  'for',
  'and',
  'or',
  'by',
  'from',
  'with',
]);

export function cloneDefaultAutoplayConfig(): AutoplayConfig {
  return {
    ...DEFAULT_AUTOPLAY_CONFIG,
    blockedArtists: [],
    dislikedTracks: [],
  };
}

export function foldSongText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[&+/]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeArtistKey(artist: string): string {
  return artist
    .toLowerCase()
    .replace(/\s*-\s*topic\b/gi, '')
    .replace(/\b(vevo|official|music|records|channel)\b/gi, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeArtistForSongMatch(artist: string): string {
  return foldSongText(
    artist
      .replace(/\s*-\s*topic\b/gi, '')
      .replace(/vevo\b/gi, '')
      .replace(/\b(official|music|records|recordings|entertainment|channel|tv|media)\b/gi, '')
  );
}

function stripUploadClutter(rawTitle: string): string {
  return rawTitle
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/【[^】]*】/g, ' ')
    .replace(/\(([^)]*)\)/g, (full, inner: string) =>
      VERSION_NOISE_PAREN_RE.test(inner) || inner.trim().length === 0 ? ' ' : ` ${inner} `
    )
    .replace(INLINE_FEAT_RE, ' ')
    .replace(STANDALONE_NOISE_PHRASES_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isDerivativeUploadTitle(title: string): boolean {
  return DERIVATIVE_UPLOAD_RE.test(title);
}

export interface SongIdentity {
  coreTitle: string;
  coreTokens: string[];
  artistKey: string;
  dashPair: [string, string] | null;
  allText: string;
  isDerivativeUpload: boolean;
}

function compactKey(s: string): string {
  return s.replace(/\s+/g, '');
}

function artistNamesMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const ca = compactKey(a);
  const cb = compactKey(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  const shorter = ca.length <= cb.length ? ca : cb;
  const longer = ca.length <= cb.length ? cb : ca;
  if (shorter.length >= 4 && longer.includes(shorter)) {
    return true;
  }
  const aNoThe = a.replace(/^the\s+/, '');
  const bNoThe = b.replace(/^the\s+/, '');
  return Boolean(aNoThe && bNoThe && compactKey(aNoThe) === compactKey(bNoThe));
}

function tokenizeTitleWords(foldedTitle: string): string[] {
  if (!foldedTitle) return [];
  const words = foldedTitle.split(/\s+/).filter(Boolean);
  const nonStop = words.filter((w) => !SONG_TITLE_STOP_WORDS.has(w));
  return Array.from(new Set(nonStop.length > 0 ? nonStop : words));
}

/**
 * Extracts a canonical song identity from a YouTube title + channel/artist so
 * different video uploads of the same song (Official Video, Topic, Lyrics,
 * Slowed+Reverb, Live, Acoustic, re-uploads, pipe-separated OST titles) match.
 */
export function extractSongIdentity(input: { title: string; artist: string }): SongIdentity {
  const artistKey = normalizeArtistForSongMatch(input.artist || '');
  const isDerivativeUpload = isDerivativeUploadTitle(input.title || '');

  // Split pipe/bullet sections first: on YouTube the song title is in the primary segment
  const pipeParts = (input.title || '')
    .split(/\s*(?:\||•|·|\/\/)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);

  const primaryRaw = pipeParts[0] || input.title || '';
  const cleanedPrimary = stripUploadClutter(primaryRaw);

  // Split "Artist - Title" / "Title - Artist" / "Song - Movie" on dash or colon separators
  const rawDashParts = cleanedPrimary
    .split(/\s+[-–—:]\s+|\s*[-–—]\s+/)
    .map((part) => foldSongText(stripUploadClutter(part)))
    .filter(Boolean);

  let coreTitle = '';
  let dashPair: [string, string] | null = null;

  if (rawDashParts.length >= 2) {
    const left = rawDashParts[0];
    const right = rawDashParts[1];
    if (artistKey && artistNamesMatch(artistKey, left)) {
      coreTitle = right;
    } else if (artistKey && artistNamesMatch(artistKey, right)) {
      coreTitle = left;
    } else {
      dashPair = [left, right];
      coreTitle = right;
    }
  } else if (rawDashParts.length === 1) {
    coreTitle = rawDashParts[0];
  } else {
    coreTitle = foldSongText(stripUploadClutter(input.title || ''));
  }

  // If the channel artist name is glued at the very start of coreTitle without a dash, strip it
  if (!dashPair && artistKey && artistKey.length >= 3 && coreTitle.startsWith(`${artistKey} `)) {
    const remainder = coreTitle.slice(artistKey.length).trim();
    if (remainder.length >= 2) {
      coreTitle = remainder;
    }
  }

  const allText = foldSongText(`${input.title || ''} ${input.artist || ''}`);
  return {
    coreTitle,
    coreTokens: tokenizeTitleWords(coreTitle),
    artistKey,
    dashPair,
    allText,
    isDerivativeUpload,
  };
}

function titlesMatchStrongly(titleA: string, titleB: string): boolean {
  if (!titleA || !titleB) return false;
  if (titleA === titleB) return true;
  if (compactKey(titleA) === compactKey(titleB)) return true;

  const tokensA = tokenizeTitleWords(titleA);
  const tokensB = tokenizeTitleWords(titleB);
  if (tokensA.length === 0 || tokensB.length === 0) return false;

  const setB = new Set(tokensB);
  let overlap = 0;
  for (const tok of tokensA) {
    if (setB.has(tok)) overlap += 1;
  }
  if (overlap === 0) return false;

  const dice = (2 * overlap) / (tokensA.length + tokensB.length);
  if (overlap >= 2 && dice >= 0.8) return true;

  // Handle "instant crush" vs "instant crush julian casablancas" when one fully contains the other
  const shorter = titleA.length <= titleB.length ? titleA : titleB;
  const longer = titleA.length <= titleB.length ? titleB : titleA;
  const shorterTokens = tokensA.length <= tokensB.length ? tokensA : tokensB;
  if (
    shorterTokens.length >= 2 &&
    shorter.length >= 8 &&
    (longer.startsWith(`${shorter} `) || longer.endsWith(` ${shorter}`))
  ) {
    return true;
  }

  return false;
}

function sameArtistContext(a: SongIdentity, b: SongIdentity): boolean {
  if (a.artistKey && b.artistKey && artistNamesMatch(a.artistKey, b.artistKey)) {
    return true;
  }
  if (a.artistKey && a.artistKey.length >= 3) {
    if (
      b.allText.includes(a.artistKey) ||
      compactKey(b.allText).includes(compactKey(a.artistKey))
    ) {
      return true;
    }
  }
  if (b.artistKey && b.artistKey.length >= 3) {
    if (
      a.allText.includes(b.artistKey) ||
      compactKey(a.allText).includes(compactKey(b.artistKey))
    ) {
      return true;
    }
  }
  if (a.dashPair && b.dashPair) {
    if (
      artistNamesMatch(a.dashPair[0], b.dashPair[0]) ||
      artistNamesMatch(a.dashPair[0], b.dashPair[1]) ||
      artistNamesMatch(a.dashPair[1], b.dashPair[0])
    ) {
      return true;
    }
  }
  return false;
}

function isDistinctiveTitle(title: string): boolean {
  const words = title.split(/\s+/).filter(Boolean);
  return title.length >= 5 || words.length >= 2;
}

/**
 * Returns true if two YouTube tracks represent the same underlying song
 * (even when uploaded under different video IDs or channels), while avoiding
 * false positives on genuinely different songs by the same artist.
 */
export function areSameSong(a: SongIdentity, b: SongIdentity): boolean {
  if (!a.coreTitle || !b.coreTitle) return false;

  const artistAligned = sameArtistContext(a, b);

  // Case 1: Both tracks have unresolved "Left - Right" dash pairs (e.g. two 3rd-party lyrics channels)
  if (a.dashPair && b.dashPair) {
    const [aL, aR] = a.dashPair;
    const [bL, bR] = b.dashPair;

    // Exact or reversed "Artist - Song" vs "Song - Artist"
    if (
      (titlesMatchStrongly(aL, bL) && titlesMatchStrongly(aR, bR)) ||
      (titlesMatchStrongly(aL, bR) && titlesMatchStrongly(aR, bL))
    ) {
      return true;
    }

    // Same song title on right side with compatible artist spelling on left (e.g. "Weeknd" vs "The Weeknd")
    if (titlesMatchStrongly(aR, bR) && isDistinctiveTitle(aR)) {
      if (artistNamesMatch(aL, bL) || artistAligned || aR.split(/\s+/).length >= 2) {
        return true;
      }
    }

    // Same song title on left side ONLY when right side is clearly a movie/album/tag, NOT two different songs by same artist
    return false;
  }

  // Case 2: One track has an unresolved "Left - Right" pair and the other has a resolved coreTitle
  if (a.dashPair || b.dashPair) {
    const paired = a.dashPair ? a : b;
    const single = a.dashPair ? b : a;
    const [pL, pR] = paired.dashPair!;

    const rightMatches =
      titlesMatchStrongly(single.coreTitle, pR) &&
      (!single.artistKey || !artistNamesMatch(single.artistKey, pR));
    if (rightMatches) {
      if (
        (single.artistKey && artistNamesMatch(single.artistKey, pL)) ||
        artistAligned ||
        isDistinctiveTitle(single.coreTitle)
      ) {
        return true;
      }
    }

    const leftMatches =
      titlesMatchStrongly(single.coreTitle, pL) &&
      (!single.artistKey || !artistNamesMatch(single.artistKey, pL));
    if (leftMatches) {
      if (
        (single.artistKey && artistNamesMatch(single.artistKey, pR)) ||
        artistAligned ||
        single.coreTitle.length >= 6
      ) {
        return true;
      }
    }

    return false;
  }

  // Case 3: Both tracks have a single resolved coreTitle (Topic, Official channel, or title-only upload)
  if (titlesMatchStrongly(a.coreTitle, b.coreTitle)) {
    if (artistAligned) return true;
    if (isDistinctiveTitle(a.coreTitle) && isDistinctiveTitle(b.coreTitle)) {
      return true;
    }
  }

  return false;
}

export function cleanTrackTitleForQuery(title: string): string {
  return title
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*(official|video|audio|lyric|visualizer|hd|4k|remaster|mv)[^)]*\)/gi, ' ')
    .replace(/\b(official\s*(music\s*)?video|official\s*audio|lyric\s*video|lyrics|visualizer|hd|4k)\b/gi, ' ')
    .replace(/[|•·]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

export function extractMeaningfulTokens(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !STOP_WORDS.has(tok) && !/^\d+$/.test(tok));
  return Array.from(new Set(cleaned));
}

export function sanitizeAutoplayConfig(
  raw: Partial<AutoplayConfig> | null | undefined,
  base: AutoplayConfig = DEFAULT_AUTOPLAY_CONFIG
): AutoplayConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...base,
      blockedArtists: [...base.blockedArtists],
      dislikedTracks: [...base.dislikedTracks],
    };
  }

  const mode: AutoplayMode =
    raw.mode === 'similar' || raw.mode === 'discovery' || raw.mode === 'familiar'
      ? raw.mode
      : base.mode;

  const moodHint =
    typeof raw.moodHint === 'string'
      ? raw.moodHint.replace(/\s+/g, ' ').trim().slice(0, 80)
      : base.moodHint;

  const minDurationSec =
    typeof raw.minDurationSec === 'number' && Number.isFinite(raw.minDurationSec)
      ? Math.max(0, Math.min(300, Math.round(raw.minDurationSec)))
      : base.minDurationSec;

  const maxDurationSec =
    typeof raw.maxDurationSec === 'number' && Number.isFinite(raw.maxDurationSec)
      ? Math.max(Math.max(minDurationSec + 30, 120), Math.min(7200, Math.round(raw.maxDurationSec)))
      : base.maxDurationSec;

  const blockedArtistsSource = Array.isArray(raw.blockedArtists)
    ? raw.blockedArtists
    : base.blockedArtists;
  const seenBlocked = new Set<string>();
  const blockedArtists: string[] = [];
  for (const item of blockedArtistsSource) {
    if (typeof item !== 'string') continue;
    const trimmed = item.replace(/\s+/g, ' ').trim().slice(0, 80);
    const key = normalizeArtistKey(trimmed);
    if (!trimmed || !key || seenBlocked.has(key)) continue;
    seenBlocked.add(key);
    blockedArtists.push(trimmed);
    if (blockedArtists.length >= 50) break;
  }

  const dislikesSource = Array.isArray(raw.dislikedTracks)
    ? raw.dislikedTracks
    : base.dislikedTracks;
  const seenDislikes = new Set<string>();
  const dislikedTracks: AutoplayDislike[] = [];
  for (const item of dislikesSource) {
    if (!item || typeof item !== 'object') continue;
    const ytId = typeof item.youtubeId === 'string' ? item.youtubeId.trim() : '';
    if (!ytId || seenDislikes.has(ytId)) continue;
    seenDislikes.add(ytId);
    dislikedTracks.push({
      youtubeId: ytId,
      title: typeof item.title === 'string' ? item.title.slice(0, 140) : 'Unknown track',
      artist: typeof item.artist === 'string' ? item.artist.slice(0, 100) : 'Unknown artist',
      dislikedAt:
        typeof item.dislikedAt === 'string' ? item.dislikedAt : new Date().toISOString(),
    });
    if (dislikedTracks.length >= 100) break;
  }

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    mode,
    moodHint,
    allowRepeats: typeof raw.allowRepeats === 'boolean' ? raw.allowRepeats : base.allowRepeats,
    minDurationSec,
    maxDurationSec,
    blockedArtists,
    dislikedTracks,
  };
}

/**
 * Records a user's "Not interested" signal and adapts Autoplay preferences.
 * Disliking 2+ songs by the same artist (or explicitly blocking them) automatically
 * adds that artist to blockedArtists so Autoplay decisively steers away.
 */
export function applyDislikeToAutoplayConfig(
  config: AutoplayConfig,
  track: Pick<Track, 'youtubeId' | 'title' | 'artist'>,
  options?: { blockArtist?: boolean; nowIso?: string }
): { nextConfig: AutoplayConfig; autoBlockedArtist: boolean } {
  const nowIso = options?.nowIso || new Date().toISOString();
  const nextDislikes: AutoplayDislike[] = [
    {
      youtubeId: track.youtubeId,
      title: track.title,
      artist: track.artist,
      dislikedAt: nowIso,
    },
    ...config.dislikedTracks.filter((d) => d.youtubeId !== track.youtubeId),
  ].slice(0, 100);

  const artistKey = normalizeArtistKey(track.artist);
  const dislikesForArtist = artistKey
    ? nextDislikes.filter((d) => normalizeArtistKey(d.artist) === artistKey).length
    : 0;

  const alreadyBlocked =
    Boolean(artistKey) &&
    config.blockedArtists.some((a) => normalizeArtistKey(a) === artistKey);

  const shouldBlockArtist =
    Boolean(artistKey) && !alreadyBlocked && (Boolean(options?.blockArtist) || dislikesForArtist >= 2);

  const nextBlocked = shouldBlockArtist
    ? [track.artist.replace(/\s*-\s*topic\b/gi, '').trim(), ...config.blockedArtists].slice(0, 50)
    : [...config.blockedArtists];

  return {
    nextConfig: sanitizeAutoplayConfig({
      ...config,
      blockedArtists: nextBlocked,
      dislikedTracks: nextDislikes,
    }),
    autoBlockedArtist: shouldBlockArtist,
  };
}

export interface AutoplayTasteProfile {
  likedArtistWeights: Map<string, number>;
  likedArtistDisplay: Map<string, string>;
  artistLikerUsernames: Map<string, string[]>;
  penalizedArtistCounts: Map<string, number>;
  likedTokens: Map<string, number>;
  penalizedTokens: Map<string, number>;
  seedTracks: Array<{
    title: string;
    artist: string;
    cleanTitle: string;
    artistKey: string;
    likedBy: string[];
  }>;
  blockedArtistKeys: Set<string>;
  dislikedVideoIds: Set<string>;
  contributingMembers: string[];
}

/**
 * Analyzes room listening history, current track, AND individual member song likes
 * against dislike/block feedback to produce a balanced group taste profile for Autoplay.
 *
 * Member likes use per-member diminishing returns so every listener shapes the vibe,
 * and artists/songs liked by multiple distinct members earn a strong consensus bonus.
 */
export function buildAutoplayTasteProfile(
  history: HistoryItem[],
  currentTrack: Track | null,
  config: AutoplayConfig,
  memberLikes: TrackLikeRecord[] = []
): AutoplayTasteProfile {
  const dislikedVideoIds = new Set(config.dislikedTracks.map((d) => d.youtubeId));
  const blockedArtistKeys = new Set(
    config.blockedArtists.map((a) => normalizeArtistKey(a)).filter(Boolean)
  );

  const penalizedArtistCounts = new Map<string, number>();
  for (const d of config.dislikedTracks) {
    const key = normalizeArtistKey(d.artist);
    if (key) {
      penalizedArtistCounts.set(key, (penalizedArtistCounts.get(key) || 0) + 1);
    }
  }

  // Combine current track + recent history (most recent first)
  const orderedTracks: Track[] = [];
  if (currentTrack) orderedTracks.push(currentTrack);
  for (const item of history) {
    orderedTracks.push(item.track);
  }

  const likedArtistWeights = new Map<string, number>();
  const likedArtistDisplay = new Map<string, string>();
  const artistLikerSets = new Map<string, Set<string>>();
  const likedTokens = new Map<string, number>();
  const seedTracks: Array<{
    title: string;
    artist: string;
    cleanTitle: string;
    artistKey: string;
    likedBy: string[];
  }> = [];
  const seedIndexByKey = new Map<string, number>();
  const contributingMembersSet = new Set<string>();

  // 1. Individual member song likes (strongest explicit taste signal!)
  // Group likes by track so multi-member favorites rise to the top of seedTracks
  const likesByTrack = new Map<
    string,
    {
      youtubeId: string;
      title: string;
      artist: string;
      likers: Array<{ userId: number; username: string }>;
    }
  >();
  const memberLikeCount = new Map<number, number>();

  for (const like of memberLikes.slice(0, 120)) {
    if (!like.youtubeId || dislikedVideoIds.has(like.youtubeId)) continue;
    const artistKey = normalizeArtistKey(like.artist);
    if (artistKey && blockedArtistKeys.has(artistKey)) continue;

    contributingMembersSet.add(like.username);
    const rankForMember = (memberLikeCount.get(like.userId) || 0) + 1;
    memberLikeCount.set(like.userId, rankForMember);

    const dislikePenaltyCount = artistKey ? penalizedArtistCounts.get(artistKey) || 0 : 0;
    const penaltyMultiplier = dislikePenaltyCount > 0 ? Math.pow(0.45, dislikePenaltyCount) : 1;
    // Gentle diminishing returns per member so quieter listeners are still represented fairly
    const memberFairnessWeight = (1.9 / Math.sqrt(rankForMember)) * penaltyMultiplier;

    if (artistKey) {
      let likerSet = artistLikerSets.get(artistKey);
      if (!likerSet) {
        likerSet = new Set<string>();
        artistLikerSets.set(artistKey, likerSet);
      }
      const isNewMemberForArtist = !likerSet.has(like.username);
      likerSet.add(like.username);
      // Multi-member overlap bonus when 2+ distinct members like the same artist
      const consensusBonus = isNewMemberForArtist && likerSet.size >= 2 ? 1.45 : 0;
      likedArtistWeights.set(
        artistKey,
        (likedArtistWeights.get(artistKey) || 0) + memberFairnessWeight + consensusBonus
      );
      if (!likedArtistDisplay.has(artistKey)) {
        likedArtistDisplay.set(
          artistKey,
          like.artist.replace(/\s*-\s*topic\b/gi, '').trim() || like.artist
        );
      }
    }

    const cleanTitle = cleanTrackTitleForQuery(like.title);
    for (const token of extractMeaningfulTokens(`${cleanTitle} ${like.artist}`)) {
      likedTokens.set(token, (likedTokens.get(token) || 0) + memberFairnessWeight);
    }

    let bucket = likesByTrack.get(like.youtubeId);
    if (!bucket) {
      bucket = {
        youtubeId: like.youtubeId,
        title: like.title,
        artist: like.artist,
        likers: [],
      };
      likesByTrack.set(like.youtubeId, bucket);
    }
    if (!bucket.likers.some((u) => u.userId === like.userId)) {
      bucket.likers.push({ userId: like.userId, username: like.username });
    }
  }

  // Sort liked seed tracks so multi-member favorites come first
  const sortedLikedBuckets = Array.from(likesByTrack.values()).sort(
    (a, b) => b.likers.length - a.likers.length
  );
  for (const bucket of sortedLikedBuckets) {
    const artistKey = normalizeArtistKey(bucket.artist);
    const dislikePenaltyCount = artistKey ? penalizedArtistCounts.get(artistKey) || 0 : 0;
    if (dislikePenaltyCount > 0) continue;
    const cleanTitle = cleanTrackTitleForQuery(bucket.title);
    if (!cleanTitle) continue;
    const seedKey = `${artistKey}:${cleanTitle.toLowerCase()}`;
    if (!seedIndexByKey.has(seedKey)) {
      seedIndexByKey.set(seedKey, seedTracks.length);
      seedTracks.push({
        title: bucket.title,
        artist: bucket.artist.replace(/\s*-\s*topic\b/gi, '').trim() || bucket.artist,
        cleanTitle,
        artistKey,
        likedBy: bucket.likers.map((u) => u.username),
      });
    }
  }

  // 2. Room listening history + current track
  for (let i = 0; i < Math.min(orderedTracks.length, 30); i++) {
    const track = orderedTracks[i];
    if (dislikedVideoIds.has(track.youtubeId)) continue;

    const artistKey = normalizeArtistKey(track.artist);
    if (artistKey && blockedArtistKeys.has(artistKey)) continue;

    const dislikePenaltyCount = artistKey ? penalizedArtistCounts.get(artistKey) || 0 : 0;
    // Recency decay: recent songs matter more; human-queued tracks outweigh autoplayed tracks
    const recencyWeight = Math.max(0.25, 1.35 - i * 0.065);
    const sourceMultiplier = track.autoplay ? 0.7 : 1.35;
    const penaltyMultiplier = dislikePenaltyCount > 0 ? Math.pow(0.45, dislikePenaltyCount) : 1;
    const weight = recencyWeight * sourceMultiplier * penaltyMultiplier;

    if (artistKey) {
      likedArtistWeights.set(artistKey, (likedArtistWeights.get(artistKey) || 0) + weight);
      if (!likedArtistDisplay.has(artistKey)) {
        likedArtistDisplay.set(
          artistKey,
          track.artist.replace(/\s*-\s*topic\b/gi, '').trim() || track.artist
        );
      }
    }

    const cleanTitle = cleanTrackTitleForQuery(track.title);
    for (const token of extractMeaningfulTokens(`${cleanTitle} ${track.artist}`)) {
      likedTokens.set(token, (likedTokens.get(token) || 0) + weight);
    }

    const seedDedupeKey = `${artistKey}:${cleanTitle.toLowerCase()}`;
    if (cleanTitle && !seedIndexByKey.has(seedDedupeKey) && dislikePenaltyCount === 0) {
      seedIndexByKey.set(seedDedupeKey, seedTracks.length);
      seedTracks.push({
        title: track.title,
        artist: track.artist.replace(/\s*-\s*topic\b/gi, '').trim() || track.artist,
        cleanTitle,
        artistKey,
        likedBy: [],
      });
    }
  }

  const artistLikerUsernames = new Map<string, string[]>();
  for (const [key, set] of artistLikerSets.entries()) {
    artistLikerUsernames.set(key, Array.from(set));
  }

  // Extract penalized tokens from disliked tracks, ignoring strongly liked tokens
  const penalizedTokens = new Map<string, number>();
  for (const d of config.dislikedTracks) {
    const tokens = extractMeaningfulTokens(`${cleanTrackTitleForQuery(d.title)} ${d.artist}`);
    for (const token of tokens) {
      const positive = likedTokens.get(token) || 0;
      if (positive < 1.5) {
        penalizedTokens.set(token, (penalizedTokens.get(token) || 0) + 1);
      }
    }
  }

  return {
    likedArtistWeights,
    likedArtistDisplay,
    artistLikerUsernames,
    penalizedArtistCounts,
    likedTokens,
    penalizedTokens,
    seedTracks,
    blockedArtistKeys,
    dislikedVideoIds,
    contributingMembers: Array.from(contributingMembersSet),
  };
}

export interface AutoplaySearchQuery {
  query: string;
  reason: string;
}

/**
 * Generates targeted YouTube search queries from the room's taste profile + user customization.
 */
export function buildAutoplaySearchQueries(
  profile: AutoplayTasteProfile,
  config: AutoplayConfig,
  rotationIndex = 0
): AutoplaySearchQuery[] {
  const queries: AutoplaySearchQuery[] = [];
  const mood = config.moodHint.trim();

  const rankedArtists = Array.from(profile.likedArtistWeights.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => ({ key, name: profile.likedArtistDisplay.get(key) || key }));

  const seed =
    profile.seedTracks.length > 0
      ? profile.seedTracks[rotationIndex % profile.seedTracks.length]
      : null;

  const primaryArtist =
    rankedArtists.length > 0 ? rankedArtists[rotationIndex % rankedArtists.length] : null;
  const secondaryArtist =
    rankedArtists.length > 1 ? rankedArtists[(rotationIndex + 1) % rankedArtists.length] : null;

  if (seed && primaryArtist) {
    const seedLikers = seed.likedBy;
    const primaryLikers = profile.artistLikerUsernames.get(primaryArtist.key) || [];
    const likersForReason = seedLikers.length > 0 ? seedLikers : primaryLikers;
    const memberTastePrefix =
      likersForReason.length >= 2
        ? `Loved by ${likersForReason[0]} & ${likersForReason[1]}`
        : likersForReason.length === 1
        ? `Matches ${likersForReason[0]}'s likes`
        : null;

    if (config.mode === 'familiar') {
      queries.push({
        query: mood
          ? `${primaryArtist.name} ${mood} official audio`
          : `${primaryArtist.name} best songs official audio`,
        reason: memberTastePrefix
          ? `${memberTastePrefix} · ${primaryArtist.name}`
          : mood
          ? `${primaryArtist.name} · ${mood}`
          : `More from ${primaryArtist.name}`,
      });
      if (secondaryArtist) {
        queries.push({
          query: `${secondaryArtist.name} top songs official audio`,
          reason: `From room taste · ${secondaryArtist.name}`,
        });
      }
    } else if (config.mode === 'discovery') {
      queries.push({
        query: mood
          ? `songs like ${primaryArtist.name} ${mood} music`
          : `artists similar to ${primaryArtist.name} songs`,
        reason: memberTastePrefix
          ? `${memberTastePrefix} · ${primaryArtist.name}`
          : mood
          ? `Discovering ${mood} via ${primaryArtist.name}`
          : `Discovery inspired by ${primaryArtist.name}`,
      });
      queries.push({
        query: mood
          ? `${mood} indie music audio`
          : `if you like ${seed.cleanTitle} ${seed.artist} songs`,
        reason: memberTastePrefix || `Fresh pick from your history`,
      });
    } else {
      // 'similar' balanced mode
      queries.push({
        query: mood
          ? `${seed.artist} ${mood} songs`
          : `songs like ${seed.cleanTitle} ${seed.artist}`,
        reason: memberTastePrefix
          ? `${memberTastePrefix} · ${seed.artist}`
          : mood
          ? `Similar to ${seed.artist} · ${mood}`
          : `Similar to ${seed.artist}`,
      });
      queries.push({
        query: secondaryArtist
          ? `${primaryArtist.name} ${secondaryArtist.name} vibe music`
          : `${primaryArtist.name} songs official audio`,
        reason: secondaryArtist
          ? `Blended from ${primaryArtist.name} & ${secondaryArtist.name}`
          : memberTastePrefix || `Based on ${primaryArtist.name}`,
      });
      queries.push({
        query: mood
          ? `artists similar to ${primaryArtist.name} ${mood} songs`
          : `artists similar to ${primaryArtist.name} songs official audio`,
        reason: memberTastePrefix || `Similar to ${primaryArtist.name}`,
      });
    }
  } else if (mood) {
    queries.push({
      query: `${mood} song official audio`,
      reason: `Autoplay · ${mood}`,
    });
    queries.push({
      query: `${mood} single track lyrics`,
      reason: `Autoplay · ${mood}`,
    });
  } else {
    // Brand-new room with no history and no mood hint yet
    const starterMixes = [
      { query: 'chill indie electronic songs official audio', reason: 'Autoplay starter mix' },
      { query: 'late night lo-fi synth pop songs', reason: 'Autoplay starter mix' },
      { query: 'feel good alternative indie songs audio', reason: 'Autoplay starter mix' },
    ];
    const picked = starterMixes[rotationIndex % starterMixes.length];
    queries.push(picked);
  }

  return queries;
}

export interface AutoplayCandidateInput {
  youtubeId: string;
  title: string;
  artist: string;
  durationSec: number;
}

export interface AutoplayRankingContext {
  profile: AutoplayTasteProfile;
  config: AutoplayConfig;
  currentTrack: Track | null;
  queue: Track[];
  history: HistoryItem[];
  extraExcludedTracks?: Array<{ youtubeId?: string; title: string; artist: string }>;
  avoidArtistKeys?: string[];
  relaxDurationAndLiveFilters?: boolean;
  jitterSeed?: number;
}

/**
 * Deterministic lightweight hash in [0, 1) for gentle tie-breaking variety.
 */
function deterministicJitter(videoId: string, seed: number): number {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < videoId.length; i++) {
    h = Math.imul(h ^ videoId.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return (h % 1000) / 1000;
}

/**
 * Filters out disliked/blocked/already-queued/duplicate-song/unsuitable candidates and ranks
 * remaining songs according to history taste profile, mode, mood hint, and dislikes.
 */
export function rankAutoplayCandidates<T extends AutoplayCandidateInput>(
  candidates: T[],
  ctx: AutoplayRankingContext
): Array<{ candidate: T; score: number }> {
  const { profile, config, currentTrack, queue, history } = ctx;
  const jitterSeed = ctx.jitterSeed ?? 1;

  const excludedVideoIds = new Set<string>(profile.dislikedVideoIds);
  const hardExcludedSongIdentities: SongIdentity[] = config.dislikedTracks.map((d) =>
    extractSongIdentity({ title: d.title, artist: d.artist })
  );

  if (currentTrack) {
    excludedVideoIds.add(currentTrack.youtubeId);
    hardExcludedSongIdentities.push(
      extractSongIdentity({ title: currentTrack.title, artist: currentTrack.artist })
    );
  }
  for (const q of queue) {
    excludedVideoIds.add(q.youtubeId);
    hardExcludedSongIdentities.push(extractSongIdentity({ title: q.title, artist: q.artist }));
  }
  for (const extra of ctx.extraExcludedTracks || []) {
    if (extra.youtubeId) excludedVideoIds.add(extra.youtubeId);
    if (extra.title) {
      hardExcludedSongIdentities.push(
        extractSongIdentity({ title: extra.title, artist: extra.artist || '' })
      );
    }
  }

  const historyVideoIds = new Set<string>();
  const veryRecentVideoIds = new Set<string>();
  const historySongIdentities: SongIdentity[] = [];
  for (let i = 0; i < history.length; i++) {
    const track = history[i].track;
    historyVideoIds.add(track.youtubeId);
    const songIdentity = extractSongIdentity({ title: track.title, artist: track.artist });
    historySongIdentities.push(songIdentity);
    if (i < 4) {
      veryRecentVideoIds.add(track.youtubeId);
      hardExcludedSongIdentities.push(songIdentity);
    }
  }

  const lastPlayedTrack = currentTrack ?? history[0]?.track ?? null;
  const lastArtistKey = lastPlayedTrack ? normalizeArtistKey(lastPlayedTrack.artist) : '';
  const temporaryAvoidArtistKeys = new Set(
    (ctx.avoidArtistKeys || []).map((a) => normalizeArtistKey(a)).filter(Boolean)
  );
  const moodTokens = extractMeaningfulTokens(config.moodHint);
  const moodWantsDerivative = DERIVATIVE_UPLOAD_RE.test(config.moodHint || '');
  const seenIds = new Set<string>();

  const scored: Array<{ candidate: T; score: number; identity: SongIdentity }> = [];

  for (const candidate of candidates) {
    if (!candidate.youtubeId || seenIds.has(candidate.youtubeId)) continue;
    seenIds.add(candidate.youtubeId);

    // Hard exclusions by exact YouTube ID
    if (excludedVideoIds.has(candidate.youtubeId)) continue;
    if (veryRecentVideoIds.has(candidate.youtubeId)) continue;
    if (!config.allowRepeats && historyVideoIds.has(candidate.youtubeId)) continue;

    // Cross-video duplicate-song exclusion (blocks lyric videos, Topic tracks, slowed/reverb,
    // official audio/video, and re-uploads of songs already played, queued, or disliked)
    const candidateIdentity = extractSongIdentity({
      title: candidate.title,
      artist: candidate.artist,
    });
    if (hardExcludedSongIdentities.some((excluded) => areSameSong(candidateIdentity, excluded))) {
      continue;
    }
    const matchesOlderHistorySong = historySongIdentities.some((hist) =>
      areSameSong(candidateIdentity, hist)
    );
    if (!config.allowRepeats && matchesOlderHistorySong) {
      continue;
    }

    const artistKey = normalizeArtistKey(candidate.artist);
    if (artistKey && profile.blockedArtistKeys.has(artistKey)) continue;
    if (artistKey && temporaryAvoidArtistKeys.has(artistKey)) continue;

    // Skip 24/7 livestreams / endless radios unless in relaxed fallback
    if (
      !ctx.relaxDurationAndLiveFilters &&
      candidate.durationSec === 0 &&
      LIVESTREAM_RADIO_RE.test(candidate.title)
    ) {
      continue;
    }

    // Duration guardrails (when duration is known and not in relaxed fallback)
    if (!ctx.relaxDurationAndLiveFilters && candidate.durationSec > 0) {
      if (candidate.durationSec < config.minDurationSec) continue;
      if (candidate.durationSec > config.maxDurationSec) continue;
    }

    // Skip obvious non-music long mixes/podcasts unless user explicitly raised maxDurationSec > 30min or relaxed fallback
    if (
      !ctx.relaxDurationAndLiveFilters &&
      config.maxDurationSec <= 1800 &&
      NON_MUSIC_CLUTTER_RE.test(candidate.title)
    ) {
      continue;
    }

    let score = 50;

    // Strongly prefer tracks with known finite duration over unknown-length/live videos
    if (candidate.durationSec === 0) {
      score -= 30;
    }

    // Prefer original tracks over slowed/reverb/nightcore/8D/karaoke re-uploads unless requested
    if (candidateIdentity.isDerivativeUpload && !moodWantsDerivative) {
      score -= 14;
    }

    // 1. Artist affinity according to Autoplay mode + multi-member like consensus bonus
    const artistAffinity = artistKey ? profile.likedArtistWeights.get(artistKey) || 0 : 0;
    const artistLikerCount = artistKey
      ? (profile.artistLikerUsernames.get(artistKey) || []).length
      : 0;
    if (config.mode === 'familiar') {
      score += Math.min(35, artistAffinity * 14);
    } else if (config.mode === 'discovery') {
      if (artistAffinity === 0) {
        score += 18; // Reward new artists
      } else {
        score -= Math.min(22, artistAffinity * 8);
      }
    } else {
      // 'similar' balanced
      score += Math.min(24, artistAffinity * 7);
    }

    // Group consensus bonus when multiple members liked this artist
    if (artistLikerCount >= 2 && config.mode !== 'discovery') {
      score += Math.min(18, artistLikerCount * 6);
    }

    // Avoid playing the exact same artist twice in a row unless familiar mode
    if (artistKey && lastArtistKey && artistKey === lastArtistKey && config.mode !== 'familiar') {
      score -= 18;
    }

    // 2. Strong adaptive downranking from "Not interested" feedback
    const artistDislikes = artistKey ? profile.penalizedArtistCounts.get(artistKey) || 0 : 0;
    if (artistDislikes > 0) {
      score -= artistDislikes * 65;
    }

    const candidateTokens = extractMeaningfulTokens(
      `${cleanTrackTitleForQuery(candidate.title)} ${candidate.artist}`
    );
    for (const tok of candidateTokens) {
      const positiveTok = profile.likedTokens.get(tok) || 0;
      if (positiveTok > 0) {
        score += Math.min(8, positiveTok * 2.5);
      }
      const dislikedTok = profile.penalizedTokens.get(tok) || 0;
      if (dislikedTok > 0) {
        score -= Math.min(24, dislikedTok * 12);
      }
    }

    // 3. Mood / genre hint alignment
    if (moodTokens.length > 0) {
      const candidateText = `${candidate.title} ${candidate.artist}`.toLowerCase();
      let matches = 0;
      for (const tok of moodTokens) {
        if (candidateText.includes(tok)) matches += 1;
      }
      score += matches * 11;
    }

    // 4. Sweet-spot song duration preference (2m – 6m)
    if (candidate.durationSec >= 120 && candidate.durationSec <= 380) {
      score += 6;
    }

    // 5. Penalty for repeats (same video or same song) when allowRepeats is enabled so fresh songs win first
    if (historyVideoIds.has(candidate.youtubeId) || matchesOlderHistorySong) {
      score -= 18;
    }

    // 6. Gentle deterministic variety jitter (0–6 pts)
    score += deterministicJitter(candidate.youtubeId, jitterSeed) * 6;

    scored.push({ candidate, score, identity: candidateIdentity });
  }

  scored.sort((a, b) => b.score - a.score);

  // Collapse duplicate uploads of the same song within the candidate pool, keeping the highest-ranked version
  const deduped: Array<{ candidate: T; score: number }> = [];
  const keptIdentities: SongIdentity[] = [];
  for (const item of scored) {
    if (keptIdentities.some((kept) => areSameSong(item.identity, kept))) {
      continue;
    }
    keptIdentities.push(item.identity);
    deduped.push({ candidate: item.candidate, score: item.score });
  }

  return deduped;
}
