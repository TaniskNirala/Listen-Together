import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDislikeToAutoplayConfig,
  areSameSong,
  buildAutoplaySearchQueries,
  buildAutoplayTasteProfile,
  cloneDefaultAutoplayConfig,
  extractSongIdentity,
  normalizeArtistKey,
  rankAutoplayCandidates,
  sanitizeAutoplayConfig,
} from './autoplay';
import type { HistoryItem, Track } from './types';

function makeTrack(overrides: Partial<Track> & { youtubeId: string; title: string; artist: string }): Track {
  return {
    id: `id-${overrides.youtubeId}`,
    durationSec: 210,
    thumbnailUrl: 'https://i.ytimg.com/vi/test/hqdefault.jpg',
    source: 'youtube',
    sourceUrl: `https://www.youtube.com/watch?v=${overrides.youtubeId}`,
    addedByUserId: 1,
    addedByUsername: 'alex',
    addedAt: '2026-11-26T10:00:00.000Z',
    ...overrides,
  };
}

function makeHistory(tracks: Track[]): HistoryItem[] {
  return tracks.map((track, idx) => ({
    id: idx + 1,
    track,
    addedByUsername: track.addedByUsername,
    playedAt: '2026-11-26T10:00:00.000Z',
  }));
}

test('normalizeArtistKey unifies Topic/VEVO/Official suffixes', () => {
  assert.equal(normalizeArtistKey('Daft Punk - Topic'), 'daft punk');
  assert.equal(normalizeArtistKey('DaftPunkVEVO'), 'daftpunkvevo');
  assert.equal(normalizeArtistKey('Tame Impala Official'), 'tame impala');
});

test('applyDislikeToAutoplayConfig records dislike and auto-blocks artist after 2nd dislike', () => {
  const base = cloneDefaultAutoplayConfig();

  // First dislike -> records track, does NOT auto-block artist yet
  const first = applyDislikeToAutoplayConfig(base, {
    youtubeId: 'bad1',
    title: 'Loud Dubstep Remix',
    artist: 'Noisy DJ - Topic',
  });
  assert.equal(first.nextConfig.dislikedTracks.length, 1);
  assert.equal(first.autoBlockedArtist, false);
  assert.equal(first.nextConfig.blockedArtists.length, 0);

  // Second dislike of same artist -> automatically blocks artist
  const second = applyDislikeToAutoplayConfig(first.nextConfig, {
    youtubeId: 'bad2',
    title: 'Another Dubstep Track',
    artist: 'Noisy DJ',
  });
  assert.equal(second.nextConfig.dislikedTracks.length, 2);
  assert.equal(second.autoBlockedArtist, true);
  assert.deepEqual(second.nextConfig.blockedArtists, ['Noisy DJ']);
});

