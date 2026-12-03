/**
 * Builds a minimal valid silent PCM WAV data URL (1 second, 8kHz mono 8-bit silence).
 * Used ONLY as a lightweight first-party keep-alive anchor when playback falls back to
 * the cross-origin YouTube IFrame player so mobile Chrome / iOS Safari retain the top-level
 * Media Session notification and do not aggressively freeze the tab.
 */
let cachedSilentWavDataUrl: string | null = null;

export function getSilentKeepAliveWavDataUrl(): string {
  if (cachedSilentWavDataUrl) return cachedSilentWavDataUrl;

  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 8;
  const numSamples = sampleRate; // 1 second of silence
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * (bitsPerSample / 8), true);
  view.setUint16(32, numChannels * (bitsPerSample / 8), true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  // 8-bit unsigned PCM silence is 128 (0x80)
  const bytes = new Uint8Array(buffer);
  bytes.fill(128, 44);

  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  cachedSilentWavDataUrl = `data:audio/wav;base64,${btoa(binary)}`;
  return cachedSilentWavDataUrl;
}

/**
 * Unlocks an HTMLAudioElement inside a user gesture without causing audible glitches
 * by priming it with silence when no source is loaded yet.
 */
export function primeAudioElementInGesture(audioEl: HTMLAudioElement | null): void {
  if (!audioEl) return;
  try {
    if (!audioEl.src) {
      audioEl.src = getSilentKeepAliveWavDataUrl();
    }
    const playPromise = audioEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        // Ignore gesture race if immediately replaced by real track src
      });
    }
  } catch {
    // Non-fatal unlock error
  }
}
