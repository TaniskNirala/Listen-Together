import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLyricsSearchCandidates,
  findActiveLyricLineIndex,
  groupLinesIntoVerses,
  parsePlainLyrics,
  parseSyncedLrc,
  sanitizeChatLyricTag,
} from './lyrics';

test('buildLyricsSearchCandidates cleans YouTube clutter and extracts Artist - Title pairs', () => {
  const fromOfficial = buildLyricsSearchCandidates(
    'The Weeknd - Blinding Lights (Official Video)',
    'The Weeknd'
  );
  assert.equal(fromOfficial[0].trackName, 'Blinding Lights');
  assert.equal(fromOfficial[0].artistName, 'The Weeknd');

  const fromLyricsChannel = buildLyricsSearchCandidates(
    'Daft Punk - Instant Crush (Lyrics) ft. Julian Casablancas',
    '7clouds'
  );
  assert.equal(fromLyricsChannel[0].trackName, 'Instant Crush');
  assert.equal(fromLyricsChannel[0].artistName, 'Daft Punk');

  const fromTopic = buildLyricsSearchCandidates('Starboy', 'The Weeknd - Topic');
  assert.equal(fromTopic[0].trackName, 'Starboy');
  assert.equal(fromTopic[0].artistName, 'The Weeknd');
});

test('parseSyncedLrc parses timestamps, handles multi-timestamp lines, and ignores metadata tags', () => {
  const lrc = [
    '[ti:Blinding Lights]',
    '[ar:The Weeknd]',
    '[00:13.50] Yeah',
    '[00:27.20][01:15.00] I said, ooh, I am blinded by the lights',
    '[00:31.00] No, I cannot sleep until I feel your touch',
  ].join('\n');

  const lines = parseSyncedLrc(lrc);
  assert.equal(lines.length, 4);
  assert.equal(lines[0].timeSec, 13.5);
  assert.equal(lines[0].text, 'Yeah');
  assert.equal(lines[1].timeSec, 27.2);
  assert.equal(lines[2].timeSec, 31);
  assert.equal(lines[3].timeSec, 75);
  assert.equal(lines[3].text, 'I said, ooh, I am blinded by the lights');
});

test('groupLinesIntoVerses groups plain stanzas and synced pauses cleanly', () => {
  const plain = parsePlainLyrics(
    ['Line one', 'Line two', '', 'Chorus A', 'Chorus B', 'Chorus C'].join('\n')
  );
  const plainVerses = groupLinesIntoVerses(plain, false);
  assert.equal(plainVerses.length, 2);
  assert.equal(plainVerses[0].label, 'Verse 1');
  assert.equal(plainVerses[0].text, 'Line one\nLine two');
  assert.equal(plainVerses[1].label, 'Verse 2');
  assert.equal(plainVerses[1].lines.length, 3);

  const synced = parseSyncedLrc(
    [
      '[00:10.00] First line',
      '[00:13.00] Second line',
      '[00:22.00] Third line after pause',
      '[00:25.00] Fourth line',
    ].join('\n')
  );
  const syncedVerses = groupLinesIntoVerses(synced, true);
  assert.equal(syncedVerses.length, 2);
  assert.equal(syncedVerses[0].startSec, 10);
  assert.equal(syncedVerses[1].startSec, 22);
});

test('findActiveLyricLineIndex tracks live playback position accurately', () => {
  const lines = parseSyncedLrc(
    ['[00:10.00] A', '[00:20.00] B', '[00:30.00] C'].join('\n')
  );
  assert.equal(findActiveLyricLineIndex(lines, 5), -1);
  assert.equal(findActiveLyricLineIndex(lines, 10), 0);
  assert.equal(findActiveLyricLineIndex(lines, 24.5), 1);
  assert.equal(findActiveLyricLineIndex(lines, 40), 2);
});

test('sanitizeChatLyricTag bounds lines, strips control chars, and rejects invalid inputs', () => {
  assert.equal(sanitizeChatLyricTag(null), null);
  assert.equal(sanitizeChatLyricTag({ verseText: '   ', trackTitle: 'Song' }), null);

  const valid = sanitizeChatLyricTag({
    verseText: 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5 ignored',
    trackTitle: '  Blinding Lights  ',
    trackArtist: 'The Weeknd',
    youtubeId: '4NRXx6U8ABQ',
    timestampSec: 74.8,
    verseLabel: 'Verse 2',
  });
  assert.ok(valid);
  assert.equal(valid.verseText, 'Line 1\nLine 2\nLine 3\nLine 4');
  assert.equal(valid.trackTitle, 'Blinding Lights');
  assert.equal(valid.timestampSec, 74);
  assert.equal(valid.youtubeId, '4NRXx6U8ABQ');
  assert.equal(valid.verseLabel, 'Verse 2');
});