test('rankAutoplayCandidates excludes disliked songs, blocked artists, queued tracks, and adapts away from disliked vibes', () => {
  let config = sanitizeAutoplayConfig({
    enabled: true,
    mode: 'similar',
    moodHint: 'synthwave',
    allowRepeats: false,
  });

  // Dislike one track from "Heavy Metal Band" (not yet hard-blocked, but strongly downranked)
  config = applyDislikeToAutoplayConfig(config, {
    youtubeId: 'disliked-1',
    title: 'Screaming Metal Anthem',
    artist: 'Heavy Metal Band',
  }).nextConfig;

  // Explicitly block "Blocked Artist"
  config = sanitizeAutoplayConfig({
    ...config,
    blockedArtists: ['Blocked Artist'],
  });

  const history = makeHistory([
    makeTrack({ youtubeId: 'hist-1', title: 'Instant Crush', artist: 'Daft Punk' }),
    makeTrack({ youtubeId: 'hist-2', title: 'Nightcall', artist: 'Kavinsky' }),
  ]);

  const currentTrack = makeTrack({ youtubeId: 'curr-1', title: 'Sunset', artist: 'The Midnight' });
  const queue = [makeTrack({ youtubeId: 'queued-1', title: 'Already Queued', artist: 'FM-84' })];

  const profile = buildAutoplayTasteProfile(history, currentTrack, config);

  const candidates = [
    { youtubeId: 'disliked-1', title: 'Screaming Metal Anthem', artist: 'Heavy Metal Band', durationSec: 200 },
    { youtubeId: 'hist-1', title: 'Instant Crush', artist: 'Daft Punk', durationSec: 240 },
    { youtubeId: 'queued-1', title: 'Already Queued', artist: 'FM-84', durationSec: 210 },
    { youtubeId: 'blocked-vid', title: 'Synthwave Dream', artist: 'Blocked Artist - Topic', durationSec: 220 },
    { youtubeId: 'too-short', title: 'Short Clip', artist: 'Daft Punk', durationSec: 25 },
    { youtubeId: 'too-long', title: '2 Hours Synthwave Mix', artist: 'Chill Channel', durationSec: 3600 },
    { youtubeId: 'metal-2', title: 'Another Screaming Track', artist: 'Heavy Metal Band', durationSec: 220 },
    { youtubeId: 'winner-1', title: 'Midnight Synthwave Drive', artist: 'Kavinsky', durationSec: 230 },
  ];

  const ranked = rankAutoplayCandidates(candidates, {
    profile,
    config,
    currentTrack,
    queue,
    history,
    jitterSeed: 7,
  });

  // Disliked, history (allowRepeats=false), queued, blocked, too-short, and too-long are all filtered out
  assert.deepEqual(
    ranked.map((r) => r.candidate.youtubeId),
    ['winner-1', 'metal-2']
  );
  // Synthwave + Kavinsky cleanly outranks the downranked disliked-artist track
  assert.ok(ranked[0].score > ranked[1].score + 40);
});

test('buildAutoplaySearchQueries reads history and adapts queries to mode and moodHint', () => {
  const history = makeHistory([
    makeTrack({ youtubeId: 'h1', title: 'Less I Know The Better (Official Video)', artist: 'Tame Impala - Topic' }),
  ]);

  const discoveryConfig = sanitizeAutoplayConfig({
    enabled: true,
    mode: 'discovery',
    moodHint: 'dreamy',
  });
  const profile = buildAutoplayTasteProfile(history, null, discoveryConfig);
  const queries = buildAutoplaySearchQueries(profile, discoveryConfig, 0);

  assert.ok(queries.length >= 2);
  // Mood-first query leads so moodHint decisively steers picks across different artists
  assert.equal(queries[0].sourceTag, 'mood');
  assert.match(queries[0].query.toLowerCase(), /dreamy/);
  assert.match(queries[0].reason.toLowerCase(), /dreamy/);
  // Blended artist+mood query still connects to room history
  assert.equal(queries[1].sourceTag, 'artist_blend');
  assert.match(queries[1].query.toLowerCase(), /tame impala/);
  assert.match(queries[1].query.toLowerCase(), /dreamy/);

  // Empty history with moodHint uses moodHint directly
  const emptyProfile = buildAutoplayTasteProfile([], null, discoveryConfig);
  const emptyQueries = buildAutoplaySearchQueries(emptyProfile, discoveryConfig, 0);
  assert.equal(emptyQueries[0].sourceTag, 'mood');
  assert.match(emptyQueries[0].query.toLowerCase(), /dreamy/);
});

test('rankAutoplayCandidates skips 24/7 radio livestreams and respects avoidArtistKeys after Not interested', () => {
  const config = sanitizeAutoplayConfig({ enabled: true, mode: 'discovery', moodHint: 'lofi chill' });
  const profile = buildAutoplayTasteProfile([], null, config);

  const ranked = rankAutoplayCandidates(
    [
      { youtubeId: 'live-1', title: 'lofi hip hop radio beats to relax/study to', artist: 'Lofi Girl', durationSec: 0 },
      { youtubeId: 'same-artist', title: 'Lofi Girl Track', artist: 'Lofi Girl', durationSec: 185 },
      { youtubeId: 'fresh-song', title: 'Rainy Night Lofi Chill', artist: 'Jinsang', durationSec: 162 },
    ],
    {
      profile,
      config,
      currentTrack: null,
      queue: [],
      history: [],
      avoidArtistKeys: ['Lofi Girl'],
    }
  );

  assert.deepEqual(
    ranked.map((r) => r.candidate.youtubeId),
    ['fresh-song']
  );
});

