import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, isMobile, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    if (!showGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowGuide(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showGuide]);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        data-testid="pwa-install-btn"
        onClick={() => void install()}
        aria-label="Install PulseRoom app"
        title="Install PulseRoom for smoother background playback"
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-orange-500/30 bg-orange-500/10 px-2.5 text-xs font-semibold text-orange-600 transition-colors hover:bg-orange-500/20 sm:h-9 sm:px-3 dark:text-orange-400"
      >
        <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="hidden sm:inline">Install App</span>
      </button>
    );
  }

  if (isIOS || isMobile) {
    return (
      <>
        <button
          type="button"
          data-testid="pwa-mobile-install-btn"
          onClick={() => setShowGuide(true)}
          aria-label="Install PulseRoom on your phone"
          title="Add PulseRoom to your Home Screen"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 sm:h-9 dark:border-[#242C3D] dark:bg-[#131822] dark:text-slate-200 dark:hover:bg-[#1A202E]"
        >
          <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Install</span>
        </button>

        {showGuide &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="mobile-install-title"
              onClick={() => setShowGuide(false)}
              className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-[#242C3D] dark:bg-[#131822]"
              >
                <div className="flex items-start justify-between gap-3">
                  <h3
                    id="mobile-install-title"
                    className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
                  >
                    {isIOS ? 'Install PulseRoom on iPhone / iPad' : 'Install PulseRoom on Android'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowGuide(false)}
                    aria-label="Close install instructions"
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-[#1A202E]"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                {isIOS ? (
                  <ol className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                    <li>
                      1. Tap the <strong>Share</strong> button in Safari’s toolbar.
                    </li>
                    <li>
                      2. Scroll down and tap <strong>Add to Home Screen</strong>.
                    </li>
                    <li>
                      3. Open <strong>PulseRoom</strong> from your home screen for seamless background listening.
                    </li>
                  </ol>
                ) : (
                  <ol className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                    <li>
                      1. Tap Chrome’s menu button (<strong>⋮</strong>) in the top-right corner.
                    </li>
                    <li>
                      2. Tap <strong>Add to Home screen</strong> or <strong>Install app</strong>.
                    </li>
                    <li>
                      3. Launch <strong>PulseRoom</strong> from your home screen for uninterrupted background playback.
                    </li>
                  </ol>
                )}
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="mt-4 w-full rounded-xl bg-orange-600 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-orange-500"
                >
                  Got it
                </button>
              </div>
            </div>,
            document.body
          )}
      </>
    );
  }

  return null;
}
