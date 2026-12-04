import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { MonitorSmartphone, X } from 'lucide-react';
import InstallAppSettingsSection from './InstallAppSettingsSection';
import { usePwaInstall } from '../../hooks/usePwaInstall';
import { getInstallGuidance } from '../../utils/pwaInstall';

/**
 * Focused portal modal launched directly from the top-level Navbar profile menu
 * when native installation requires browser-specific guidance, iOS Safari steps, or status.
 */
export default function InstallAppModal({ isOpen, onClose }) {
  const pwaState = usePwaInstall();
  const guidance = getInstallGuidance(pwaState);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const modalNode = (
    <div
      data-testid="install-app-modal-backdrop"
      className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200 motion-reduce:animate-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="install-app-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid="install-app-modal"
        className="relative w-full max-w-lg max-h-[90vh] flex flex-col rounded-3xl bg-[var(--bg-surface)] border border-[var(--border)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-[var(--border)] bg-[var(--bg-elevated)]/40">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] flex items-center justify-center shrink-0 overflow-hidden p-0.5 shadow-xs">
              <img
                src="/icon-192.png?v=4"
                alt="KEYFLOW Happy Fox icon"
                width={36}
                height={36}
                className="w-full h-full object-contain select-none"
              />
            </div>
            <div className="min-w-0">
              <h2
                id="install-app-modal-title"
                className="text-sm sm:text-base font-bold font-mono text-[var(--text-primary)] truncate"
              >
                Install KEYFLOW App
              </h2>
              <p className="text-[11px] font-mono text-[var(--text-muted)] inline-flex items-center gap-1.5 mt-0.5 max-w-full truncate">
                <MonitorSmartphone className="w-3 h-3 text-[var(--accent)] shrink-0" aria-hidden="true" />
                <span className="truncate">{guidance.platformSummary}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Install KEYFLOW App modal"
            className="p-1.5 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          <InstallAppSettingsSection compactHeader={true} />
        </div>

        <div className="px-5 sm:px-6 py-3.5 border-t border-[var(--border)] bg-[var(--bg-elevated)]/25 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border)] text-xs font-mono font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--accent)] transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
}