test('buildAutoplayTasteProfile learns from individual member likes and prioritizes multi-member consensus', () => {
  const config = sanitizeAutoplayConfig({ enabled: true, mode: 'similar', moodHint: '' });

  // Brand-new room with empty history, but alice and bob both liked Daft Punk while only alice liked Coldplay
  const memberLikes = [
    {
      youtubeId: 'dp-1',
      title: 'Instant Crush',
      artist: 'Daft Punk',
      userId: 1,
      username: 'alice',
      createdAt: '2026-11-29T10:00:00.000Z',
    },
    {
      youtubeId: 'dp-1',
      title: 'Instant Crush',
      artist: 'Daft Punk',
      userId: 2,
      username: 'bob',
      createdAt: '2026-11-29T10:01:00.000Z',
    },
    {
      youtubeId: 'cp-1',
      title: 'Clocks',
      artist: 'Coldplay',
      userId: 1,
      username: 'alice',
      createdAt: '2026-11-29T10:02:00.000Z',
    },
  ];

  const profile = buildAutoplayTasteProfile([], null, config, memberLikes);
  assert.deepEqual(profile.contributingMembers.sort(), ['alice', 'bob']);
  assert.equal(profile.seedTracks[0].artist, 'Daft Punk');
  assert.deepEqual(profile.seedTracks[0].likedBy, ['alice', 'bob']);

  const queries = buildAutoplaySearchQueries(profile, config, 0);
  assert.match(queries[0].query.toLowerCase(), /daft punk/);
  assert.match(queries[0].reason, /Loved by alice & bob/i);

  const ranked = rankAutoplayCandidates(
    [
      { youtubeId: 'cand-cp', title: 'Viva La Vida', artist: 'Coldplay', durationSec: 242 },
      { youtubeId: 'cand-dp', title: 'Digital Love', artist: 'Daft Punk', durationSec: 298 },
    ],
    {
      profile,
      config,
      currentTrack: null,
      queue: [],
      history: [],
      jitterSeed: 3,
    }
  );
  assert.equal(ranked[0].candidate.youtubeId, 'cand-dp');
  assert.ok(ranked[0].score > ranked[1].score);
});

