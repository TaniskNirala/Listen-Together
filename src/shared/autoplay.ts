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
  /\b(slowed|reverb|sped\s*up|speed\s*up|nightcore|8d\s*audio|8d\b|bass\s*boosted|karaoke|instrumental|chipmunk|ringtone|pitched\s*up|pitched\s*down|mash-?up|medley|parody|type\s+beat)\b/i;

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

const MOOD_LEXICON: Record<string, string[]> = {
  chill: ['lofi', 'mellow', 'relax', 'ambient', 'downtempo', 'smooth', 'soft'],
  lofi: ['chill', 'beats', 'study', 'relax', 'dreamy', 'aesthetic'],
  upbeat: ['energetic', 'happy', 'dance', 'pop', 'feel good', 'groovy', 'funk'],
  workout: ['gym', 'hype', 'pump', 'energetic', 'phonk', 'electronic', 'trap'],
  gym: ['workout', 'hype', 'pump', 'energetic', 'motivation', 'bass'],
  party: ['dance', 'club', 'edm', 'pop', 'house', 'remix', 'upbeat'],
  'late night': ['midnight', 'chill', 'rnb', 'synthwave', 'drive', 'slow', 'moody'],
  night: ['midnight', 'late night', 'dreamy', 'ambient', 'synth', 'drive'],
  sad: ['heartbreak', 'emotional', 'melancholy', 'ballad', 'slow', 'acoustic'],
  heartbreak: ['sad', 'emotional', 'ballad', 'slow', 'acoustic'],
  romantic: ['love', 'rnb', 'soul', 'slow', 'ballad', 'soft', 'acoustic'],
  love: ['romantic', 'rnb', 'soul', 'ballad', 'sweet'],
  focus: ['study', 'instrumental', 'ambient', 'lofi', 'piano', 'calm'],
  study: ['focus', 'lofi', 'chill', 'ambient', 'instrumental'],
  acoustic: ['unplugged', 'guitar', 'folk', 'indie', 'soft', 'singer'],
  electronic: ['edm', 'house', 'synth', 'techno', 'dance', 'electro', 'future'],
  synthwave: ['retrowave', 'outrun', '80s', 'neon', 'cyberpunk', 'synth'],
  indie: ['alternative', 'dream pop', 'bedroom pop', 'shoegaze', 'folk'],
  dreamy: ['shoegaze', 'dream pop', 'ethereal', 'ambient', 'synth', 'indie'],
  bollywood: ['hindi', 'indian', 'arijit', 'romantic', 'desi'],
  hindi: ['bollywood', 'indian', 'desi', 'indie'],
  punjabi: ['desi', 'bhangra', 'hip hop', 'indian'],
  kpop: ['korean', 'pop', 'dance', 'idol'],
  anime: ['jpop', 'japanese', 'ost', 'opening'],
  retro: ['80s', '90s', 'vintage', 'classic', 'oldies', 'synthwave'],
  '90s': ['retro', 'classic', 'throwback', 'old school'],
  'hip hop': ['rap', 'trap', 'boom bap', 'beats', 'rnb'],
  rap: ['hip hop', 'trap', 'bars', 'drill'],
  rock: ['alternative', 'guitar', 'punk', 'metal', 'grunge', 'indie'],
  jazz: ['smooth', 'sax', 'blues', 'soul', 'bossa', 'lounge'],
};

