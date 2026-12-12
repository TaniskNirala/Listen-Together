import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  decideBrowserRemuxPlan,
  type BrowserRemuxPlan,
  type MediaProbeSummary,
} from '../shared/mediaRemuxPlan';
import { logger } from './logger';

const execFileAsync = promisify(execFile);

export type MediaProbeInfo = MediaProbeSummary;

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

export function needsBrowserTranscode(
  probe: MediaProbeInfo | null,
  extension: string
): BrowserRemuxPlan {
  return decideBrowserRemuxPlan(probe, extension);
}

/**
 * Fast-remuxes MKV / HEVC 10-bit / DDP 5.1 (E-AC-3) files into a browser-compatible
 * faststart MP4. Modern Chrome/Edge/Safari/Mobile decode HEVC (`hvc1`) natively, so
 * stream-copying video while converting only audio to stereo AAC finishes in ~10-20s
 * even on low-vCPU cloud hosts instead of hours of CPU video re-encoding.
 */
export async function convertToBrowserPlayableMp4(
  inputPath: string,
  outputPath: string,
  options: {
    probe: MediaProbeInfo | null;
    needsVideoTranscode: boolean;
    needsAudioTranscode: boolean;
    videoTag?: 'hvc1' | null;
    signal?: AbortSignal;
    onProgress?: (percent: number) => void;
  }
): Promise<void> {
  const args: string[] = [
    '-y',
    '-threads',
    '0',
    '-fflags',
    '+genpts',
    '-i',
    inputPath,
    '-map',
    '0:v:0?',
    '-map',
    '0:a:0?',
    '-sn',
    '-dn',
  ];

  if (options.needsVideoTranscode) {
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-threads',
      '0',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p'
    );
  } else {
    args.push('-c:v', 'copy');
    if (options.videoTag) {
      args.push('-tag:v', options.videoTag);
    }
  }

  if (options.needsAudioTranscode) {
    // Fast AAC-LC coder disables slow twoloop/PNS/TNS psychoacoustic passes (~4.3x faster on small CPUs)
    args.push(
      '-c:a',
      'aac',
      '-aac_coder',
      'fast',
      '-aac_is',
      '0',
      '-aac_pns',
      '0',
      '-aac_tns',
      '0',
      '-aac_ms',
      '0',
      '-ac',
      '2',
      '-b:a',
      '128k'
    );
  } else {
    args.push('-c:a', 'copy');
  }

  args.push(
    '-max_muxing_queue_size',
    '2048',
    '-avoid_negative_ts',
    'make_zero',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    outputPath
  );

  if (options.signal?.aborted) {
    throw new Error('Conversion cancelled.');
  }

  const totalDurationMs = Math.max(1, (options.probe?.durationSec || 0) * 1000);

  await new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });

    let settled = false;
    let stderrTail = '';

    const onAbort = () => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore kill errors
      }
      void fs.promises.unlink(outputPath).catch(() => {});
      reject(new Error('Conversion cancelled.'));
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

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
      options.signal?.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
      void fs.promises.unlink(outputPath).catch(() => {});
      reject(err);
    });

    child.on('close', (code) => {
      options.signal?.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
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
