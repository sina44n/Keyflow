import { useEffect, useCallback, useSyncExternalStore } from 'react';
import {
  initPwaInstall,
  subscribePwaInstall,
  getPwaInstallSnapshot,
  getPwaInstallServerSnapshot,
  triggerPwaInstall,
} from '../utils/pwaInstall';

/**
 * Subscribe to the singleton PWA installation controller without creating
 * duplicate event listeners or redundant service-worker registrations.
 */
export function usePwaInstall() {
  useEffect(() => {
    initPwaInstall();
  }, []);

  const snapshot = useSyncExternalStore(
    subscribePwaInstall,
    getPwaInstallSnapshot,
    getPwaInstallServerSnapshot
  );

  const promptInstall = useCallback(() => triggerPwaInstall(), []);

  return {
    ...snapshot,
    promptInstall,
  };
}
