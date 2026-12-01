/**
 * KEYFLOW Global Game Performance System — Arcade Game Loading Screen
 * ===================================================================
 * Smooth, non-blocking Suspense fallback displayed while lazily loading
 * an arcade game's isolated bundle and rendering engine.
 */

import React, { useState, useEffect } from 'react';
import { ArrowLeft } from 'lucide-react';
import { StickmanLoader } from '../../common/StickmanLoader';

export const ArcadeGameLoadingScreen = ({ onCancel = null, gameTitle = 'Arcade Arena' }) => {
  const [stageIndex, setStageIndex] = useState(0);

  const stages = [
    'Initializing isolated game runtime...',
    'Loading audio synthesizer & sound cues...',
    'Calibrating rendering pipeline...',
    'Readying keyboard input engine...',
  ];

  useEffect(() => {
    const timer = setInterval(() => {
      setStageIndex((prev) => (prev < stages.length - 1 ? prev + 1 : prev));
    }, 250);
    return () => clearInterval(timer);
  }, []);

  return (
    <div
      className="min-h-[480px] w-full flex flex-col items-center justify-center p-8 bg-[var(--bg-elevated)] border border-[var(--border)] rounded-2xl shadow-xl text-center space-y-6"
      role="status"
      aria-live="polite"
    >
      <StickmanLoader
        size="md"
        message={`Preparing ${gameTitle}`}
        submessage={stages[stageIndex]}
      />

      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border)] text-xs font-mono text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-main)] transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Return to Arcade Hub</span>
        </button>
      )}
    </div>
  );
};
