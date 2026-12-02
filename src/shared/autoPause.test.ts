import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateAutoPauseDecision,
  getAutoPauseStatusLabel,
  NO_AUDIO_JOINED_GRACE_MS,
  ROOM_EMPTY_DISCONNECT_GRACE_MS,
  shouldAutoResumeOnAudioJoin,
  shouldStartTrackAutoPaused,
} from './autoPause';

test('evaluateAutoPauseDecision pauses immediately on explicit empty room and after grace period on disconnect or unjoined audio', () => {
  // Already paused or no track -> never auto-pause
  assert.deepEqual(
    evaluateAutoPauseDecision({
      hasCurrentTrack: false,
      isPlaying: true,
      onlineListenerCount: 0,
      audioJoinedCount: 0,
    }),
    { shouldAutoPause: false, reason: null, delayMs: 0 }
  );
  assert.deepEqual(
    evaluateAutoPauseDecision({
      hasCurrentTrack: true,
      isPlaying: false,
      onlineListenerCount: 0,
      audioJoinedCount: 0,
    }),
    { shouldAutoPause: false, reason: null, delayMs: 0 }
  );

  // Explicit leave -> immediate room_empty auto-pause
  assert.deepEqual(
    evaluateAutoPauseDecision({
      hasCurrentTrack: true,
      isPlaying: true,
      onlineListenerCount: 0,
      audioJoinedCount: 0,
      immediateIfEmpty: true,
    }),
    { shouldAutoPause: true, reason: 'room_empty', delayMs: 0 }
  );

  // Socket disconnect -> grace period for quick refresh
  assert.deepEqual(
    evaluateAutoPauseDecision({
      hasCurrentTrack: true,
      isPlaying: true,
      onlineListenerCount: 0,
      audioJoinedCount: 0,
      immediateIfEmpty: false,
    }),
    { shouldAutoPause: true, reason: 'room_empty', delayMs: ROOM_EMPTY_DISCONNECT_GRACE_MS }
  );

  // Listeners in room, but nobody tapped "Tap to join the music"
  assert.deepEqual(
    evaluateAutoPauseDecision({
      hasCurrentTrack: true,
      isPlaying: true,
      onlineListenerCount: 2,
      audioJoinedCount: 0,
    }),
    { shouldAutoPause: true, reason: 'no_audio_listeners', delayMs: NO_AUDIO_JOINED_GRACE_MS }
  );

  // At least one listener joined the music -> keep playing!
  assert.deepEqual(
    evaluateAutoPauseDecision({
      hasCurrentTrack: true,
      isPlaying: true,
      onlineListenerCount: 3,
      audioJoinedCount: 1,
    }),
    { shouldAutoPause: false, reason: null, delayMs: 0 }
  );
});

test('shouldStartTrackAutoPaused starts tracks paused when nobody has joined audio yet', () => {
  assert.equal(shouldStartTrackAutoPaused(0), true);
  assert.equal(shouldStartTrackAutoPaused(1), false);
  assert.equal(shouldStartTrackAutoPaused(4), false);
});

test('shouldAutoResumeOnAudioJoin resumes only auto-paused playback on first audio join and never overrides manual pause', () => {
  // Auto-paused because nobody joined -> first audio join resumes cleanly
  assert.equal(
    shouldAutoResumeOnAudioJoin({
      hasCurrentTrack: true,
      isPlaying: false,
      autoPausedReason: 'no_audio_listeners',
      prevAudioJoinedCount: 0,
      nextAudioJoinedCount: 1,
    }),
    true
  );

  // Auto-paused because room emptied -> first audio join resumes cleanly
  assert.equal(
    shouldAutoResumeOnAudioJoin({
      hasCurrentTrack: true,
      isPlaying: false,
      autoPausedReason: 'room_empty',
      prevAudioJoinedCount: 0,
      nextAudioJoinedCount: 1,
    }),
    true
  );

  // Manually paused (autoPausedReason === null) -> NEVER auto-resume
  assert.equal(
    shouldAutoResumeOnAudioJoin({
      hasCurrentTrack: true,
      isPlaying: false,
      autoPausedReason: null,
      prevAudioJoinedCount: 0,
      nextAudioJoinedCount: 1,
    }),
    false
  );

  // Second listener joining when someone was already joined -> no duplicate resume
  assert.equal(
    shouldAutoResumeOnAudioJoin({
      hasCurrentTrack: true,
      isPlaying: false,
      autoPausedReason: 'no_audio_listeners',
      prevAudioJoinedCount: 1,
      nextAudioJoinedCount: 2,
    }),
    false
  );

  assert.equal(getAutoPauseStatusLabel('no_audio_listeners'), 'Auto-paused · no one has joined the music');
  assert.equal(getAutoPauseStatusLabel('room_empty'), 'Auto-paused while room was empty');
  assert.equal(getAutoPauseStatusLabel(null), null);
});
