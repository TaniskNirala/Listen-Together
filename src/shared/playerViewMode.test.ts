import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PLAYER_VIEW_MODE,
  getPlayerViewModeSummary,
  parsePlayerViewMode,
  shouldShowAudioArtworkStage,
  shouldShowLyricsStage,
  shouldShowVideoSurface,
  toggleLyricsViewMode,
  togglePlayerViewMode,
} from './playerViewMode';

test('defaults to audio mode and safely parses stored values', () => {
  assert.equal(DEFAULT_PLAYER_VIEW_MODE, 'audio');
  assert.equal(parsePlayerViewMode(null), 'audio');
  assert.equal(parsePlayerViewMode(undefined), 'audio');
  assert.equal(parsePlayerViewMode(''), 'audio');
  assert.equal(parsePlayerViewMode('invalid'), 'audio');
  assert.equal(parsePlayerViewMode('audio'), 'audio');
  assert.equal(parsePlayerViewMode('video'), 'video');
  assert.equal(parsePlayerViewMode('lyrics'), 'lyrics');
});

test('toggles cleanly between audio, video, and lyrics modes', () => {
  assert.equal(togglePlayerViewMode('audio'), 'video');
  assert.equal(togglePlayerViewMode('lyrics'), 'video');
  assert.equal(togglePlayerViewMode('video'), 'audio');
  assert.equal(toggleLyricsViewMode('audio'), 'lyrics');
  assert.equal(toggleLyricsViewMode('video'), 'lyrics');
  assert.equal(toggleLyricsViewMode('lyrics'), 'audio');
});

test('derives visible stage surface correctly from mode and active track', () => {
  assert.equal(shouldShowAudioArtworkStage('audio', true), true);
  assert.equal(shouldShowVideoSurface('audio', true), false);
  assert.equal(shouldShowLyricsStage('audio', true), false);

  assert.equal(shouldShowAudioArtworkStage('video', true), false);
  assert.equal(shouldShowVideoSurface('video', true), true);
  assert.equal(shouldShowLyricsStage('video', true), false);

  assert.equal(shouldShowAudioArtworkStage('lyrics', true), false);
  assert.equal(shouldShowVideoSurface('lyrics', true), false);
  assert.equal(shouldShowLyricsStage('lyrics', true), true);

  assert.equal(shouldShowAudioArtworkStage('audio', false), false);
  assert.equal(shouldShowVideoSurface('video', false), false);
  assert.equal(shouldShowLyricsStage('lyrics', false), false);
});

test('returns concise human labels for each mode', () => {
  assert.equal(getPlayerViewModeSummary('audio').label, 'Audio mode');
  assert.equal(getPlayerViewModeSummary('video').label, 'Video mode');
  assert.equal(getPlayerViewModeSummary('lyrics').label, 'Lyrics');
});
