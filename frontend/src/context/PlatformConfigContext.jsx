/**
 * KEYFLOW Platform Configuration & Announcements Context
 * ======================================================
 * Manages live public configuration, active system announcements,
 * feature flags, and real-time maintenance mode state.
 */

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { announcementsAPI } from '../utils/api';
import {
  BACKGROUND_POLL_INTERVAL_MS,
  fetchPlatformConfigBundle,
} from '../utils/platformConfigClient';
import { isDocumentHidden } from '../utils/publicApiCache';

export const PlatformConfigContext = createContext(null);

export const usePlatformConfig = () => {
  const context = useContext(PlatformConfigContext);
  if (!context) {
    throw new Error('usePlatformConfig must be used within a PlatformConfigProvider');
  }
  return context;
};

const DEFAULT_CONFIG = {
  maintenance_mode: false,
  maintenance_message: 'KEYFLOW is currently undergoing scheduled optimization. We will be back shortly.',
  registration_enabled: true,
  custom_text_enabled: true,
  competition_enabled: true,
  arcade_enabled: true,
  academy_enabled: true,
  leaderboard_enabled: true,
  guest_typing_enabled: true,
  announcements_enabled: true,
  default_duration: 60,
  allowed_durations: [15, 30, 60, 120, 300],
};

const DISMISSED_KEY = 'keyflow_dismissed_announcements';

const getDismissedAnnouncementIds = () => {
  try {
    const raw = localStorage.getItem(DISMISSED_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const setDismissedAnnouncementIds = (ids) => {
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(ids));
  } catch {}
};

const areValuesEqual = (a, b) => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!areValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, key) || !areValuesEqual(a[key], b[key])) {
      return false;
    }
  }
  return true;
};

export const PlatformConfigProvider = ({ children }) => {
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [announcements, setAnnouncements] = useState([]);
  const [dismissedIds, setDismissedIds] = useState(getDismissedAnnouncementIds);
  const [isLoading, setIsLoading] = useState(true);

  const fetchConfigAndAnnouncements = useCallback(async (reason = 'manual') => {
    try {
      const result = await fetchPlatformConfigBundle({ reason });
      if (!result) return;

      if (result.configData) {
        setConfig((prev) => {
          const next = {
            ...prev,
            ...result.configData,
          };
          return areValuesEqual(prev, next) ? prev : next;
        });
      }

      if (Array.isArray(result.announcementsData)) {
        const nextAnnouncements = result.announcementsData;
        setAnnouncements((prev) =>
          areValuesEqual(prev, nextAnnouncements) ? prev : nextAnnouncements
        );
      }
    } catch (err) {
      console.warn('[KEYFLOW] Failed to refresh platform config:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchConfigAndAnnouncements('init');

    // Re-fetch immediately when explicit local updates are emitted (e.g. Admin saved settings)
    const handleSync = () => fetchConfigAndAnnouncements('event');
    const handleFocus = () => {
      if (isDocumentHidden()) return;
      fetchConfigAndAnnouncements('focus');
    };

    window.addEventListener('keyflow-config-updated', handleSync);
    window.addEventListener('focus', handleFocus);

    // Lightweight background refresh (~5 minutes, skipped while tab is hidden)
    const interval = setInterval(() => {
      if (isDocumentHidden()) return;
      fetchConfigAndAnnouncements('poll');
    }, BACKGROUND_POLL_INTERVAL_MS);

    return () => {
      window.removeEventListener('keyflow-config-updated', handleSync);
      window.removeEventListener('focus', handleFocus);
      clearInterval(interval);
    };
  }, [fetchConfigAndAnnouncements]);

  const refreshConfig = useCallback(
    () => fetchConfigAndAnnouncements('manual'),
    [fetchConfigAndAnnouncements]
  );

  const dismissAnnouncement = useCallback((id) => {
    setDismissedIds((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      setDismissedAnnouncementIds(next);
      return next;
    });
    announcementsAPI.dismiss(id).catch(() => {});
  }, []);

  const activeAnnouncements = useMemo(
    () => announcements.filter((a) => !dismissedIds.includes(a.id)),
    [announcements, dismissedIds]
  );

  const isFeatureEnabled = useCallback(
    (featureName) => {
      if (!config) return true;
      return config[featureName] !== false;
    },
    [config]
  );

  const value = useMemo(
    () => ({
      config,
      activeAnnouncements,
      dismissedIds,
      dismissAnnouncement,
      refreshConfig,
      isMaintenanceMode: Boolean(config?.maintenance_mode),
      maintenanceMessage: config?.maintenance_message || DEFAULT_CONFIG.maintenance_message,
      isFeatureEnabled,
      isLoading,
    }),
    [
      config,
      activeAnnouncements,
      dismissedIds,
      dismissAnnouncement,
      refreshConfig,
      isFeatureEnabled,
      isLoading,
    ]
  );

  return (
    <PlatformConfigContext.Provider value={value}>
      {children}
    </PlatformConfigContext.Provider>
  );
};

