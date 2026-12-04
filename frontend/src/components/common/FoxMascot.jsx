import React, { useState, useEffect } from 'react';
import { getFoxExpressionAsset } from '../../utils/foxMascotAssets';

const SIZE_CLASSES = {
  xs: 'w-8 h-8 rounded-lg',
  sm: 'w-11 h-11 rounded-xl',
  md: 'w-16 h-16 rounded-2xl',
  lg: 'w-20 h-20 rounded-2xl',
};

const DEFAULT_FALLBACK_SRC = '/mascot/fox-01-happy.webp';
const LAUNCHER_FALLBACK_SRC = '/icon-192.png?v=4';

const FoxSilhouetteSvgFallback = ({ label }) => (
  <svg
    viewBox="0 0 64 64"
    role="img"
    aria-label={`KEYFLOW Fox Mascot — ${label}`}
    className="w-4/5 h-4/5 text-[var(--accent)]"
    fill="currentColor"
  >
    <path d="M12 12l12 10c2.5-.8 5.2-1.2 8-1.2s5.5.4 8 1.2l12-10-2 18c2.6 3.8 4 8.2 4 12.6C54 53.5 44.2 58 32 58S10 53.5 10 42.6c0-4.4 1.4-8.8 4-12.6L12 12zm11.5 23.5a3 3 0 100 6 3 3 0 000-6zm17 0a3 3 0 100 6 3 3 0 000-6zM32 45c-2.2 0-4 .9-4 2s1.8 3 4 3 4-1.9 4-3-1.8-2-4-2z" />
  </svg>
);

/**
 * Displays the authentic KEYFLOW purple fox mascot using exact original extracted tiles
 * without stretching, cropping, filtering, or mutating facial artwork.
 * Falls back cleanly: selected asset -> O01 Happy -> /icon-192.png?v=4 -> inline SVG silhouette.
 */
export const FoxMascot = ({
  expression = null,
  size = 'sm',
  showCaption = false,
  className = '',
  titleText = null,
}) => {
  const resolved = typeof expression === 'string' ? getFoxExpressionAsset(expression) : expression || getFoxExpressionAsset('O01');
  const sizeClass = SIZE_CLASSES[size] || SIZE_CLASSES.sm;
  const caption = titleText || resolved.supportiveMessage;

  const primarySrc = resolved.imageSrc || DEFAULT_FALLBACK_SRC;
  const [fallbackStage, setFallbackStage] = useState(0);

  useEffect(() => {
    setFallbackStage(0);
  }, [primarySrc]);

  const activeSrc =
    fallbackStage === 0
      ? primarySrc
      : fallbackStage === 1
      ? DEFAULT_FALLBACK_SRC
      : fallbackStage === 2
      ? LAUNCHER_FALLBACK_SRC
      : null;

  const handleImageError = () => {
    setFallbackStage((stage) => {
      if (stage === 0 && primarySrc === DEFAULT_FALLBACK_SRC) {
        return 2;
      }
      return Math.min(3, stage + 1);
    });
  };

  return (
    <div
      data-testid="fox-mascot"
      data-fox-id={resolved.id}
      data-fox-key={resolved.key}
      data-fox-fallback-stage={fallbackStage}
      className={`inline-flex items-center gap-3 ${className}`}
    >
      <div
        className={`${sizeClass} shrink-0 overflow-hidden bg-[var(--bg-surface)] border border-[var(--border)] shadow-xs transition-transform duration-200 motion-reduce:transition-none flex items-center justify-center`}
      >
        {activeSrc ? (
          <img
            src={activeSrc}
            alt={`KEYFLOW Fox Mascot — ${resolved.label}`}
            loading="eager"
            decoding="async"
            onError={handleImageError}
            className="w-full h-full object-contain select-none pointer-events-none"
          />
        ) : (
          <FoxSilhouetteSvgFallback label={resolved.label} />
        )}
      </div>

      {showCaption && (
        <div className="min-w-0">
          <div className="text-xs font-mono font-bold text-[var(--text-primary)] truncate">
            {resolved.title}
          </div>
          {caption && (
            <p className="text-[11px] text-[var(--text-secondary)] leading-snug line-clamp-2">
              {caption}
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default FoxMascot;