test('areSameSong matches different YouTube uploads of the same song without false positives on same artist', () => {
  const officialVideo = extractSongIdentity({
    title: 'The Weeknd - Blinding Lights (Official Video)',
    artist: 'The Weeknd',
  });
  const topicUpload = extractSongIdentity({
    title: 'Blinding Lights',
    artist: 'The Weeknd - Topic',
  });
  const lyricsChannel = extractSongIdentity({
    title: 'The Weeknd - Blinding Lights (Lyrics)',
    artist: '7clouds',
  });
  const reversedLyrics = extractSongIdentity({
    title: 'Blinding Lights - The Weeknd (Lyric Video)',
    artist: 'Taj Tracks',
  });
  const slowedReverb = extractSongIdentity({
    title: 'Blinding Lights (Slowed + Reverb)',
    artist: 'Chill Vibes',
  });
  const differentSongOfficial = extractSongIdentity({
    title: 'The Weeknd - Save Your Tears (Official Music Video)',
    artist: 'The Weeknd',
  });
  const differentSongLyrics = extractSongIdentity({
    title: 'The Weeknd - Save Your Tears (Lyrics)',
    artist: '7clouds',
  });

  assert.equal(areSameSong(officialVideo, topicUpload), true);
  assert.equal(areSameSong(officialVideo, lyricsChannel), true);
  assert.equal(areSameSong(officialVideo, reversedLyrics), true);
  assert.equal(areSameSong(officialVideo, slowedReverb), true);
  assert.equal(areSameSong(topicUpload, lyricsChannel), true);
  assert.equal(areSameSong(lyricsChannel, reversedLyrics), true);

  // Different songs by the same artist MUST NOT collide (even on 3rd-party lyrics channels)
  assert.equal(areSameSong(officialVideo, differentSongOfficial), false);
  assert.equal(areSameSong(lyricsChannel, differentSongLyrics), false);
  assert.equal(areSameSong(topicUpload, differentSongOfficial), false);

  // Featuring variations & pipe-separated OST/Bollywood uploads with diacritics
  const featOfficial = extractSongIdentity({
    title: 'Daft Punk - Instant Crush (Official Video) ft. Julian Casablancas',
    artist: 'Daft Punk',
  });
  const featTopic = extractSongIdentity({
    title: 'Instant Crush (feat. Julian Casablancas)',
    artist: 'Daft Punk - Topic',
  });
  assert.equal(areSameSong(featOfficial, featTopic), true);

  const ostVideo = extractSongIdentity({
    title: 'Kesariya - Brahmāstra | Ranbir Kapoor | Alia Bhatt | Pritam | Arijit Singh',
    artist: 'Sony Music India',
  });
  const ostAudio = extractSongIdentity({
    title: 'Kesariya (Full Audio) | Arijit Singh | Lyrics',
    artist: 'T-Series',
  });
  assert.equal(areSameSong(ostVideo, ostAudio), true);

  // Very short generic titles require artist alignment
  const runA = extractSongIdentity({ title: 'Run', artist: 'Joji' });
  const runB = extractSongIdentity({ title: 'Run', artist: 'OneRepublic' });
  const runALyrics = extractSongIdentity({ title: 'Joji - Run (Lyrics)', artist: '7clouds' });
  assert.equal(areSameSong(runA, runB), false);
  assert.equal(areSameSong(runA, runALyrics), true);
});

test('rankAutoplayCandidates blocks alternate YouTube videos of played, queued, and disliked songs and collapses duplicate candidates', () => {
  let config = sanitizeAutoplayConfig({
    enabled: true,
    mode: 'similar',
    allowRepeats: false,
  });
  config = applyDislikeToAutoplayConfig(config, {
    youtubeId: 'disliked-orig',
    title: 'Daft Punk - Get Lucky (Official Audio) ft. Pharrell Williams',
    artist: 'Daft Punk',
  }).nextConfig;

  const history = makeHistory([
    makeTrack({
      youtubeId: 'blinding-official',
      title: 'The Weeknd - Blinding Lights (Official Video)',
      artist: 'The Weeknd',
    }),
  ]);
  const queue = [
    makeTrack({
      youtubeId: 'starboy-topic',
      title: 'Starboy',
      artist: 'The Weeknd - Topic',
    }),
  ];
  const profile = buildAutoplayTasteProfile(history, null, config);

  const ranked = rankAutoplayCandidates(
    [
      // Same song as history under 4 completely different YouTube video IDs & channels
      { youtubeId: 'blinding-topic', title: 'Blinding Lights', artist: 'The Weeknd - Topic', durationSec: 200 },
      { youtubeId: 'blinding-7clouds', title: 'The Weeknd - Blinding Lights (Lyrics)', artist: '7clouds', durationSec: 202 },
      { youtubeId: 'blinding-slowed', title: 'Blinding Lights (Slowed + Reverb)', artist: 'Night Vibes', durationSec: 230 },
      { youtubeId: 'blinding-live', title: 'The Weeknd - Blinding Lights (Live)', artist: 'The WeekndVEVO', durationSec: 215 },
      // Same song as queued track under a different video ID
      { youtubeId: 'starboy-lyrics', title: 'The Weeknd - Starboy (Lyrics)', artist: '7clouds', durationSec: 230 },
      // Same song as disliked track under a different video ID
      { youtubeId: 'get-lucky-lyrics', title: 'Get Lucky (Lyrics) - Daft Punk', artist: 'Lyrics Hub', durationSec: 248 },
      // Genuine fresh song uploaded twice (official audio vs slowed+reverb) -> should collapse to official audio
      { youtubeId: 'save-tears-slowed', title: 'Save Your Tears (Slowed + Reverb)', artist: 'Slowed Tunes', durationSec: 240 },
      { youtubeId: 'save-tears-official', title: 'The Weeknd - Save Your Tears (Official Audio)', artist: 'The Weeknd', durationSec: 216 },
      // Another genuine fresh song
      { youtubeId: 'after-hours-topic', title: 'After Hours', artist: 'The Weeknd - Topic', durationSec: 361 },
    ],
    {
      profile,
      config,
      currentTrack: null,
      queue,
      history,
      jitterSeed: 11,
    }
  );

  const pickedIds = ranked.map((r) => r.candidate.youtubeId);
  assert.deepEqual(pickedIds.sort(), ['after-hours-topic', 'save-tears-official']);
  // Official upload must beat slowed+reverb duplicate
  assert.ok(!pickedIds.includes('save-tears-slowed'));
});

