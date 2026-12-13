import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTelegramBotTokenList,
  computeRollingDownloadSpeed,
  computeTelegramChunkPlan,
  createTelegramTransferGate,
  formatTelegramTransferSpeed,
  isTelegramChunkLimitError,
  parseTelegramFloodWaitSec,
  raceWithGateAndTimeout,
  TelegramTransferCancelledError,
  TELEGRAM_MTPROTO_CHUNK_BYTES,
  TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES,
} from './telegramTransfer';

test('computeTelegramChunkPlan scales independent auth sessions, sockets, and 1 MB chunks cleanly by file size', () => {
  // Small file (<1 MB) -> single session, single worker
  const tiny = computeTelegramChunkPlan(400 * 1024);
  assert.equal(tiny.totalChunks, 1);
  assert.equal(tiny.sessionCount, 1);
  assert.equal(tiny.senderCount, 1);
  assert.equal(tiny.totalWorkers, 1);

  // Medium clip (6 MB) -> 2 sessions, 4 sockets, 6 chunks -> 6 workers capped by chunk count
  const medium = computeTelegramChunkPlan(6 * 1024 * 1024);
  assert.equal(medium.chunkSize, TELEGRAM_MTPROTO_CHUNK_BYTES);
  assert.equal(medium.totalChunks, 6);
  assert.equal(medium.sessionCount, 2);
  assert.equal(medium.senderCount, 4);
  assert.equal(medium.totalWorkers, 6);

  // Full movie (421 MB) -> 4 independent auth sessions x 2 sockets x 3 pipelined = 24 concurrent 1 MB lanes
  const movieBytes = 421 * 1024 * 1024;
  const movie = computeTelegramChunkPlan(movieBytes);
  assert.equal(movie.chunkSize, TELEGRAM_MTPROTO_CHUNK_BYTES);
  assert.equal(movie.totalChunks, 421);
  assert.equal(movie.sessionCount, 4);
  assert.equal(movie.socketsPerSession, 2);
  assert.equal(movie.senderCount, 8);
  assert.equal(movie.workersPerSender, 3);
  assert.equal(movie.totalWorkers, 24);

  // Fallback to 512 KB chunks preserves multi-session parallelism
  const fallback512 = computeTelegramChunkPlan(movieBytes, {
    chunkSize: TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES,
  });
  assert.equal(fallback512.chunkSize, 512 * 1024);
  assert.equal(fallback512.totalChunks, 842);
  assert.equal(fallback512.sessionCount, 4);
  assert.equal(fallback512.totalWorkers, 24);

  // Custom env bounds clamp safely
  const boosted = computeTelegramChunkPlan(movieBytes, {
    maxSessions: 12,
    socketsPerSession: 4,
    maxSenders: 20,
    pipelinePerSender: 8,
  });
  assert.equal(boosted.sessionCount, 8);
  assert.equal(boosted.senderCount, 16);
  assert.equal(boosted.workersPerSender, 6);
  assert.equal(boosted.totalWorkers, 96);
});

test('isTelegramChunkLimitError and buildTelegramBotTokenList handle fallback and multi-bot configs safely', () => {
  assert.equal(isTelegramChunkLimitError(new Error('400: LIMIT_INVALID (caused by upload.GetFile)')), true);
  assert.equal(isTelegramChunkLimitError(new Error('OFFSET_INVALID')), true);
  assert.equal(isTelegramChunkLimitError(new Error('FLOOD_WAIT_5')), false);
  assert.equal(isTelegramChunkLimitError(null), false);

  assert.deepEqual(
    buildTelegramBotTokenList('111:AAA', '222:BBB, 111:AAA ; 333:CCC  '),
    ['111:AAA', '222:BBB', '333:CCC']
  );
  assert.deepEqual(buildTelegramBotTokenList('111:AAA', ''), ['111:AAA']);
});

test('computeRollingDownloadSpeed measures sliding-window throughput and ignores stale samples', () => {
  const now = 20_000;
  const samples = [
    { ts: 10_000, bytes: 10_000_000 }, // stale (outside 4s window)
    { ts: 17_000, bytes: 2_000_000 },
    { ts: 18_500, bytes: 2_000_000 },
    { ts: 19_500, bytes: 2_000_000 },
  ];
  // 6 MB over (20_000 - 17_000) = 3s -> 2,000,000 B/s
  assert.equal(computeRollingDownloadSpeed(samples, now, 4_000), 2_000_000);
  assert.equal(computeRollingDownloadSpeed([], now), 0);
});

test('parseTelegramFloodWaitSec detects GramJS FloodWaitError objects and message strings', () => {
  assert.equal(parseTelegramFloodWaitSec({ seconds: 4 }), 4);
  assert.equal(parseTelegramFloodWaitSec(new Error('FLOOD_WAIT_12')), 12);
  assert.equal(parseTelegramFloodWaitSec(new Error('A wait of 7 seconds is required')), 7);
  assert.equal(parseTelegramFloodWaitSec(new Error('CONNECTION_RESET')), null);
  assert.equal(parseTelegramFloodWaitSec(null), null);
});

test('formatTelegramTransferSpeed formats B/s, KB/s, MB/s, and zero cleanly', () => {
  assert.equal(formatTelegramTransferSpeed(0), '0 KB/s');
  assert.equal(formatTelegramTransferSpeed(-50), '0 KB/s');
  assert.equal(formatTelegramTransferSpeed(512), '512 B/s');
  assert.equal(formatTelegramTransferSpeed(480 * 1024), '480 KB/s');
  assert.equal(formatTelegramTransferSpeed(6.45 * 1024 * 1024), '6.5 MB/s');
});

test('createTelegramTransferGate coordinates pause, resume, and immediate cancel cleanly', async () => {
  const gate = createTelegramTransferGate();
  assert.equal(gate.isPaused, false);
  assert.equal(gate.isCancelled, false);

  await gate.waitIfPaused();

  assert.equal(gate.pause(), true);
  assert.equal(gate.pause(), false);
  assert.equal(gate.isPaused, true);

  let resumed = false;
  const waiting = gate.waitIfPaused().then(() => {
    resumed = true;
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(resumed, false);

  assert.equal(gate.resume(), true);
  assert.equal(gate.resume(), false);
  await waiting;
  assert.equal(resumed, true);

  // Pausing then cancelling rejects pending waiters immediately and aborts signal
  gate.pause();
  const cancelledWait = gate.waitIfPaused();
  assert.equal(gate.cancel(), true);
  assert.equal(gate.signal.aborted, true);
  await assert.rejects(cancelledWait, TelegramTransferCancelledError);
  assert.equal(gate.resume(), false);
});

test('raceWithGateAndTimeout aborts hung promises immediately on cancel or timeout', async () => {
  const gate = createTelegramTransferGate();
  const ok = await raceWithGateAndTimeout(Promise.resolve(42), { gate, timeoutMs: 200 });
  assert.equal(ok, 42);

  // Never-settling promise times out cleanly
  await assert.rejects(
    raceWithGateAndTimeout(new Promise(() => {}), {
      gate,
      timeoutMs: 20,
      label: 'Chunk fetch',
    }),
    /Chunk fetch timed out/
  );

  // Never-settling promise rejects immediately on gate.cancel()
  const hungPromise = raceWithGateAndTimeout(new Promise(() => {}), {
    gate,
    timeoutMs: 10_000,
    label: 'Hung socket',
  });
  gate.cancel();
  await assert.rejects(hungPromise, TelegramTransferCancelledError);
});
