import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTelegramBotTokenList,
  collectErrorDetails,
  computeRollingDownloadSpeed,
  computeSafeRuntimeDownloadLimits,
  computeTelegramChunkPlan,
  createTelegramTransferGate,
  formatServerError,
  formatTelegramConnectError,
  formatTelegramTransferFailure,
  formatTelegramTransferSpeed,
  isTelegramAccessTokenInvalidError,
  isTelegramChunkLimitError,
  normalizeTelegramBotToken,
  parseTelegramFloodWaitSec,
  raceWithGateAndTimeout,
  selectTelegramDcCandidates,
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

test('selectTelegramDcCandidates filters cdn/tcpoOnly, prefers standard DCs before mediaOnly, and provides port fallbacks', () => {
  const dcOptions = [
    { id: 5, ipAddress: '149.154.171.99', port: 443, cdn: true },
    { id: 5, ipAddress: '91.108.56.200', port: 443, tcpoOnly: true },
    { id: 5, ipAddress: '91.108.56.155', port: 443, mediaOnly: true },
    { id: 5, ipAddress: '91.108.56.139', port: 443 },
    { id: 5, ipAddress: '2001:b28:f23f:f005::a', port: 443, ipv6: true },
    { id: 4, ipAddress: '149.154.167.91', port: 443 },
  ];

  const ipv4Standard = selectTelegramDcCandidates(dcOptions, 5, {
    useIpv6: false,
    preferObfuscated: false,
  });
  assert.deepEqual(
    ipv4Standard.map((e) => `${e.ipAddress}:${e.port}`),
    ['91.108.56.139:443', '91.108.56.139:80', '91.108.56.155:443', '91.108.56.155:80']
  );

  // When preferObfuscated is true, tcpoOnly non-media endpoints are kept
  const ipv4Obf = selectTelegramDcCandidates(dcOptions, 5, {
    useIpv6: false,
    preferObfuscated: true,
  });
  assert.equal(ipv4Obf.some((e) => e.ipAddress === '91.108.56.200'), true);
  assert.equal(ipv4Obf.some((e) => e.ipAddress === '149.154.171.99'), false);

  // thisPortOnly skips adding alternate ports
  const pinnedPort = selectTelegramDcCandidates(
    [{ id: 2, ipAddress: '149.154.167.50', port: 5222, thisPortOnly: true }],
    2
  );
  assert.deepEqual(
    pinnedPort.map((e) => `${e.ipAddress}:${e.port}`),
    ['149.154.167.50:5222']
  );
});

test('formatTelegramTransferFailure preserves root cause diagnostics when fallback also stalls', () => {
  assert.equal(
    formatTelegramTransferFailure(
      new Error('Connect to Telegram DC 4 timed out after 10s.'),
      new Error('Telegram download stalled (no bytes received for 25s).')
    ),
    'Connect to Telegram DC 4 timed out after 10s. Fallback stream also stalled before receiving bytes.'
  );
  assert.equal(
    formatTelegramTransferFailure(new Error('AUTH_KEY_UNREGISTERED'), new Error('ETIMEDOUT')),
    'AUTH_KEY_UNREGISTERED (Fallback: ETIMEDOUT)'
  );
  assert.equal(
    formatTelegramTransferFailure(null, new Error('Telegram download stalled (no bytes received for 25s).')),
    'Telegram download stalled (no bytes received for 25s).'
  );
});

test('computeSafeRuntimeDownloadLimits prevents duplicate single-bot sessions and caps in-flight RAM', () => {
  const singleBot = computeSafeRuntimeDownloadLimits({
    botTokenCount: 1,
    configuredWorkerSessions: 4,
    configuredParallelSenders: 10,
    configuredPipelineDepth: 3,
  });
  assert.equal(singleBot.maxSessions, 1);
  assert.equal(singleBot.maxSenders, 2);
  assert.equal(singleBot.socketsPerSession, 2);
  assert.equal(singleBot.pipelinePerSender, 2);
  assert.equal(singleBot.preferredChunkSize, TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES);

  const multiBot = computeSafeRuntimeDownloadLimits({
    botTokenCount: 3,
    configuredWorkerSessions: 4,
    configuredParallelSenders: 10,
    configuredPipelineDepth: 3,
  });
  assert.equal(multiBot.maxSessions, 3);
  assert.equal(multiBot.maxSenders, 6);
  assert.equal(multiBot.socketsPerSession, 2);
  assert.equal(multiBot.pipelinePerSender, 2);

  const obfuscatedFallback = computeSafeRuntimeDownloadLimits({
    botTokenCount: 3,
    allowExtraSessions: false,
  });
  assert.equal(obfuscatedFallback.maxSessions, 1);
  assert.equal(obfuscatedFallback.maxSenders, 2);
});

test('formatServerError and collectErrorDetails unwrap AggregateError messages and codes', () => {
  const inner1 = Object.assign(new Error('connect ETIMEDOUT 192.0.2.1:5432'), { code: 'ETIMEDOUT' });
  const inner2 = Object.assign(new Error('connect ENETUNREACH 2001:db8::1:5432'), { code: 'ENETUNREACH' });
  const agg = new AggregateError([inner1, inner2], '');

  const details = collectErrorDetails(agg);
  assert.deepEqual(details.codes, ['ETIMEDOUT', 'ENETUNREACH']);
  assert.equal(
    formatServerError(agg),
    'connect ETIMEDOUT 192.0.2.1:5432; connect ENETUNREACH 2001:db8::1:5432'
  );
  assert.equal(formatServerError(new Error('Connection terminated')), 'Connection terminated');
});

test('normalizeTelegramBotToken and buildTelegramBotTokenList strip quotes/prefixes and deduplicate', () => {
  assert.equal(normalizeTelegramBotToken('"111:AAA"'), '111:AAA');
  assert.equal(normalizeTelegramBotToken("TELEGRAM_BOT_TOKEN='111:AAA'"), '111:AAA');
  assert.equal(normalizeTelegramBotToken('https://api.telegram.org/bot111:AAA'), '111:AAA');
  assert.deepEqual(
    buildTelegramBotTokenList('"111:AAA"', ' "222:BBB", 111:AAA ; https://api.telegram.org/bot333:CCC '),
    ['111:AAA', '222:BBB', '333:CCC']
  );
});

test('isTelegramAccessTokenInvalidError and formatTelegramConnectError provide actionable diagnostics', () => {
  const err = new Error('400: ACCESS_TOKEN_INVALID (caused by auth.ImportBotAuthorization)');
  assert.equal(isTelegramAccessTokenInvalidError(err), true);
  assert.equal(isTelegramAccessTokenInvalidError(new Error('ETIMEDOUT')), false);

  const formatted = formatTelegramConnectError(err);
  assert.match(formatted, /ACCESS_TOKEN_INVALID/);
  assert.match(formatted, /@BotFather/);
  assert.match(formatted, /TELEGRAM_BOT_TOKEN/);

  const apiErr = new Error('400: API_ID_INVALID');
  assert.match(formatTelegramConnectError(apiErr), /TELEGRAM_API_ID/);

  assert.equal(formatTelegramConnectError(new Error('ETIMEDOUT')), 'ETIMEDOUT');
});