export function expandMoodKeywords(moodHint: string): string[] {
  const normalized = moodHint.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  const expanded = new Set<string>();
  const baseTokens = extractMeaningfulTokens(normalized);
  for (const tok of baseTokens) {
    expanded.add(tok);
  }

  for (const [key, related] of Object.entries(MOOD_LEXICON)) {
    if (normalized.includes(key)) {
      for (const rel of related) {
        expanded.add(rel);
      }
    }
  }

  return Array.from(expanded);
}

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

  const PIPE_PREFIX_NOISE_RE =
    /^(?:free\s+copyright|no\s+copyright|copyright\s+free|royalty\s+free|ncs\b|promo\b|audio\b|lyrics?\b|music\b)/i;
  const primaryRaw =
    pipeParts.length >= 2 &&
    (PIPE_PREFIX_NOISE_RE.test(pipeParts[0]) ||
      (!/\s+[-–—]\s+/.test(pipeParts[0]) && /\s+[-–—]\s+/.test(pipeParts[1])))
      ? pipeParts[1]
      : pipeParts[0] || input.title || '';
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
    raw.mode === 'similar' ||
    raw.mode === 'discovery' ||
    raw.mode === 'familiar' ||
    raw.mode === 'liked'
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
    // Recency decay: recent songs matter more; human-queued tracks strongly outweigh autoplayed tracks
    // so autoplayed picks don't lock the room into a single artist echo chamber.
    const recencyWeight = Math.max(0.25, 1.35 - i * 0.065);
    const sourceMultiplier = track.autoplay ? 0.35 : 1.35;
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

export type AutoplayQuerySource =
  | 'mood'
  | 'related_artists'
  | 'artist_blend'
  | 'familiar_artist'
  | 'starter';

export interface AutoplaySearchQuery {
  query: string;
  reason: string;
  sourceTag: AutoplayQuerySource;
}

/**
 * Generates targeted, artist-diverse YouTube search queries from the room's taste profile
 * and user customization. When moodHint is set, mood-first queries take top priority so
 * the mood selector decisively steers recommendations across different artists.
 */
