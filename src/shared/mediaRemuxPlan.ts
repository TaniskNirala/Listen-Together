/**
 * Pure codec & container remux/transcode planner for uploaded and Telegram-imported movies.
 *
 * Key insight: Modern Chrome, Edge, Safari, Android, and iOS natively hardware-decode
 * HEVC (x265 8-bit & 10-bit) inside an MP4 container when tagged with `hvc1` and paired
 * with stereo AAC audio. Stream-copying video (`-c:v copy -tag:v hvc1`) while transcoding
 * only unsupported audio (e.g. DDP 5.1 / E-AC-3 / AC-3 / DTS -> AAC) is 50x-200x faster
 * than CPU video re-encoding and works smoothly even on low-vCPU cloud hosts like Render.
 */

export interface MediaProbeSummary {
  durationSec: number;
  videoCodec: string | null;
  pixelFormat: string | null;
  audioCodec: string | null;
  width: number;
  height: number;
  container: string;
}

export interface BrowserRemuxPlan {
  /** Whether ffmpeg must run at all (remux container, add hvc1 tag, or convert audio/video). */
  needsRemux: boolean;
  /** True ONLY for legacy/unsupported video codecs that browsers cannot decode natively. */
  needsVideoTranscode: boolean;
  /** True when audio is DDP 5.1 (eac3), ac3, dts, flac-in-mp4, pcm, etc. */
  needsAudioTranscode: boolean;
  /** Optional MP4 codec tag required by Safari/Chrome when stream-copying (e.g. 'hvc1'). */
  videoTag: 'hvc1' | null;
}

const STREAM_COPY_VIDEO_CODECS = new Set(['h264', 'hevc', 'h265', 'av1', 'vp9']);
const BROWSER_AUDIO_CODECS = new Set(['aac', 'mp3', 'opus']);
const BROWSER_CONTAINERS = new Set(['mp4', 'm4v', 'webm', 'mov']);

/**
 * Determines the fastest browser-compatible conversion plan for a local media file.
 */
export function decideBrowserRemuxPlan(
  probe: MediaProbeSummary | null,
  extension: string
): BrowserRemuxPlan {
  const ext = extension.trim().toLowerCase().replace(/^\./, '');

  if (!probe) {
    // Without ffprobe info, safely fast-remux MKV containers (audio -> AAC) without slow CPU video re-encode
    const isMkv = ext === 'mkv';
    return {
      needsRemux: isMkv,
      needsVideoTranscode: false,
      needsAudioTranscode: isMkv,
      videoTag: null,
    };
  }

  const vCodec = (probe.videoCodec || '').toLowerCase();
  const pixFmt = (probe.pixelFormat || '').toLowerCase();
  const aCodec = (probe.audioCodec || '').toLowerCase();

  // H.264 10-bit (Hi10P) is famously unsupported by hardware decoders; HEVC 10-bit (Main10) IS supported!
  const isUnsupportedH264TenBit =
    vCodec === 'h264' && Boolean(pixFmt) && (pixFmt.includes('10') || pixFmt.includes('12'));

  const canCopyVideo =
    !vCodec || (STREAM_COPY_VIDEO_CODECS.has(vCodec) && !isUnsupportedH264TenBit);

  const isHevc = vCodec === 'hevc' || vCodec === 'h265';
  const audioOk = !aCodec || BROWSER_AUDIO_CODECS.has(aCodec);
  const containerOk = BROWSER_CONTAINERS.has(ext);

  // Even if an MP4 already has HEVC, remuxing with -tag:v hvc1 + faststart guarantees Chrome/Safari playback
  const needsRemux = !containerOk || !canCopyVideo || !audioOk || (isHevc && ext === 'mkv');

  return {
    needsRemux,
    needsVideoTranscode: !canCopyVideo,
    needsAudioTranscode: !audioOk,
    videoTag: isHevc && canCopyVideo ? 'hvc1' : null,
  };
}
