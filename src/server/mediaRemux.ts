import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { logger } from './logger';

const execFileAsync = promisify(execFile);

export interface MediaProbeInfo {
  durationSec: number;
  videoCodec: string | null;
  pixelFormat: string | null;
  audioCodec: string | null;
  width: number;
  height: number;
  container: string;
}

/**
 * Safely probes a local media file's codecs and duration using ffprobe (no shell interpolation).
 */
export async function probeLocalFileWithFfprobe(filePath: string): Promise<MediaProbeInfo | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }
    );

    const parsed = JSON.parse(stdout || '{}') as {
      format?: { duration?: string; format_name?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        pix_fmt?: string;
        width?: number;
        height?: number;
      }>;
    };

    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const video = streams.find((s) => s.codec_type === 'video');
    const audio = streams.find((s) => s.codec_type === 'audio');
    const dur = Number(parsed.format?.duration || 0);

    return {
      durationSec: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 0,
      videoCodec: video?.codec_name?.toLowerCase() || null,
      pixelFormat: video?.pix_fmt?.toLowerCase() || null,
      audioCodec: audio?.codec_name?.toLowerCase() || null,
      width: Number(video?.width || 0),
      height: Number(video?.height || 0),
      container: (parsed.format?.format_name || '').toLowerCase(),
    };
  } catch (err) {
    logger.warn('ffprobe_local_failed', {
      filePath: path.basename(filePath),
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export function needsBrowserTranscode(probe: MediaProbeInfo | null, extension: string): {
  needsRemux: boolean;
  needsVideoTranscode: boolean;
  needsAudioTranscode: boolean;
} {
  const ext = extension.toLowerCase();
  if (!probe) {
    return {
      needsRemux: ext === 'mkv',
      needsVideoTranscode: ext === 'mkv',
      needsAudioTranscode: ext === 'mkv',
    };
  }

  const videoOk =
    !probe.videoCodec ||
    (probe.videoCodec === 'h264' &&
      (!probe.pixelFormat || probe.pixelFormat === 'yuv420p' || probe.pixelFormat === 'yuvj420p'));
  const audioOk =
    !probe.audioCodec ||
    probe.audioCodec === 'aac' ||
    probe.audioCodec === 'mp3' ||
    probe.audioCodec === 'opus';
  const containerOk = ext === 'mp4' || ext === 'm4v' || ext === 'webm' || ext === 'mov';

  return {
    needsRemux: !containerOk || !videoOk || !audioOk,
    needsVideoTranscode: !videoOk,
    needsAudioTranscode: !audioOk,
  };
}

/**
 * Remuxes or transcodes MKV / HEVC 10-bit / DDP 5.1 (E-AC-3) files into a browser-compatible
 * faststart H.264 + stereo AAC MP4 so every browser & phone plays video + audio cleanly.
 */
export async function convertToBrowserPlayableMp4(
  inputPath: string,
  outputPath: string,
  options: {
    probe: MediaProbeInfo | null;
    needsVideoTranscode: boolean;
    needsAudioTranscode: boolean;
    onProgress?: (percent: number) => void;
  }
): Promise<void> {
  const args: string[] = ['-y', '-i', inputPath, '-map', '0:v:0?', '-map', '0:a:0?'];

  if (options.needsVideoTranscode) {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'superfast',
      '-threads',
      '0',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p'
    );
  } else {
    args.push('-c:v', 'copy');
  }

  if (options.needsAudioTranscode) {
    args.push('-c:a', 'aac', '-ac', '2', '-b:a', '128k');
  } else {
    args.push('-c:a', 'copy');
  }

  args.push('-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', outputPath);

  const totalDurationMs = Math.max(1, (options.probe?.durationSec || 0) * 1000);

  await new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });

    let stderrTail = '';
    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      const match = /out_time_ms=(\d+)/.exec(text);
      if (match && options.probe?.durationSec && options.probe.durationSec > 0) {
        const outMs = Number.parseInt(match[1], 10) / 1000;
        const pct = Math.min(99, Math.max(1, Math.round((outMs / totalDurationMs) * 100)));
        options.onProgress?.(pct);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
    });

    child.on('error', (err) => {
      void fs.promises.unlink(outputPath).catch(() => {});
      reject(err);
    });

    child.on('close', (code) => {
      if (code === 0) {
        options.onProgress?.(100);
        resolve();
      } else {
        void fs.promises.unlink(outputPath).catch(() => {});
        reject(new Error(`ffmpeg conversion failed (exit ${code}): ${stderrTail.trim().slice(-200)}`));
      }
    });
  });
}
