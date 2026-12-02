import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PLAYER_VIEW_MODE,
  getPlayerViewModeSummary,
  parsePlayerViewMode,
  shouldShowAudioArtworkStage,
  shouldShowVideoSurface,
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
});

test('toggles cleanly between audio and video modes', () => {
  assert.equal(togglePlayerViewMode('audio'), 'video');
  assert.equal(togglePlayerViewMode('video'), 'audio');
});

test('derives visible stage surface correctly from mode and active track', () => {
  assert.equal(shouldShowAudioArtworkStage('audio', true), true);
  assert.equal(shouldShowVideoSurface('audio', true), false);

  assert.equal(shouldShowAudioArtworkStage('video', true), false);
  assert.equal(shouldShowVideoSurface('video', true), true);

  assert.equal(shouldShowAudioArtworkStage('audio', false), false);
  assert.equal(shouldShowVideoSurface('video', false), false);
});

test('returns concise human labels for each mode', () => {
  assert.equal(getPlayerViewModeSummary('audio').label, 'Audio mode');
  assert.equal(getPlayerViewModeSummary('video').label, 'Video mode');
});