export function buildAutoplaySearchQueries(
  profile: AutoplayTasteProfile,
  config: AutoplayConfig,
  rotationIndex = 0
): AutoplaySearchQuery[] {
  const queries: AutoplaySearchQuery[] = [];
  const mood = config.moodHint.trim();
  const moodExpanded = mood ? expandMoodKeywords(mood) : [];
  const baseMoodTokens = new Set(extractMeaningfulTokens(mood));
  const extraMoodFlavors = moodExpanded.filter((term) => !baseMoodTokens.has(term));
  const rotatedFlavor =
    extraMoodFlavors.length > 0 ? extraMoodFlavors[rotationIndex % extraMoodFlavors.length] : '';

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

  const moodDirectVariants = mood
    ? [
        `${mood} songs official audio`,
        `best ${mood} music tracks`,
        rotatedFlavor ? `${mood} ${rotatedFlavor} songs audio` : `${mood} vibe hits audio`,
        `${mood} aesthetic songs lyrics`,
      ]
    : [];

  if (mood) {
    const primaryMoodQuery = moodDirectVariants[rotationIndex % moodDirectVariants.length];
    const secondaryMoodQuery =
      moodDirectVariants[(rotationIndex + 1) % moodDirectVariants.length];

    // Query 1 is ALWAYS mood-first (not locked to a single history artist)
    queries.push({
      query: primaryMoodQuery,
      reason: `Mood · ${mood}`,
      sourceTag: 'mood',
    });

    if (seed && primaryArtist) {
      if (config.mode === 'familiar') {
        queries.push({
          query: `${primaryArtist.name} ${mood} official audio`,
          reason: `${primaryArtist.name} · ${mood}`,
          sourceTag: 'artist_blend',
        });
        queries.push({
          query: secondaryArtist
            ? `${secondaryArtist.name} ${mood} songs`
            : secondaryMoodQuery,
          reason: secondaryArtist ? `${secondaryArtist.name} · ${mood}` : `Mood · ${mood}`,
          sourceTag: secondaryArtist ? 'artist_blend' : 'mood',
        });
      } else if (config.mode === 'discovery') {
        queries.push({
          query: `artists like ${primaryArtist.name} ${mood} songs`,
          reason: `Discovering ${mood} via ${primaryArtist.name}`,
          sourceTag: 'artist_blend',
        });
        queries.push({
          query: secondaryMoodQuery,
          reason: `Mood · ${mood}`,
          sourceTag: 'mood',
        });
      } else {
        // 'similar' balanced mode with mood
        queries.push({
          query: `artists similar to ${primaryArtist.name} ${mood} songs`,
          reason: `Mood · ${mood} (${primaryArtist.name} vibe)`,
          sourceTag: 'artist_blend',
        });
        queries.push({
          query: secondaryArtist
            ? `${secondaryArtist.name} ${mood} vibe songs`
            : secondaryMoodQuery,
          reason: `Mood · ${mood}`,
          sourceTag: secondaryArtist ? 'artist_blend' : 'mood',
        });
      }
    } else {
      queries.push({
        query: secondaryMoodQuery,
        reason: `Mood · ${mood}`,
        sourceTag: 'mood',
      });
    }

    return queries;
  }

  // No mood hint: diversify artists cleanly using room history + member likes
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
        query: `${primaryArtist.name} best songs official audio`,
        reason: memberTastePrefix
          ? `${memberTastePrefix} · ${primaryArtist.name}`
          : `More from ${primaryArtist.name}`,
        sourceTag: 'familiar_artist',
      });
      if (secondaryArtist) {
        queries.push({
          query: `${secondaryArtist.name} top songs official audio`,
          reason: `From room taste · ${secondaryArtist.name}`,
          sourceTag: 'familiar_artist',
        });
      }
      queries.push({
        query: `artists similar to ${primaryArtist.name} songs`,
        reason: `Similar to ${primaryArtist.name}`,
        sourceTag: 'related_artists',
      });
    } else if (config.mode === 'discovery') {
      queries.push({
        query: `artists similar to ${primaryArtist.name} songs`,
        reason: memberTastePrefix
          ? `${memberTastePrefix} · ${primaryArtist.name}`
          : `Discovery inspired by ${primaryArtist.name}`,
        sourceTag: 'related_artists',
      });
      queries.push({
        query: `if you like ${seed.cleanTitle} ${seed.artist} songs`,
        reason: memberTastePrefix || `Fresh pick from your history`,
        sourceTag: 'related_artists',
      });
      queries.push({
        query: `underrated songs like ${primaryArtist.name} official audio`,
        reason: `Discovery inspired by ${primaryArtist.name}`,
        sourceTag: 'related_artists',
      });
    } else {
      // 'similar' balanced mode — explicitly seek related/other artists so single-artist rooms stay diverse
      queries.push({
        query: `artists similar to ${primaryArtist.name} songs`,
        reason: memberTastePrefix
          ? `${memberTastePrefix} · ${primaryArtist.name}`
          : `Similar to ${primaryArtist.name}`,
        sourceTag: 'related_artists',
      });
      queries.push({
        query: `if you like ${seed.cleanTitle} ${seed.artist} songs`,
        reason: memberTastePrefix
          ? `${memberTastePrefix} · ${seed.artist}`
          : `Similar to ${seed.cleanTitle}`,
        sourceTag: 'related_artists',
      });
      queries.push({
        query: secondaryArtist
          ? `${secondaryArtist.name} similar artists songs official audio`
          : `songs with ${primaryArtist.name} vibe other artists`,
        reason: secondaryArtist
          ? `Blended from ${primaryArtist.name} & ${secondaryArtist.name}`
          : `Similar vibe to ${primaryArtist.name}`,
        sourceTag: secondaryArtist ? 'artist_blend' : 'related_artists',
      });
    }
  } else {
    // Brand-new room with no history and no mood hint yet
    const starterMixes = [
      {
        query: 'chill indie electronic songs official audio',
        reason: 'Autoplay starter mix',
        sourceTag: 'starter' as const,
      },
      {
        query: 'late night lo-fi synth pop songs',
        reason: 'Autoplay starter mix',
        sourceTag: 'starter' as const,
      },
      {
        query: 'feel good alternative indie songs audio',
        reason: 'Autoplay starter mix',
        sourceTag: 'starter' as const,
      },
    ];
    queries.push(starterMixes[rotationIndex % starterMixes.length]);
    queries.push(starterMixes[(rotationIndex + 1) % starterMixes.length]);
  }

  return queries;
}

export interface AutoplayCandidateInput {
  youtubeId: string;
  title: string;
  artist: string;
  durationSec: number;
  sourceTag?: AutoplayQuerySource;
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