test('rankAutoplayCandidates prevents single-artist loops even when room history and likes only contain one artist', () => {
  const config = sanitizeAutoplayConfig({
    enabled: true,
    mode: 'similar',
    moodHint: '',
    allowRepeats: false,
  });

  const currentTrack = makeTrack({
    youtubeId: 'wk-now',
    title: 'The Weeknd - Blinding Lights',
    artist: 'The Weeknd',
  });
  const history = makeHistory([
    makeTrack({ youtubeId: 'wk-1', title: 'Starboy', artist: 'The Weeknd - Topic', autoplay: true }),
    makeTrack({ youtubeId: 'wk-2', title: 'Save Your Tears', artist: 'The Weeknd' }),
  ]);
  const memberLikes = [
    {
      youtubeId: 'wk-now',
      title: 'Blinding Lights',
      artist: 'The Weeknd',
      userId: 1,
      username: 'alice',
      createdAt: '2026-12-01T10:00:00.000Z',
    },
    {
      youtubeId: 'wk-2',
      title: 'Save Your Tears',
      artist: 'The Weeknd',
      userId: 2,
      username: 'bob',
      createdAt: '2026-12-01T10:05:00.000Z',
    },
  ];

  const profile = buildAutoplayTasteProfile(history, currentTrack, config, memberLikes);
  const queries = buildAutoplaySearchQueries(profile, config, 0);
  // Every query in similar mode seeks related/other artists instead of just `${artist} songs`
  assert.ok(queries.every((q) => q.sourceTag !== 'familiar_artist'));

  const ranked = rankAutoplayCandidates(
    [
      {
        youtubeId: 'wk-cand-1',
        title: 'The Weeknd - After Hours (Official Audio)',
        artist: 'The Weeknd',
        durationSec: 260,
        sourceTag: 'related_artists',
      },
      {
        youtubeId: 'other-1',
        title: 'Kavinsky - Nightcall (Official Audio)',
        artist: 'Kavinsky',
        durationSec: 258,
        sourceTag: 'related_artists',
      },
      {
        youtubeId: 'other-2',
        title: 'Bruno Mars - Locked Out of Heaven',
        artist: 'Bruno Mars',
        durationSec: 233,
        sourceTag: 'related_artists',
      },
    ],
    {
      profile,
      config,
      currentTrack,
      queue: [],
      history,
      jitterSeed: 5,
    }
  );

  // Different artists MUST beat a 4th consecutive track by The Weeknd
  assert.notEqual(ranked[0].candidate.artist, 'The Weeknd');
  assert.notEqual(ranked[1].candidate.artist, 'The Weeknd');
  assert.equal(ranked[2].candidate.youtubeId, 'wk-cand-1');
});

