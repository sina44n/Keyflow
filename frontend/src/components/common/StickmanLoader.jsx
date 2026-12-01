import React from 'react';

/**
 * Poses for the 8-keyframe running/walking cycle.
 * Coordinates mapped to viewBox="40 15 260 145"
 * Ground line sits at Y = 145.
 */
const POSES = [
  // Frame 0 (Stride)
  {
    head: [168, 47, 18],
    torso: [168, 65, 165, 102],
    l_leg: '165,102 150,118 133,140',
    r_leg: '165,102 186,122 203,144',
    l_arm: '168,70 186,83 198,76',
    r_arm: '168,70 148,84 135,96',
    l_fist: [198, 76],
    r_fist: [135, 96],
  },
  // Frame 1
  {
    head: [169, 48, 18],
    torso: [169, 66, 166, 103],
    l_leg: '166,103 152,122 135,137',
    r_leg: '166,103 178,122 194,144',
    l_arm: '169,71 180,87 188,84',
    r_arm: '169,71 152,88 138,101',
    l_fist: [188, 84],
    r_fist: [138, 101],
  },
  // Frame 2 (Passing)
  {
    head: [170, 46, 18],
    torso: [170, 64, 165, 101],
    l_leg: '165,101 162,124 148,139',
    r_leg: '165,101 172,123 180,144',
    l_arm: '170,69 174,88 178,96',
    r_arm: '170,69 158,88 150,101',
    l_fist: [178, 96],
    r_fist: [150, 101],
  },
  // Frame 3 (Lift / Rise)
  {
    head: [167, 43, 18],
    torso: [167, 61, 166, 97],
    l_leg: '166,97 178,114 168,135',
    r_leg: '166,97 162,118 165,140',
    l_arm: '167,66 162,84 160,96',
    r_arm: '167,66 172,82 176,90',
    l_fist: [160, 96],
    r_fist: [176, 90],
  },
  // Frame 4 (Opposite Stride)
  {
    head: [168, 47, 18],
    torso: [168, 65, 165, 102],
    l_leg: '165,102 186,122 203,144',
    r_leg: '165,102 150,118 133,140',
    l_arm: '168,70 148,84 135,96',
    r_arm: '168,70 186,83 198,76',
    l_fist: [135, 96],
    r_fist: [198, 76],
  },
  // Frame 5
  {
    head: [169, 48, 18],
    torso: [169, 66, 166, 103],
    l_leg: '166,103 178,122 194,144',
    r_leg: '166,103 152,122 135,137',
    l_arm: '169,71 152,88 138,101',
    r_arm: '169,71 180,87 188,84',
    l_fist: [138, 101],
    r_fist: [188, 84],
  },
  // Frame 6 (Passing)
  {
    head: [170, 46, 18],
    torso: [170, 64, 165, 101],
    l_leg: '165,101 172,123 180,144',
    r_leg: '165,101 162,124 148,139',
    l_arm: '170,69 158,88 150,101',
    r_arm: '170,69 174,88 178,96',
    l_fist: [150, 101],
    r_fist: [178, 96],
  },
  // Frame 7 (Lift / Rise)
  {
    head: [167, 43, 18],
    torso: [167, 61, 166, 97],
    l_leg: '166,97 162,118 165,140',
    r_leg: '166,97 178,114 168,135',
    l_arm: '167,66 172,82 176,90',
    r_arm: '167,66 162,84 160,96',
    l_fist: [176, 90],
    r_fist: [160, 96],
  },
];

const SIZE_MAP = {
  xs: 'w-[120px] h-[60px]',
  sm: 'w-[160px] h-[80px]',
  md: 'w-[220px] h-[110px]',
  lg: 'w-[280px] h-[140px]',
  xl: 'w-[360px] h-[180px]',
};

