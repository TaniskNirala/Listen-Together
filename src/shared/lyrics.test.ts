import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyTranslatedLinesToPayload,
  buildLyricsSearchCandidates,
  buildTranslationBatches,
  detectLyricsLanguageHint,
  detectLyricsScriptLanguage,
  findActiveLyricLineIndex,
  getLyricsLanguageLabel,
  groupLinesIntoVerses,
  parseLyricsLanguage,
  parsePlainLyrics,
  parseSyncedLrc,
  sanitizeChatLyricTag,
  transliterateDevanagariToHinglish,
} from './lyrics';
import type { LyricsPayload } from './types';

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

test('parseLyricsLanguage and detectLyricsScriptLanguage validate codes and identify non-Latin scripts', () => {
  assert.equal(parseLyricsLanguage('hi'), 'hi');
  assert.equal(parseLyricsLanguage('hinglish'), 'hinglish');
  assert.equal(parseLyricsLanguage('ES'), 'es');
  assert.equal(parseLyricsLanguage('invalid-lang'), 'auto');
  assert.equal(parseLyricsLanguage(null), 'auto');
  assert.equal(getLyricsLanguageLabel('hi'), 'Hindi');
  assert.equal(getLyricsLanguageLabel('hinglish'), 'Hinglish');

  assert.equal(
    detectLyricsScriptLanguage([{ timeSec: 1, text: 'मैं रोशनी से अंधा हो गया हूँ' }]),
    'hi'
  );
  assert.equal(
    detectLyricsScriptLanguage([{ timeSec: 1, text: '밤하늘의 별처럼 빛나고 있어' }]),
    'ko'
  );
  assert.equal(
    detectLyricsScriptLanguage([{ timeSec: 1, text: '君の声が聞こえる夜に' }]),
    'ja'
  );
  assert.equal(
    detectLyricsScriptLanguage([{ timeSec: 1, text: 'I said ooh I am blinded by the lights' }]),
    null
  );
});

test('buildTranslationBatches deduplicates repeated choruses and enforces batch character limits', () => {
  const lines = [
    { timeSec: 10, text: 'I said ooh I am blinded by the lights' },
    { timeSec: 15, text: 'No I cannot sleep until I feel your touch' },
    { timeSec: 45, text: 'I said ooh I am blinded by the lights' }, // duplicate chorus line
    { timeSec: 50, text: 'I said ooh I am drowning in the night' },
  ];

  const batches = buildTranslationBatches(lines, 85);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches[0], [
    'I said ooh I am blinded by the lights',
    'No I cannot sleep until I feel your touch',
  ]);
  assert.deepEqual(batches[1], ['I said ooh I am drowning in the night']);
});

test('applyTranslatedLinesToPayload preserves synced timestamps, verse grouping, and originalText', () => {
  const syncedLines = parseSyncedLrc(
    [
      '[00:10.00] I am blinded by the lights',
      '[00:14.50] Cannot sleep until I feel your touch',
    ].join('\n')
  );
  const base: LyricsPayload = {
    found: true,
    synced: true,
    instrumental: false,
    trackName: 'Blinding Lights',
    artistName: 'The Weeknd',
    source: 'lrclib',
    lines: syncedLines,
    verses: groupLinesIntoVerses(syncedLines, true),
  };

  const translated = applyTranslatedLinesToPayload(
    base,
    new Map([
      ['I am blinded by the lights', 'मैं रोशनी से अंधा हो गया हूँ'],
      ['Cannot sleep until I feel your touch', 'जब तक तुम्हारा स्पर्श न महसूस करूँ सो नहीं सकता'],
    ]),
    'hi',
    'en'
  );

  assert.equal(translated.translated, true);
  assert.equal(translated.language, 'hi');
  assert.equal(translated.detectedLanguage, 'en');
  assert.equal(translated.verses[0].startSec, 10);
  assert.equal(translated.verses[0].lines[0].timeSec, 10);
  assert.equal(translated.verses[0].lines[0].text, 'मैं रोशनी से अंधा हो गया हूँ');
  assert.equal(translated.verses[0].lines[0].originalText, 'I am blinded by the lights');
  assert.equal(translated.verses[0].lines[1].timeSec, 14.5);
  assert.equal(
    translated.verses[0].text,
    'मैं रोशनी से अंधा हो गया हूँ\nजब तक तुम्हारा स्पर्श न महसूस करूँ सो नहीं सकता'
  );
});

test('transliterateDevanagariToHinglish converts Hindi lyrics to natural Hinglish preserving English words', () => {
  assert.equal(transliterateDevanagariToHinglish('इश्क़ वाला love'), 'Ishq wala love');
  const line = transliterateDevanagariToHinglish(
    'हुआ जो दर्द भी तो हमको आज कुछ ज़्यादा हुआ'
  );
  assert.ok(line.toLowerCase().includes('hua'));
  assert.ok(line.toLowerCase().includes('dard'));
  assert.ok(line.toLowerCase().includes('hamko'));
  assert.ok(line.toLowerCase().includes('zyada'));
  assert.equal(/[\u0900-\u097F]/.test(line), false);
});

test('detectLyricsLanguageHint distinguishes English, Hindi, Hinglish, and other languages', () => {
  assert.equal(
    detectLyricsLanguageHint([
      { timeSec: 1, text: 'Never gonna give you up' },
      { timeSec: 4, text: 'Never gonna let you down and desert you' },
    ]),
    'en'
  );
  assert.equal(
    detectLyricsLanguageHint([{ timeSec: 1, text: 'इश्क़ वाला love हुआ जो दर्द भी तो हमको' }]),
    'hi'
  );
  assert.equal(
    detectLyricsLanguageHint([
      { timeSec: 1, text: 'Tera mera pyaar hai dil mein tu hi hai' },
      { timeSec: 4, text: 'Kya hua hai nahi pata mujhe aaj' },
    ]),
    'hinglish'
  );
  assert.equal(
    detectLyricsLanguageHint([{ timeSec: 1, text: '밤하늘의 별처럼 빛나고 있어' }]),
    'ko'
  );
  assert.equal(
    detectLyricsLanguageHint([
      { timeSec: 1, text: 'Despacito quiero respirar tu cuello contigo amor' },
      { timeSec: 4, text: 'Cuando estoy contigo en la noche para siempre' },
    ]),
    'other_latin'
  );
});

test('buildTranslationBatches enforces UTF-8 byte limits for Devanagari text', () => {
  const hindiLines = Array.from({ length: 10 }, (_, i) => ({
    timeSec: i * 5,
    text: `हुआ जो दर्द भी तो हमको आज कुछ ज़्यादा हुआ ${i}`,
  }));
  const batches = buildTranslationBatches(hindiLines, 350);
  assert.ok(batches.length >= 3);
  for (const batch of batches) {
    assert.ok(Buffer.byteLength(batch.join('\n'), 'utf8') <= 350);
  }
});