  const recentTracks: Track[] = [];
  if (currentTrack) recentTracks.push(currentTrack);
  for (let i = 0; i < Math.min(history.length, 5); i++) {
    recentTracks.push(history[i].track);
  }

  const lastArtistKey = recentTracks[0] ? normalizeArtistKey(recentTracks[0].artist) : '';
  const recentArtistFirstIdx = new Map<string, number>();
  const recentArtistCounts = new Map<string, number>();
  for (let i = 0; i < recentTracks.length; i++) {
    const key = normalizeArtistKey(recentTracks[i].artist);
    if (!key) continue;
    if (!recentArtistFirstIdx.has(key)) {
      recentArtistFirstIdx.set(key, i);
    }
    recentArtistCounts.set(key, (recentArtistCounts.get(key) || 0) + 1);
  }

  const temporaryAvoidArtistKeys = new Set(
    (ctx.avoidArtistKeys || []).map((a) => normalizeArtistKey(a)).filter(Boolean)
  );
  const hasMood = config.moodHint.trim().length > 0;
  const moodTokens = extractMeaningfulTokens(config.moodHint);
  const moodTokenSet = new Set(moodTokens);
  const moodExpandedTokens = hasMood
    ? expandMoodKeywords(config.moodHint).filter((t) => !moodTokenSet.has(t))
    : [];
  const moodWantsDerivative = DERIVATIVE_UPLOAD_RE.test(config.moodHint || '');
  const seenIds = new Set<string>();

  const scored: Array<{
    candidate: T;
    score: number;
    identity: SongIdentity;
    artistKey: string;
  }> = [];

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

    const channelArtistKey = normalizeArtistKey(candidate.artist);
    const candidateArtistKeys = new Set<string>();
    if (channelArtistKey) candidateArtistKeys.add(channelArtistKey);
    if (candidateIdentity.dashPair) {
      const leftKey = normalizeArtistKey(candidateIdentity.dashPair[0]);
      const rightKey = normalizeArtistKey(candidateIdentity.dashPair[1]);
      if (leftKey) candidateArtistKeys.add(leftKey);
      if (rightKey) candidateArtistKeys.add(rightKey);
    }

    const mentionsArtistInText = (targetKey: string): boolean => {
      if (!targetKey || targetKey.length < 4) return false;
      return ` ${candidateIdentity.allText} `.includes(` ${targetKey} `);
    };

    let isBlockedArtist = false;
    let isTempAvoidArtist = false;
    for (const k of candidateArtistKeys) {
      if (profile.blockedArtistKeys.has(k)) isBlockedArtist = true;
      if (temporaryAvoidArtistKeys.has(k)) isTempAvoidArtist = true;
    }
    if (!isBlockedArtist) {
      for (const blockedKey of profile.blockedArtistKeys) {
        if (mentionsArtistInText(blockedKey)) {
          isBlockedArtist = true;
          break;
        }
      }
    }
    if (!isTempAvoidArtist) {
      for (const avoidKey of temporaryAvoidArtistKeys) {
        if (mentionsArtistInText(avoidKey)) {
          isTempAvoidArtist = true;
          break;
        }
      }
    }
    if (isBlockedArtist || isTempAvoidArtist) continue;

    // Resolve the most relevant artist key (catches 3rd-party lyrics uploads & mashups of a recently played artist)
    let artistKey = channelArtistKey;
    for (const k of candidateArtistKeys) {
      if (recentArtistFirstIdx.has(k)) {
        artistKey = k;
        break;
      }
    }
    if (!recentArtistFirstIdx.has(artistKey)) {
      for (const [recentKey] of recentArtistFirstIdx) {
        if (mentionsArtistInText(recentKey)) {
          artistKey = recentKey;
          break;
        }
      }
    }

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

    // Prefer original tracks over slowed/reverb/nightcore/8D/karaoke/mashup re-uploads unless requested
    if (candidateIdentity.isDerivativeUpload && !moodWantsDerivative) {
      score -= 22;
    }

