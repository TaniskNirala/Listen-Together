import { LogOut, Moon, Sun } from 'lucide-react';
import type { AuthUser, UserStatusPreference } from '../shared/types';
import type { Theme } from '../hooks/useTheme';
import { PWAInstallButton } from './PWAInstallButton';
import { UserStatusPopover } from './UserStatusPopover';

export type AppView = 'lobby' | 'room' | 'stats' | 'admin';

interface TopBarProps {
  user: AuthUser | null;
  myStatus: UserStatusPreference;
  activeView: AppView;
  activeRoomCode: string | null;
  theme: Theme;
  onToggleTheme: () => void;
  onNavigate: (view: AppView) => void;
  onUpdateStatus: (patch: Partial<UserStatusPreference>) => void;
  onOpenNicknames: () => void;
  onOpenRename: () => void;
  onSignOut: () => void;
}

export function TopBar({
  user,
  myStatus,
  activeView,
  activeRoomCode,
  theme,
  onToggleTheme,
  onNavigate,
  onUpdateStatus,
  onOpenNicknames,
  onOpenRename,
  onSignOut,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur-md dark:border-[#1E2636] dark:bg-[#0B0E14]/90">
      <div
        className={`mx-auto flex h-14 items-center justify-between gap-1.5 px-2.5 sm:gap-8 sm:px-5 ${
          activeView === 'room' ? 'max-w-[1680px]' : 'max-w-7xl'
        }`}
      >
        {/* Zone 1: Single-line brand wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('lobby')}
          className="font-display shrink-0 whitespace-nowrap text-sm font-bold tracking-tight text-slate-900 transition-colors hover:text-orange-600 sm:text-lg dark:text-slate-100 dark:hover:text-orange-400"
        >
          PulseRoom
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        {user ? (
          <nav
            aria-label="Main navigation"
            className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium sm:gap-6 sm:text-sm"
          >
            <button
              type="button"
              onClick={() => onNavigate('lobby')}
              className={`shrink-0 whitespace-nowrap py-1 transition-colors ${
                activeView === 'lobby'
                  ? 'text-orange-600 dark:text-orange-400'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Rooms
            </button>
            {activeRoomCode && (
              <button
                type="button"
                onClick={() => onNavigate('room')}
                className={`shrink-0 whitespace-nowrap py-1 transition-colors ${
                  activeView === 'room'
                    ? 'text-orange-600 dark:text-orange-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <span className="hidden sm:inline">Live </span>Room
              </button>
            )}
            <button
              type="button"
              data-testid="nav-stats-btn"
              onClick={() => onNavigate('stats')}
              className={`shrink-0 whitespace-nowrap py-1 transition-colors ${
                activeView === 'stats'
                  ? 'text-orange-600 dark:text-orange-400'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Stats
            </button>
            {user.role === 'admin' && (
              <button
                type="button"
                onClick={() => onNavigate('admin')}
                className={`shrink-0 whitespace-nowrap py-1 transition-colors ${
                  activeView === 'admin'
                    ? 'text-orange-600 dark:text-orange-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                Admin
              </button>
            )}
          </nav>
        ) : (
          <div />
        )}

        {/* Zone 3: PWA install + Theme switch + Discord-style account/status menu + sign out */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <PWAInstallButton />
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 sm:h-10 sm:w-10 dark:text-slate-400 dark:hover:bg-[#1A202E] dark:hover:text-slate-100"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          {user && (
            <>
              <UserStatusPopover
                user={user}
                status={myStatus}
                onUpdateStatus={onUpdateStatus}
                onOpenNicknames={onOpenNicknames}
                onOpenRename={onOpenRename}
              />

              <button
                type="button"
                onClick={onSignOut}
                aria-label="Sign out"
                title="Sign out"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 sm:h-10 sm:w-10 dark:border-[#242C3D] dark:bg-[#131822] dark:text-slate-300 dark:hover:bg-[#1A202E] dark:hover:text-slate-100"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