/**
 * StickmanLoader
 * ===============
 * Production-ready, theme-aware animated stickman loading component.
 * Reproduces the minimal walking/running motion from the reference video.
 *
 * @param {string} size - 'xs' | 'sm' | 'md' | 'lg' | 'xl' (default: 'md')
 * @param {string} message - User-facing loading message text
 * @param {string} submessage - Optional secondary guidance text
 * @param {boolean} fullScreen - Centers within viewport with full-page height
 * @param {string} color - Optional custom CSS color override
 * @param {string} groundColor - Optional custom ground line color override
 * @param {boolean} showGround - Whether to render horizontal line (default: true)
 * @param {string} className - Additional CSS classes
 */
export const StickmanLoader = ({
  size = 'md',
  message = 'Loading KEYFLOW...',
  submessage,
  fullScreen = false,
  color,
  groundColor,
  showGround = true,
  className = '',
}) => {
  const sizeClasses = SIZE_MAP[size] || SIZE_MAP.md;

  const customStyle = {};
  if (color) customStyle['--stickman-color'] = color;
  if (groundColor) customStyle['--stickman-ground'] = groundColor;

  const content = (
    <div
      role="status"
      aria-live="polite"
      aria-label={message || 'Loading'}
      className={`flex flex-col items-center justify-center text-center select-none ${className}`}
      style={customStyle}
    >
      {/* Stickman & Ground Line ViewBox */}
      <div className={`relative shrink-0 overflow-hidden ${sizeClasses} stickman-loader-wrapper`} aria-hidden="true">
        {/* Static Ground Line */}
        {showGround && (
          <svg
            viewBox="40 15 260 145"
            className="absolute inset-0 w-full h-full pointer-events-none"
          >
            <line
              x1="50"
              y1="145"
              x2="290"
              y2="145"
              className="stickman-ground-line"
            />
          </svg>
        )}

        {/* 8-Frame CSS Animating Poses */}
        {POSES.map((pose, idx) => (
          <svg
            key={idx}
            viewBox="40 15 260 145"
            className={`stickman-anim-frame stickman-sf-${idx} pointer-events-none`}
          >
            {/* Hollow head circle */}
            <circle
              cx={pose.head[0]}
              cy={pose.head[1]}
              r={pose.head[2]}
              strokeWidth="2.8"
            />
            {/* Torso line */}
            <line
              x1={pose.torso[0]}
              y1={pose.torso[1]}
              x2={pose.torso[2]}
              y2={pose.torso[3]}
              strokeWidth="3"
            />
            {/* Legs */}
            <polyline points={pose.l_leg} strokeWidth="3" />
            <polyline points={pose.r_leg} strokeWidth="3" />
            {/* Arms & Hands */}
            <polyline points={pose.l_arm} strokeWidth="2.6" />
            <circle
              cx={pose.l_fist[0]}
              cy={pose.l_fist[1]}
              r="2.8"
              className="stickman-fist-pip"
            />
            <polyline points={pose.r_arm} strokeWidth="2.6" />
            <circle
              cx={pose.r_fist[0]}
              cy={pose.r_fist[1]}
              r="2.8"
              className="stickman-fist-pip"
            />
          </svg>
        ))}
      </div>

      {/* Primary Message */}
      {message && (
        <p className="mt-4 m-0 text-xs leading-4 font-mono font-medium tracking-wide text-[var(--text-muted)] animate-pulse">
          {message}
        </p>
      )}

      {/* Optional Submessage */}
      {submessage && (
        <p className="mt-1 m-0 min-h-[2rem] text-[11px] leading-4 font-mono text-[var(--text-secondary)] opacity-75">
          {submessage}
        </p>
      )}

      {/* Screen Reader Announcement */}
      <span className="sr-only">{message || 'Loading content, please wait...'}</span>
    </div>
  );

  if (fullScreen) {
    return (
      <div className="fixed inset-0 z-40 overflow-y-auto bg-[var(--bg-main)] text-[var(--text-primary)] transition-colors duration-200">
        <div className="min-h-full w-full flex flex-col items-center justify-center p-8">
          {content}
        </div>
      </div>
    );
  }

  return content;
};

export default StickmanLoader;
