import { useEffect, useRef, useState } from 'react';
import { Check, Gauge, Sliders } from 'lucide-react';
import {
  MEDIA_QUALITY_OPTIONS,
  type MediaQualityPreference,
} from '../shared/mediaQuality';
import {
  formatPlaybackRate,
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  PLAYBACK_SPEED_PRESETS,
  sanitizePlaybackRate,
} from '../shared/sync';

interface PlaybackControlsPopoverProps {
  playbackRate: number;
  canControl: boolean;
  isYouTubeVideoMode: boolean;
  quality: MediaQualityPreference;
  activeQualityLabel: string | null;
  qualityFallbackNote: string | null;
  onChangePlaybackRate: (nextRate: number) => void;
  onChangeQuality: (nextQuality: MediaQualityPreference) => void;
}

export function PlaybackControlsPopover({
  playbackRate,
  canControl,
  isYouTubeVideoMode,
  quality,
  activeQualityLabel,
  qualityFallbackNote,
  onChangePlaybackRate,
  onChangeQuality,
}: PlaybackControlsPopoverProps) {
  const [openMenu, setOpenMenu] = useState<'speed' | 'quality' | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const safeRate = sanitizePlaybackRate(playbackRate);
  const isCustomSpeed = Math.abs(safeRate - 1) > 0.001;
  const isCustomQuality = quality !== 'auto';

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenu]);

  return (
    <div ref={containerRef} className="relative flex items-center gap-1">
      {/* Speed Control Button (0.25x – 5x, synced across room) */}
      <button
        type="button"
        data-testid="playback-speed-btn"
        aria-haspopup="dialog"
        aria-expanded={openMenu === 'speed'}
        aria-label={`Playback speed: ${formatPlaybackRate(safeRate)}`}
        title={`Playback speed (${formatPlaybackRate(safeRate)})`}
        onClick={() => setOpenMenu((m) => (m === 'speed' ? null : 'speed'))}
        className={`inline-flex h-10 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold tabular-nums transition-colors ${
          isCustomSpeed || openMenu === 'speed'
            ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
            : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-[#1A202E] dark:hover:text-slate-100'
        }`}
      >
        <Gauge className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{formatPlaybackRate(safeRate)}</span>
      </button>

      {/* Quality Control Button (per-device local quality) */}
      <button
        type="button"
        data-testid="playback-quality-btn"
        aria-haspopup="dialog"
        aria-expanded={openMenu === 'quality'}
        aria-label={`Playback quality: ${quality === 'auto' ? 'Auto' : quality}`}
        title={`Video & audio quality (${quality === 'auto' ? 'Auto' : quality})`}
        onClick={() => setOpenMenu((m) => (m === 'quality' ? null : 'quality'))}
        className={`inline-flex h-10 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold tabular-nums transition-colors ${
          isCustomQuality || openMenu === 'quality'
            ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
            : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-[#1A202E] dark:hover:text-slate-100'
        }`}
      >
        <Sliders className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{quality === 'auto' ? activeQualityLabel || 'Auto' : quality}</span>
      </button>

      {/* Speed Popover */}
      {openMenu === 'speed' && (
        <div
          role="dialog"
          aria-label="Playback speed"
          data-testid="playback-speed-menu"
          className="absolute bottom-12 left-0 z-40 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xl dark:border-[#242C3D] dark:bg-[#131822]"
        >
          <div className="mb-2.5 flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Playback speed
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Synced for everyone · up to 5x
              </p>
            </div>
            {isCustomSpeed && canControl && (
              <button
                type="button"
                onClick={() => onChangePlaybackRate(1)}
                className="rounded-lg px-2 py-1 text-[11px] font-medium text-orange-600 hover:bg-orange-500/10 dark:text-orange-400"
              >
                Reset 1x
              </button>
            )}
          </div>

          <div className="grid grid-cols-5 gap-1.5">
            {PLAYBACK_SPEED_PRESETS.map((preset) => {
              const active = Math.abs(safeRate - preset) < 0.01;
              return (
                <button
                  key={preset}
                  type="button"
                  data-testid={`speed-preset-${preset}`}
                  disabled={!canControl}
                  aria-pressed={active}
                  onClick={() => onChangePlaybackRate(preset)}
                  className={`h-8 rounded-lg text-[11px] font-semibold tabular-nums transition-colors disabled:opacity-45 ${
                    active
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-[#242C3D] dark:bg-[#0B0E14] dark:text-slate-200 dark:hover:bg-[#1A202E]'
                  }`}
                >
                  {formatPlaybackRate(preset)}
                </button>
              );
            })}
          </div>

          <div className="mt-3 space-y-1.5 border-t border-slate-200 pt-2.5 dark:border-[#1E2636]">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <label htmlFor="playback-speed-slider">Fine control</label>
              <span className="font-mono font-semibold text-slate-800 tabular-nums dark:text-slate-200">
                {formatPlaybackRate(safeRate)}
              </span>
            </div>
            <input
              id="playback-speed-slider"
              data-testid="playback-speed-slider"
              type="range"
              min={MIN_PLAYBACK_RATE}
              max={MAX_PLAYBACK_RATE}
              step={0.25}
              disabled={!canControl}
              value={safeRate}
              onChange={(e) => onChangePlaybackRate(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-orange-500 disabled:opacity-45 dark:bg-[#242C3D]"
            />
            <div className="flex justify-between font-mono text-[10px] text-slate-400">
              <span>0.25x</span>
              <span>1x</span>
              <span>2.5x</span>
              <span>5x</span>
            </div>
          </div>

          {!canControl && (
            <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
              Only DJs and the host can change room speed.
            </p>
          )}

          {isYouTubeVideoMode && safeRate > 2 && (
            <p
              data-testid="speed-yt-cap-note"
              className="mt-2 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-snug text-amber-700 dark:text-amber-300"
            >
              YouTube Video mode caps at 2x. Switch to Audio mode or use direct MP4 links for up to 5x.
            </p>
          )}
        </div>
      )}

      {/* Quality Popover */}
      {openMenu === 'quality' && (
        <div
          role="dialog"
          aria-label="Playback quality"
          data-testid="playback-quality-menu"
          className="absolute bottom-12 left-0 z-40 w-64 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl dark:border-[#242C3D] dark:bg-[#131822]"
        >
          <div className="mb-2 px-1">
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Quality
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Applies only to your device
              {activeQualityLabel ? ` · Active: ${activeQualityLabel}` : ''}
            </p>
          </div>

          <ul className="space-y-1">
            {MEDIA_QUALITY_OPTIONS.map((opt) => {
              const selected = quality === opt.id;
              return (
                <li key={opt.id}>
                  <button
                    type="button"
                    data-testid={`quality-option-${opt.id}`}
                    aria-pressed={selected}
                    onClick={() => {
                      onChangeQuality(opt.id);
                      setOpenMenu(null);
                    }}
                    className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                      selected
                        ? 'bg-orange-500/15 font-semibold text-orange-600 dark:text-orange-400'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-[#1A202E]'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span>{opt.label}</span>
                      <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                        {opt.detail}
                      </span>
                    </span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>

          {qualityFallbackNote && (
            <p
              data-testid="quality-fallback-note"
              className="mt-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-[11px] leading-snug text-slate-600 dark:bg-[#0B0E14] dark:text-slate-300"
            >
              {qualityFallbackNote}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
