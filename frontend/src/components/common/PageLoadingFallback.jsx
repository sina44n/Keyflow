import React from 'react';
import { StickmanLoader } from './StickmanLoader';

/**
 * PageLoadingFallback
 * Elegant, accessible loading indicator displayed during React.lazy() chunk downloads.
 * Powered by KEYFLOW's theme-aware authentic stickman runner animation.
 */
export const PageLoadingFallback = ({ message = 'Loading KEYFLOW...' }) => {
  return (
    <StickmanLoader
      fullScreen
      size="md"
      message={message}
    />
  );
};

export default PageLoadingFallback;