test('rankAutoplayCandidates lets moodHint decisively steer recommendations over unrelated history artists', () => {
  const config = sanitizeAutoplayConfig({
    enabled: true,
    mode: 'similar',
    moodHint: 'workout',
    allowRepeats: false,
  });

  const currentTrack = makeTrack({
    youtubeId: 'sad-now',
    title: 'Someone Like You',
    artist: 'Adele',
  });
  const history = makeHistory([
    makeTrack({ youtubeId: 'sad-1', title: 'Fix You', artist: 'Coldplay' }),
  ]);

  const profile = buildAutoplayTasteProfile(history, currentTrack, config);
  const queries = buildAutoplaySearchQueries(profile, config, 0);
  assert.equal(queries[0].sourceTag, 'mood');
  assert.match(queries[0].query.toLowerCase(), /workout/);

  const ranked = rankAutoplayCandidates(
    [
      {
        youtubeId: 'coldplay-ballad',
        title: 'Yellow',
        artist: 'Coldplay',
        durationSec: 268,
        sourceTag: 'related_artists',
      },
      {
        youtubeId: 'workout-pick',
        title: 'Till I Collapse',
        artist: 'Eminem',
        durationSec: 297,
        sourceTag: 'mood',
      },
    ],
    {
      profile,
      config,
      currentTrack,
      queue: [],
      history,
      jitterSeed: 9,
    }
  );

  assert.equal(ranked[0].candidate.youtubeId, 'workout-pick');
  assert.ok(ranked[0].score > ranked[1].score + 30);
});

test('rankAutoplayCandidates rotates away from artists played within the last few tracks', () => {
  const config = sanitizeAutoplayConfig({
    enabled: true,
    mode: 'similar',
    moodHint: '',
    allowRepeats: false,
  });

  const currentTrack = makeTrack({ youtubeId: 'now-a', title: 'Track A', artist: 'Artist A' });
  const history = makeHistory([
    makeTrack({ youtubeId: 'h-b', title: 'Track B', artist: 'Artist B' }),
    makeTrack({ youtubeId: 'h-c', title: 'Track C', artist: 'Artist C' }),
  ]);
  const profile = buildAutoplayTasteProfile(history, currentTrack, config);

  const ranked = rankAutoplayCandidates(
    [
      { youtubeId: 'cand-a', title: 'Another A', artist: 'Artist A', durationSec: 210, sourceTag: 'related_artists' },
      { youtubeId: 'cand-b', title: 'Another B', artist: 'Artist B', durationSec: 210, sourceTag: 'related_artists' },
      { youtubeId: 'cand-fresh', title: 'Fresh Song', artist: 'Artist D', durationSec: 210, sourceTag: 'related_artists' },
    ],
    {
      profile,
      config,
      currentTrack,
      queue: [],
      history,
      jitterSeed: 2,
    }
  );

  assert.equal(ranked[0].candidate.youtubeId, 'cand-fresh');
  assert.equal(ranked[2].candidate.youtubeId, 'cand-a');
});

test('rankAutoplayCandidates catches 3rd-party mashups mentioning recent artist in brackets', () => {
  const current = makeTrack({
    youtubeId: 'dQw4w9WgXcQ',
    title: 'Rick Astley - Never Gonna Give You Up (Official Video)',
    artist: 'Rick Astley',
  });
  const config = {
    ...cloneDefaultAutoplayConfig(),
    enabled: true,
    mode: 'similar' as const,
    moodHint: 'workout',
  };
  const profile = buildAutoplayTasteProfile([], current, config, []);

  const ranked = rankAutoplayCandidates(
    [
      {
        youtubeId: 'mashup1',
        title: 'Never Gonna Give Together Forever Up [Rick Astley mash-up]',
        artist: 'Modophone',
        durationSec: 220,
        sourceTag: 'artist_blend',
      },
      {
        youtubeId: 'workout1',
        title: 'Eye of the Tiger (Official Audio)',
        artist: 'Survivor',
        durationSec: 245,
        sourceTag: 'mood',
      },
    ],
    {
      profile,
      config,
      currentTrack: current,
      queue: [],
      history: [],
      jitterSeed: 3,
    }
  );

  assert.equal(ranked[0].candidate.youtubeId, 'workout1');
});



