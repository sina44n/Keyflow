import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useFoxMascot } from '../../context/FoxMascotReactContext';
import { FoxMascot } from './FoxMascot';

const BANNER_ELIGIBLE_IDS = new Set(['O12', 'O10', 'N02', 'O04', 'O06', 'O07', 'O02']);

/**
 * Non-intrusive companion prompt displayed only when an account has a meaningful
 * return/inactivity greeting, streak-loss encouragement, or completed goal celebration
 * outside an active typing sprint. Preserves homepage layout and zero clutter.
 */
export const FoxMascotWelcomeBanner = () => {
  const { mascotState, activeSession, dismissTransient } = useFoxMascot();
  const location = useLocation();
  const navigate = useNavigate();

  const isAuthOrAdmin =
    location.pathname.startsWith('/admin') ||
    location.pathname.startsWith('/login') ||
    location.pathname.startsWith('/register') ||
    location.pathname.startsWith('/sso-callback');

  const isTypingActive = Boolean(activeSession?.isActive || activeSession?.isRunning);

  if (isAuthOrAdmin || isTypingActive || !mascotState || !BANNER_ELIGIBLE_IDS.has(mascotState.id)) {
    return null;
  }

  return (
    <aside
      data-testid="fox-mascot-companion-banner"
      data-fox-id={mascotState.id}
      aria-live="polite"
      className="fixed bottom-4 right-4 z-40 max-w-sm rounded-2xl bg-[var(--bg-surface)]/95 backdrop-blur-md border border-[var(--border)] shadow-xl p-3 flex items-center gap-3 motion-reduce:transition-none"
    >
      <FoxMascot expression={mascotState} size="sm" />

      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-xs font-mono font-bold text-[var(--text-primary)] truncate">
          {mascotState.title}
        </div>
        <p className="text-[11px] text-[var(--text-secondary)] leading-snug line-clamp-2">
          {mascotState.message}
        </p>
        {location.pathname !== '/workstation' && location.pathname !== '/academy' && (
          <button
            type="button"
            onClick={() => {
              dismissTransient();
              navigate('/workstation');
            }}
            className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-[var(--accent)] hover:underline cursor-pointer mt-0.5"
          >
            <span>Quick Practice</span>
            <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12h14" />
              <path d="m12 5 7 7-7 7" />
            </svg>
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={dismissTransient}
        aria-label="Dismiss fox companion message"
        className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer shrink-0"
      >
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
    </aside>
  );
};

export default FoxMascotWelcomeBanner;