    // 1. Artist affinity according to Autoplay mode + recent-artist diversity cooldown
    const artistAffinity = artistKey ? profile.likedArtistWeights.get(artistKey) || 0 : 0;
    const artistLikerCount = artistKey
      ? (profile.artistLikerUsernames.get(artistKey) || []).length
      : 0;
    const recentIdx = artistKey ? recentArtistFirstIdx.get(artistKey) : undefined;
    const recentCount = artistKey ? recentArtistCounts.get(artistKey) || 0 : 0;
    const isRecentlyPlayedArtist = recentIdx !== undefined;

    if (config.mode === 'familiar') {
      score += Math.min(32, artistAffinity * 12);
    } else if (config.mode === 'discovery') {
      if (artistAffinity === 0) {
        score += 24; // Reward fresh artists
      } else {
        score -= Math.min(28, artistAffinity * 10);
      }
    } else {
      // 'similar' balanced: gently reward room taste ONLY when the artist isn't on cooldown
      if (!isRecentlyPlayedArtist) {
        score += hasMood
          ? Math.min(10, artistAffinity * 3)
          : Math.min(16, artistAffinity * 5);
      }
    }

    // Group consensus bonus when multiple members liked this artist (dampened if recently played)
    if (artistLikerCount >= 2 && config.mode !== 'discovery') {
      if (!isRecentlyPlayedArtist) {
        score += Math.min(18, artistLikerCount * 6);
      } else if (recentIdx >= 3) {
        score += 6;
      }
    }

    // Strong anti-monotony cooldown across recent tracks so Autoplay rotates artists cleanly
    if (isRecentlyPlayedArtist) {
      if (config.mode === 'familiar') {
        if (recentIdx === 0) score -= 28;
        else if (recentIdx === 1) score -= 12;
        if (recentCount >= 2) score -= 12 * (recentCount - 1);
      } else if (config.mode === 'discovery') {
        if (recentIdx === 0) score -= 80;
        else if (recentIdx === 1) score -= 45;
        else score -= 24;
        if (recentCount >= 2) score -= 24 * (recentCount - 1);
      } else {
        // 'similar' balanced
        if (recentIdx === 0) score -= 65;
        else if (recentIdx === 1) score -= 35;
        else score -= 16;
        if (recentCount >= 2) score -= 22 * (recentCount - 1);
      }
    }

    // 2. Strong adaptive downranking from "Not interested" feedback
    const artistDislikes = artistKey ? profile.penalizedArtistCounts.get(artistKey) || 0 : 0;
    if (artistDislikes > 0) {
      score -= artistDislikes * 65;
    }

    const candidateTokens = extractMeaningfulTokens(
      `${cleanTrackTitleForQuery(candidate.title)} ${candidate.artist}`
    );
    const artistTokens = new Set(extractMeaningfulTokens(candidate.artist));
    for (const tok of candidateTokens) {
      const positiveTok = profile.likedTokens.get(tok) || 0;
      if (positiveTok > 0 && !(isRecentlyPlayedArtist && artistTokens.has(tok))) {
        score += Math.min(6, positiveTok * 2);
      }
      const dislikedTok = profile.penalizedTokens.get(tok) || 0;
      if (dislikedTok > 0) {
        score -= Math.min(24, dislikedTok * 12);
      }
    }

    // 3. Real Mood / genre steering (query provenance + literal & mood-lexicon matching)
    if (hasMood) {
      if (candidate.sourceTag === 'mood') {
        score += 44;
      } else if (candidate.sourceTag === 'artist_blend') {
        score += 12;
      } else if (
        candidate.sourceTag === 'familiar_artist' ||
        candidate.sourceTag === 'related_artists'
      ) {
        score -= 12;
      }

      const candidateText = `${candidate.title} ${candidate.artist}`.toLowerCase();
      let literalMatches = 0;
      for (const tok of moodTokens) {
        if (candidateText.includes(tok)) literalMatches += 1;
      }
      score += literalMatches * 12;

      let lexiconMatches = 0;
      for (const rel of moodExpandedTokens) {
        if (candidateText.includes(rel)) lexiconMatches += 1;
      }
      score += Math.min(16, lexiconMatches * 8);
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

    scored.push({ candidate, score, identity: candidateIdentity, artistKey });
  }

