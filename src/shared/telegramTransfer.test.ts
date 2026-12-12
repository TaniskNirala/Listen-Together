import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeRollingDownloadSpeed,
  computeTelegramChunkPlan,
  parseTelegramFloodWaitSec,
  TELEGRAM_MTPROTO_CHUNK_BYTES,
} from './telegramTransfer';

test('computeTelegramChunkPlan scales senders and pipelined workers cleanly by file size', () => {
  // Tiny 400 KB clip: 1 chunk, 1 sender, 1 worker
  const tiny = computeTelegramChunkPlan(400 * 1024);
  assert.equal(tiny.totalChunks, 1);
  assert.equal(tiny.senderCount, 1);
  assert.equal(tiny.totalWorkers, 1);

  // Medium 6 MB clip: 12 chunks, 4 senders x 3 pipeline -> capped at 12 chunks
  const medium = computeTelegramChunkPlan(6 * 1024 * 1024);
  assert.equal(medium.totalChunks, 12);
  assert.equal(medium.senderCount, 4);
  assert.equal(medium.workersPerSender, 3);
  assert.equal(medium.totalWorkers, 12);

  // Large 421 MB movie (like Panchayat S05E05 MKV): full 10 senders x 3 pipeline = 30 workers
  const movieBytes = 421 * 1024 * 1024;
  const movie = computeTelegramChunkPlan(movieBytes);
  assert.equal(movie.chunkSize, TELEGRAM_MTPROTO_CHUNK_BYTES);
  assert.equal(movie.totalChunks, Math.ceil(movieBytes / TELEGRAM_MTPROTO_CHUNK_BYTES));
  assert.equal(movie.senderCount, 10);
  assert.equal(movie.workersPerSender, 3);
  assert.equal(movie.totalWorkers, 30);

  // Custom env overrides clamp safely up to 16 senders x 6 pipeline
  const boosted = computeTelegramChunkPlan(movieBytes, { maxSenders: 20, pipelinePerSender: 8 });
  assert.equal(boosted.senderCount, 16);
  assert.equal(boosted.workersPerSender, 6);
  assert.equal(boosted.totalWorkers, 96);
});

test('computeRollingDownloadSpeed measures sliding-window throughput and ignores stale samples', () => {
  const now = 20_000;
  const samples = [
    { ts: 10_000, bytes: 512 * 1024 }, // stale (> 4s old), must be ignored
    { ts: 17_000, bytes: 4 * 1024 * 1024 },
    { ts: 18_500, bytes: 4 * 1024 * 1024 },
    { ts: 19_500, bytes: 4 * 1024 * 1024 },
  ];

  // 12 MB over 3 seconds (17_000 -> 20_000) = 4 MB/s
  const speed = computeRollingDownloadSpeed(samples, now, 4_000);
  assert.equal(speed, 4 * 1024 * 1024);
  assert.equal(computeRollingDownloadSpeed([], now), 0);
});

test('parseTelegramFloodWaitSec detects GramJS FloodWaitError objects and message strings', () => {
  assert.equal(parseTelegramFloodWaitSec({ seconds: 7 }), 7);
  assert.equal(parseTelegramFloodWaitSec(new Error('420: FLOOD_WAIT_12')), 12);
  assert.equal(parseTelegramFloodWaitSec(new Error('A wait of 5 seconds is required')), 5);
  assert.equal(parseTelegramFloodWaitSec(new Error('TIMEOUT')), null);
});
