import React from 'react';
import {
  Download,
  CheckCircle2,
  MonitorSmartphone,
  Share,
  PlusSquare,
  Info,
  Loader2,
  Compass,
} from 'lucide-react';
import { usePwaInstall } from '../../hooks/usePwaInstall';
import {
  PWA_INSTALL_STATES,
  getInstallGuidance,
} from '../../utils/pwaInstall';

/**
 * Theme-adaptive PWA installation section embedded within the Install modal & Settings.
 * Displays the authentic Happy Fox (O01) default app icon and truthful, browser-specific
 * installation guidance across Chrome, Edge, Android, iOS/macOS Safari, and unsupported browsers.
 */
export default function InstallAppSettingsSection({
  installStateOverride = null,
  compactHeader = false,
}) {
  const liveInstall = usePwaInstall();
  const state = installStateOverride || liveInstall;

  const {
    installState,
    isStandalone,
    isInstalling,
    capabilities,
    errorMessage,
    promptInstall,
  } = state;

  const guidance = getInstallGuidance(state);

  return (
    <section
      id="install-keyflow-app-section"
      data-testid="install-keyflow-section"
      data-install-state={installState}
      data-guidance-mode={guidance.mode}
      aria-labelledby={compactHeader ? 'install-app-modal-title' : 'install-keyflow-heading'}
      className={compactHeader ? 'space-y-3' : 'space-y-4 animate-in fade-in'}
    >
      {!compactHeader && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
          <div>
            <h3
              id="install-keyflow-heading"
              className="text-sm font-bold font-mono text-[var(--text-primary)]"
            >
              Install KEYFLOW App
            </h3>
            <p className="text-[11px] font-mono text-[var(--text-muted)] mt-0.5 inline-flex items-center gap-1.5">
              <MonitorSmartphone className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" aria-hidden="true" />
              <span>{guidance.platformSummary}</span>
            </p>
          </div>

          <span
            data-testid="install-status-badge"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-mono font-bold self-start sm:self-auto shrink-0"
            style={
              installState === PWA_INSTALL_STATES.INSTALLED
                ? {
                    color: 'var(--ui-success)',
                    backgroundColor: 'color-mix(in srgb, var(--ui-success) 12%, transparent)',
                    borderColor: 'color-mix(in srgb, var(--ui-success) 32%, transparent)',
                  }
                : {
                    color: 'var(--accent)',
                    backgroundColor: 'color-mix(in srgb, var(--accent) 10%, transparent)',
                    borderColor: 'color-mix(in srgb, var(--accent) 26%, transparent)',
                  }
            }
          >
            {installState === PWA_INSTALL_STATES.INSTALLED ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Compass className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{guidance.badge}</span>
          </span>
        </div>
      )}

      {compactHeader && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono text-[var(--text-muted)]">
            Installation Method
          </span>
          <span
            data-testid="install-status-badge"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-mono font-bold shrink-0"
            style={
              installState === PWA_INSTALL_STATES.INSTALLED
                ? {
                    color: 'var(--ui-success)',
                    backgroundColor: 'color-mix(in srgb, var(--ui-success) 12%, transparent)',
                    borderColor: 'color-mix(in srgb, var(--ui-success) 32%, transparent)',
                  }
                : {
                    color: 'var(--accent)',
                    backgroundColor: 'color-mix(in srgb, var(--accent) 10%, transparent)',
                    borderColor: 'color-mix(in srgb, var(--accent) 26%, transparent)',
                  }
            }
          >
            {installState === PWA_INSTALL_STATES.INSTALLED ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Compass className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{guidance.badge}</span>
          </span>
        </div>
      )}

      <div
        className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border)] space-y-4 transition-colors motion-reduce:transition-none"
        aria-live="polite"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div
              className="w-12 h-12 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] flex items-center justify-center shrink-0 shadow-xs overflow-hidden p-1"
              aria-hidden="true"
            >
              <img
                src="/icon-192.png?v=4"
                alt="KEYFLOW Happy Fox application icon"
                width={40}
                height={40}
                className="w-full h-full object-contain select-none"
              />
            </div>

            <div className="space-y-1 min-w-0">
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                Install KEYFLOW on your device for a faster, app-like typing experience. Open it directly from your home screen or desktop.
              </p>

              {installState === PWA_INSTALL_STATES.INSTALLED && (
                <p
                  data-testid="install-state-installed"
                  className="text-xs font-mono font-semibold pt-0.5"
                  style={{ color: 'var(--ui-success)' }}
                >
                  KEYFLOW is installed.{' '}
                  <span className="font-normal text-[var(--text-muted)]">
                    {isStandalone
                      ? 'You are using the standalone app window.'
                      : 'Launch it anytime from your desktop or home screen.'}
                  </span>
                </p>
              )}
            </div>
          </div>

          {installState === PWA_INSTALL_STATES.AVAILABLE && (
            <button
              type="button"
              data-testid="install-keyflow-button"
              onClick={promptInstall}
              disabled={isInstalling}
              aria-busy={isInstalling}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-xs font-mono font-bold transition-all motion-reduce:transition-none disabled:opacity-60 cursor-pointer shrink-0 shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-elevated)]"
            >
              {isInstalling ? (
                <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none shrink-0" aria-hidden="true" />
              ) : (
                <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span>{isInstalling ? 'Installing...' : 'Install KEYFLOW'}</span>
            </button>
          )}
        </div>

        {/* State D: iOS Safari Add to Home Screen Guide */}
        {installState === PWA_INSTALL_STATES.IOS_SAFARI && (
          <div
            data-testid="install-ios-instructions"
            className="p-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-mono font-bold text-[var(--text-primary)]">
                <Share className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" aria-hidden="true" />
                <span>{guidance.heading}</span>
              </div>
              <PlusSquare className="w-4 h-4 text-[var(--text-muted)] shrink-0" aria-hidden="true" />
            </div>

            {capabilities?.isIosNonSafari && (
              <p className="text-[11px] font-mono text-[var(--text-secondary)]">
                {guidance.note}
              </p>
            )}

            <ol className="space-y-1.5 text-xs text-[var(--text-secondary)] list-decimal list-inside font-mono">
              {guidance.steps.map((step) => (
                <li key={step} className="leading-relaxed">
                  {step}
                </li>
              ))}
            </ol>
          </div>
        )}

        {/* State E: Prompt Dismissed -> Calm reassurance + browser menu instructions */}
        {installState === PWA_INSTALL_STATES.DISMISSED && (
          <div
            data-testid="install-state-dismissed"
            className="p-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] space-y-2.5 text-xs text-[var(--text-secondary)]"
          >
            <div className="flex items-start gap-2.5">
              <Info className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-mono font-semibold text-[var(--text-primary)]">
                  {guidance.heading}
                </p>
                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  {guidance.note}
                </p>
              </div>
            </div>

            {guidance.steps.length > 0 && (
              <ol className="space-y-1.5 text-xs text-[var(--text-secondary)] list-decimal list-inside font-mono pl-1">
                {guidance.steps.map((step) => (
                  <li key={step} className="leading-relaxed">
                    {step}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}

        {/* State C: Direct prompt unavailable -> Actionable Browser-Menu Steps or Honest Unsupported Alternative */}
        {installState === PWA_INSTALL_STATES.UNAVAILABLE && (
          <div
            data-testid="install-state-unavailable"
            className="p-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] space-y-2.5 text-xs text-[var(--text-secondary)]"
          >
            <div className="flex items-start gap-2.5">
              <Info className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-mono font-semibold text-[var(--text-primary)]">
                  {guidance.heading}
                </p>
                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  {guidance.note}
                </p>
              </div>
            </div>

            {guidance.steps.length > 0 && (
              <ol className="space-y-1.5 text-xs text-[var(--text-secondary)] list-decimal list-inside font-mono pl-1">
                {guidance.steps.map((step) => (
                  <li key={step} className="leading-relaxed">
                    {step}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}

        {errorMessage && (
          <p role="status" className="text-[11px] font-mono text-rose-400">
            {errorMessage}
          </p>
        )}
      </div>
    </section>
  );
}