  // Collapse duplicate uploads of the same song within the candidate pool,
  // always preferring original uploads over slowed/reverb/nightcore derivatives (unless requested).
  const songClusters: Array<Array<{
    candidate: T;
    score: number;
    identity: SongIdentity;
    artistKey: string;
  }>> = [];
  for (const item of scored) {
    const existingCluster = songClusters.find((cluster) =>
      cluster.some((member) => areSameSong(item.identity, member.identity))
    );
    if (existingCluster) {
      existingCluster.push(item);
    } else {
      songClusters.push([item]);
    }
  }

  const deduped: Array<{ candidate: T; score: number; artistKey: string }> = [];
  for (const cluster of songClusters) {
    cluster.sort((a, b) => {
      if (!moodWantsDerivative && a.identity.isDerivativeUpload !== b.identity.isDerivativeUpload) {
        return a.identity.isDerivativeUpload ? 1 : -1;
      }
      return b.score - a.score;
    });
    const best = cluster[0];
    deduped.push({ candidate: best.candidate, score: best.score, artistKey: best.artistKey });
  }

  deduped.sort((a, b) => b.score - a.score);

  // Hard diversity preference: outside 'familiar' mode, never repeat the exact same artist
  // back-to-back when a viable non-penalized candidate from a different artist is available.
  if (lastArtistKey && config.mode !== 'familiar') {
    const differentArtists = deduped.filter(
      (item) => item.artistKey !== lastArtistKey && item.score >= 10
    );
    if (differentArtists.length > 0) {
      const rest = deduped.filter(
        (item) => !(item.artistKey !== lastArtistKey && item.score >= 10)
      );
      return [...differentArtists, ...rest].map(({ candidate, score }) => ({ candidate, score }));
    }
  }

  return deduped.map(({ candidate, score }) => ({ candidate, score }));
}

export interface LikedAutoplayPick {
  youtubeId: string;
  title: string;
  artist: string;
  durationSec: number;
  likerUsernames: string[];
  reason: string;
}

export function formatLikedAutoplayReason(likerUsernames: string[]): string {
  const unique = Array.from(new Set(likerUsernames.map((u) => u.trim()).filter(Boolean)));
  if (unique.length === 0) return 'Liked songs';
  if (unique.length === 1) return `Liked by ${unique[0]}`;
  if (unique.length === 2) return `Liked by ${unique[0]} & ${unique[1]}`;
  return `Liked by ${unique[0]} +${unique.length - 1} more`;
}

function deterministicHash(input: string, seed: number): number {
  let h = (seed | 0) ^ 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0xffffffff;
}

/**
 * Selects upcoming Autoplay tracks directly from liked songs (room likes + online members' likes).
 * Prioritizes unplayed liked songs first, respects dislikes/blocked artists/currently queued tracks,
 * rewards songs liked by multiple members, keeps artists varied across a batch, and cycles gracefully
 * back to least-recently-played liked songs once every liked song has been heard.
 */
export function selectLikedSongsForAutoplay(
  likes: TrackLikeRecord[],
  options: {
    config: AutoplayConfig;
    currentTrack: Track | null;
    queue: Track[];
    history: HistoryItem[];
    count: number;
    extraExcludedYoutubeIds?: string[];
    extraExcludedTracks?: Array<{ youtubeId?: string; title: string; artist: string }>;
    avoidArtistKeys?: string[];
    jitterSeed?: number;
  }
): LikedAutoplayPick[] {
  const targetCount = Math.max(0, Math.floor(options.count));
  if (targetCount === 0 || likes.length === 0) return [];

  const { config, currentTrack, queue, history } = options;
  const jitterSeed = options.jitterSeed ?? 1;

  // Hard exclusions: currently playing, already queued, disliked, or explicitly excluded
  const hardExcludedIds = new Set<string>();
  const hardExcludedIdentities: SongIdentity[] = [];

  if (currentTrack) {
    hardExcludedIds.add(currentTrack.youtubeId);
    hardExcludedIdentities.push(extractSongIdentity(currentTrack));
  }
  for (const t of queue) {
    hardExcludedIds.add(t.youtubeId);
    hardExcludedIdentities.push(extractSongIdentity(t));
  }
  for (const d of config.dislikedTracks) {
    hardExcludedIds.add(d.youtubeId);
    hardExcludedIdentities.push(extractSongIdentity({ title: d.title, artist: d.artist }));
  }
  for (const id of options.extraExcludedYoutubeIds || []) {
    if (id) hardExcludedIds.add(id);
  }
  for (const t of options.extraExcludedTracks || []) {
    if (t.youtubeId) hardExcludedIds.add(t.youtubeId);
    hardExcludedIdentities.push(extractSongIdentity(t));
  }

  const blockedArtistKeys = new Set(
    config.blockedArtists.map((a) => normalizeArtistKey(a)).filter(Boolean)
  );
  const avoidArtists = new Set(
    (options.avoidArtistKeys || []).map((a) => normalizeArtistKey(a)).filter(Boolean)
  );
  if (currentTrack) {
    const currArtist = normalizeArtistKey(currentTrack.artist);
    if (currArtist) avoidArtists.add(currArtist);
  }

  // Track recency index in history (0 = most recently played, higher = played longer ago)
  const historyIndexById = new Map<string, number>();
  const historyIdentities: Array<{ identity: SongIdentity; recencyIndex: number }> = [];
  for (let i = 0; i < history.length; i++) {
    const ht = history[i].track;
    if (!historyIndexById.has(ht.youtubeId)) {
      historyIndexById.set(ht.youtubeId, i);
    }
    historyIdentities.push({ identity: extractSongIdentity(ht), recencyIndex: i });
  }

  // Aggregate likes per youtubeId so multiple likers combine cleanly
  const grouped = new Map<
    string,
    {
      youtubeId: string;
      title: string;
      artist: string;
      durationSec: number;
      likerUsernames: string[];
      likerIds: Set<number>;
      latestLikedMs: number;
      identity: SongIdentity;
      artistKey: string;
    }
  >();

  for (const like of likes) {
    const ytId = (like.youtubeId || '').trim();
    if (!ytId || hardExcludedIds.has(ytId)) continue;

    const artistKey = normalizeArtistKey(like.artist);
    if (artistKey && blockedArtistKeys.has(artistKey)) continue;

    const identity = extractSongIdentity({ title: like.title, artist: like.artist });
    if (hardExcludedIdentities.some((ex) => areSameSong(identity, ex))) continue;

    const existing = grouped.get(ytId);
    const likedMs = Date.parse(like.createdAt) || 0;
    const dur =
      typeof like.durationSec === 'number' && Number.isFinite(like.durationSec) && like.durationSec > 0
        ? Math.round(like.durationSec)
        : 0;

    if (existing) {
      if (!existing.likerIds.has(like.userId)) {
        existing.likerIds.add(like.userId);
        if (like.username) existing.likerUsernames.push(like.username);
      }
      if (dur > 0 && existing.durationSec === 0) {
        existing.durationSec = dur;
      }
      if (likedMs > existing.latestLikedMs) {
        existing.latestLikedMs = likedMs;
      }
    } else {
      grouped.set(ytId, {
        youtubeId: ytId,
        title: like.title,
        artist: like.artist,
        durationSec: dur,
        likerUsernames: like.username ? [like.username] : [],
        likerIds: new Set([like.userId]),
        latestLikedMs: likedMs,
        identity,
        artistKey,
      });
    }
  }

  if (grouped.size === 0) return [];

  const moodKeywords = expandMoodKeywords(config.moodHint);

  interface ScoredLike {
    entry: NonNullable<ReturnType<typeof grouped.get>>;
    inHistory: boolean;
    historyRecencyIndex: number; // -1 if never played in history; 0 = most recent
    withinDurationBounds: boolean;
    score: number;
  }

  const scored: ScoredLike[] = [];
  for (const entry of grouped.values()) {
    let historyRecencyIndex = historyIndexById.get(entry.youtubeId) ?? -1;
    if (historyRecencyIndex === -1) {
      const matchedHist = historyIdentities.find((h) => areSameSong(entry.identity, h.identity));
      if (matchedHist) historyRecencyIndex = matchedHist.recencyIndex;
    }
    const inHistory = historyRecencyIndex !== -1;

    const withinDurationBounds =
      entry.durationSec === 0 ||
      (entry.durationSec >= config.minDurationSec && entry.durationSec <= config.maxDurationSec);

    let score = 20;
    // Consensus boost: songs liked by multiple room members rise naturally
    score += Math.min(entry.likerIds.size - 1, 4) * 14;

    // Gentle mood boost when moodHint is set
    if (moodKeywords.length > 0) {
      const haystack = foldSongText(`${entry.title} ${entry.artist}`);
      let moodHits = 0;
      for (const kw of moodKeywords) {
        if (kw.length >= 3 && haystack.includes(kw)) {
          moodHits += 1;
        }
      }
      score += Math.min(moodHits, 3) * 10;
    }

    // Prefer artists not currently playing or queued
    if (entry.artistKey && avoidArtists.has(entry.artistKey)) {
      score -= 12;
    }

    // For songs already in history, strongly prefer least-recently-played ones
    if (inHistory) {
      score += Math.min(historyRecencyIndex, 50) * 1.5;
    }

    // Deterministic shuffle jitter so liked playback feels varied across sessions
    score += deterministicHash(entry.youtubeId, jitterSeed) * 18;

    scored.push({
      entry,
      inHistory,
      historyRecencyIndex,
      withinDurationBounds,
      score,
    });
  }

  const chosen: LikedAutoplayPick[] = [];
  const usedIds = new Set<string>();
  const usedIdentities: SongIdentity[] = [];
  const usedArtistKeys = new Set<string>();

  const pickFromPool = (pool: ScoredLike[], enforceDistinctArtist: boolean) => {
    const sorted = [...pool].sort((a, b) => b.score - a.score);
    for (const item of sorted) {
      if (chosen.length >= targetCount) break;
      const { entry } = item;
      if (usedIds.has(entry.youtubeId)) continue;
      if (usedIdentities.some((id) => areSameSong(entry.identity, id))) continue;
      if (enforceDistinctArtist && entry.artistKey && usedArtistKeys.has(entry.artistKey)) {
        continue;
      }
      usedIds.add(entry.youtubeId);
      usedIdentities.push(entry.identity);
      if (entry.artistKey) usedArtistKeys.add(entry.artistKey);
      chosen.push({
        youtubeId: entry.youtubeId,
        title: entry.title,
        artist: entry.artist,
        durationSec: entry.durationSec,
        likerUsernames: [...entry.likerUsernames],
        reason: formatLikedAutoplayReason(entry.likerUsernames),
      });
    }
  };

  // Tier 1: Unplayed liked songs within duration bounds (distinct artists first, then any)
  const freshInBounds = scored.filter((s) => !s.inHistory && s.withinDurationBounds);
  pickFromPool(freshInBounds, true);
  if (chosen.length < targetCount) pickFromPool(freshInBounds, false);

  // Tier 2: Unplayed liked songs ignoring duration bounds if still needed
  if (chosen.length < targetCount) {
    const freshAnyDuration = scored.filter((s) => !s.inHistory);
    pickFromPool(freshAnyDuration, true);
    if (chosen.length < targetCount) pickFromPool(freshAnyDuration, false);
  }

  // Tier 3: Cycle back to least-recently-played liked songs so the liked mix never stalls
  if (chosen.length < targetCount) {
    const replayInBounds = scored
      .filter((s) => s.inHistory && s.withinDurationBounds)
      .sort((a, b) => b.historyRecencyIndex - a.historyRecencyIndex || b.score - a.score);
    pickFromPool(replayInBounds, true);
    if (chosen.length < targetCount) pickFromPool(replayInBounds, false);
  }

  if (chosen.length < targetCount) {
    const replayAny = scored
      .filter((s) => s.inHistory)
      .sort((a, b) => b.historyRecencyIndex - a.historyRecencyIndex || b.score - a.score);
    pickFromPool(replayAny, false);
  }

  return chosen.slice(0, targetCount);
}

