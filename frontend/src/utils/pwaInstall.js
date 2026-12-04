/**
 * KEYFLOW PWA Installation Manager
 * ================================
 * Captures and coordinates browser PWA install capabilities without duplicate
 * listeners, polling loops, or unsafe caching.
 */

export const PWA_INSTALL_STATES = Object.freeze({
  AVAILABLE: 'available',
  INSTALLED: 'installed',
  UNAVAILABLE: 'unavailable',
  IOS_SAFARI: 'ios_safari',
  DISMISSED: 'dismissed',
});

const STANDALONE_MEDIA_QUERIES = [
  '(display-mode: standalone)',
  '(display-mode: minimal-ui)',
  '(display-mode: fullscreen)',
  '(display-mode: window-controls-overlay)',
];

const SERVER_CAPABILITIES = Object.freeze({
  isIos: false,
  isAndroid: false,
  isDesktop: true,
  isSafari: false,
  isMacOsSafari: false,
  isIosNonSafari: false,
  isEdge: false,
  isChrome: false,
  isSamsungInternet: false,
  isFirefox: false,
  isChromiumFamily: false,
  browserFamily: 'other',
  supportsBeforeInstallPrompt: false,
  hasServiceWorkerSupport: false,
  isSecureContext: true,
});

const SERVER_SNAPSHOT = Object.freeze({
  installState: PWA_INSTALL_STATES.UNAVAILABLE,
  isInstalled: false,
  isStandalone: false,
  isInstalledThisSession: false,
  canPromptInstall: false,
  isInstalling: false,
  promptOutcome: null,
  errorMessage: null,
  capabilities: SERVER_CAPABILITIES,
});

/**
 * Checks whether the current runtime is launched as an installed standalone PWA.
 */
export function isStandaloneDisplayMode(win, nav, doc) {
  const safeWin = win ?? (typeof window !== 'undefined' ? window : null);
  const safeNav = nav ?? (typeof navigator !== 'undefined' ? navigator : null);
  const safeDoc = doc ?? (typeof document !== 'undefined' ? document : null);

  if (safeWin && typeof safeWin.matchMedia === 'function') {
    for (const query of STANDALONE_MEDIA_QUERIES) {
      try {
        if (safeWin.matchMedia(query)?.matches === true) {
          return true;
        }
      } catch {
        // Ignore malformed or unsupported media query runtimes
      }
    }
  }

  if (safeNav && safeNav.standalone === true) {
    return true;
  }

  if (safeDoc && typeof safeDoc.referrer === 'string' && safeDoc.referrer.startsWith('android-app://')) {
    return true;
  }

  return false;
}

/**
 * Inspects runtime browser capabilities for installation routing.
 * Prefers feature capability detection over brittle OS assumptions.
 */
export function detectInstallCapabilities(win, nav) {
  const safeWin = win ?? (typeof window !== 'undefined' ? window : null);
  const safeNav = nav ?? (typeof navigator !== 'undefined' ? navigator : null);

  if (!safeWin && !safeNav) {
    return SERVER_CAPABILITIES;
  }

  const ua = String(safeNav?.userAgent || '');
  const maxTouchPoints = Number(safeNav?.maxTouchPoints || 0);

  const isIos =
    /iphone|ipad|ipod/i.test(ua) ||
    (/macintosh/i.test(ua) && maxTouchPoints > 1);
  const isAndroid = /android/i.test(ua);
  const isEdge = /edg(?:a|ios|e)?\//i.test(ua) || /\bedg\b/i.test(ua);
  const isOpera = /opr\/|opera/i.test(ua);
  const isSamsungInternet = /samsungbrowser/i.test(ua);
  const isFirefox = /firefox|fxios/i.test(ua) && !/seamonkey/i.test(ua);
  const isSafari =
    /safari/i.test(ua) &&
    !/crios|fxios|edgios|chrome|chromium|android|edg|opr|opera/i.test(ua);
  const isChrome =
    /chrome|crios|chromium/i.test(ua) &&
    !isEdge &&
    !isOpera &&
    !isSamsungInternet;
  const isMacOsSafari = !isIos && /macintosh/i.test(ua) && isSafari;
  const isIosNonSafari = isIos && !isSafari;
  const isDesktop = !isIos && !isAndroid && !/mobile|tablet/i.test(ua);

  const supportsBeforeInstallPrompt = Boolean(
    safeWin &&
      ('onbeforeinstallprompt' in safeWin || typeof safeWin.BeforeInstallPromptEvent !== 'undefined')
  );
  const isChromiumFamily =
    supportsBeforeInstallPrompt ||
    Boolean(safeWin?.chrome) ||
    /chrome|crios|chromium|edg|opr|samsungbrowser/i.test(ua);

  let browserFamily = 'other';
  if (isEdge) browserFamily = 'edge';
  else if (isChrome) browserFamily = 'chrome';
  else if (isSafari) browserFamily = 'safari';
  else if (isFirefox) browserFamily = 'firefox';
  else if (isSamsungInternet) browserFamily = 'samsung';

  const hasServiceWorkerSupport = Boolean(
    safeNav &&
      'serviceWorker' in safeNav &&
      safeNav.serviceWorker &&
      typeof safeNav.serviceWorker.register === 'function'
  );

  const isSecureContext = safeWin ? safeWin.isSecureContext !== false : true;

  return Object.freeze({
    isIos,
    isAndroid,
    isDesktop,
    isSafari,
    isMacOsSafari,
    isIosNonSafari,
    isEdge,
    isChrome,
    isSamsungInternet,
    isFirefox,
    isChromiumFamily,
    browserFamily,
    supportsBeforeInstallPrompt,
    hasServiceWorkerSupport,
    isSecureContext,
  });
}

const IOS_SAFARI_STEPS = Object.freeze([
  'Open KEYFLOW in Safari.',
  "Tap the browser's Share button.",
  'Select "Add to Home Screen".',
  'Confirm by tapping "Add".',
]);

function getBrowserMenuSteps(capabilities) {
  if (!capabilities) {
    return [
      'Open KEYFLOW in Google Chrome or Microsoft Edge on Desktop or Android, or Safari on iPhone/iPad.',
    ];
  }
  if (capabilities.isEdge && !capabilities.isAndroid && !capabilities.isIos) {
    return [
      'Click the App available icon in the right side of the Microsoft Edge address bar, or open ··· (Settings and more).',
      'Select Apps → Install this site as an app (or Install KEYFLOW).',
      'Confirm by clicking Install to launch KEYFLOW with its Fox app icon.',
    ];
  }
  if (capabilities.isChrome && !capabilities.isAndroid && !capabilities.isIos) {
    return [
      'Look for the Install KEYFLOW icon on the right side of the Chrome address bar.',
      'Or open the Chrome menu (⋮) → Cast, save, and share → Install page as app…',
      'Confirm by clicking Install to add KEYFLOW to your desktop or dock.',
    ];
  }
  if (capabilities.isAndroid && (capabilities.isChromiumFamily || capabilities.isSamsungInternet)) {
    return [
      'Open your Android browser menu (⋮ or ···).',
      'Tap Install app or Add to Home screen.',
      'Confirm by tapping Install to add KEYFLOW to your Home screen.',
    ];
  }
  if (capabilities.isMacOsSafari) {
    return [
      'Open File in the top macOS Safari menu bar.',
      'Select Add to Dock…',
      'Click Add to pin KEYFLOW cleanly to your Dock.',
    ];
  }
  if (capabilities.isChromiumFamily) {
    return [
      'Check the address bar for an Install icon.',
      'Or open your browser menu and select Apps / Save and share → Install KEYFLOW.',
    ];
  }
  return [];
}

/**
 * Returns truthful, browser-specific installation guidance distinguishing direct prompts,
 * browser-menu workflows, iOS Add to Home Screen, already-installed mode, and unsupported browsers.
 */
export function getInstallGuidance(snapshot) {
  const state = snapshot || SERVER_SNAPSHOT;
  const caps = state.capabilities || SERVER_CAPABILITIES;
  const installState = state.installState || PWA_INSTALL_STATES.UNAVAILABLE;

  if (installState === PWA_INSTALL_STATES.INSTALLED) {
    return {
      mode: 'installed',
      badge: state.isStandalone ? 'Running Standalone' : 'Installed',
      platformSummary: 'Installed standalone app experience active',
      heading: 'KEYFLOW is installed.',
      steps: [],
      note: state.isStandalone
        ? 'You are using the standalone app window.'
        : 'Launch KEYFLOW anytime from your desktop or home screen.',
    };
  }

  if (installState === PWA_INSTALL_STATES.AVAILABLE && state.canPromptInstall) {
    let platformSummary = 'Direct one-click browser installation ready';
    if (caps.isEdge && !caps.isAndroid) {
      platformSummary = 'Microsoft Edge • Direct one-click installation ready';
    } else if (caps.isChrome && !caps.isAndroid) {
      platformSummary = 'Google Chrome • Direct one-click installation ready';
    } else if (caps.isAndroid) {
      platformSummary = 'Android browser • Direct one-click installation ready';
    }
    return {
      mode: 'direct_prompt',
      badge: 'Direct Install Ready',
      platformSummary,
      heading: 'Click Install KEYFLOW to launch the browser confirmation prompt.',
      steps: [],
      note: 'After confirming, KEYFLOW opens cleanly as a standalone app with its Fox icon.',
    };
  }

  if (installState === PWA_INSTALL_STATES.IOS_SAFARI) {
    return {
      mode: 'ios_safari',
      badge: 'iOS Add to Home Screen',
      platformSummary: caps.isIosNonSafari
        ? 'iOS installation requires Safari Share → Add to Home Screen'
        : 'iPhone & iPad • Safari Add to Home Screen',
      heading: caps.isIosNonSafari
        ? 'Open KEYFLOW in Safari to add to Home Screen'
        : 'Add KEYFLOW to your iPhone or iPad Home Screen',
      steps: IOS_SAFARI_STEPS,
      note: caps.isIosNonSafari
        ? 'Direct browser install prompts are unavailable on iOS. Open this page in Safari to add KEYFLOW to your Home Screen.'
        : 'Apple Safari uses the Share → Add to Home Screen workflow instead of a popup install prompt.',
    };
  }

  if (!caps.isSecureContext) {
    return {
      mode: 'unsupported',
      badge: 'HTTPS Required',
      platformSummary: 'App installation requires a secure HTTPS origin',
      heading: 'App installation is unavailable on unencrypted HTTP pages',
      steps: [
        'Open KEYFLOW over HTTPS (or localhost during local testing) to enable installation.',
      ],
      note: 'Browsers restrict standalone app installation when loaded over an insecure connection.',
    };
  }

  const menuSteps = getBrowserMenuSteps(caps);
  const canUseBrowserMenu = menuSteps.length > 0;

  if (installState === PWA_INSTALL_STATES.DISMISSED) {
    let platformSummary = 'Browser-menu installation remains available';
    if (caps.isEdge && !caps.isAndroid) {
      platformSummary = 'Microsoft Edge Desktop • Install via address bar or Apps menu';
    } else if (caps.isChrome && !caps.isAndroid) {
      platformSummary = 'Google Chrome Desktop • Install via address bar or menu';
    } else if (caps.isAndroid) {
      platformSummary = 'Android browser • Install via Add to Home screen / Install app';
    }
    return {
      mode: 'dismissed',
      badge: 'Prompt Dismissed',
      platformSummary,
      heading: 'Direct browser prompt was dismissed',
      steps: menuSteps,
      note: 'You can still install KEYFLOW anytime using the browser menu steps below, or retry direct installation once the browser re-offers it.',
    };
  }

  if (canUseBrowserMenu) {
    if (caps.isEdge && !caps.isAndroid) {
      return {
        mode: 'browser_menu',
        badge: 'Edge Menu Install',
        platformSummary: 'Microsoft Edge Desktop • Install via address bar or Apps menu',
        heading: 'Install KEYFLOW using Microsoft Edge',
        steps: menuSteps,
        note: 'Edge supports menu installation directly even when the one-click popup prompt is not active.',
      };
    }
    if (caps.isChrome && !caps.isAndroid) {
      return {
        mode: 'browser_menu',
        badge: 'Chrome Menu Install',
        platformSummary: 'Google Chrome Desktop • Install via address bar or browser menu',
        heading: 'Install KEYFLOW using Google Chrome',
        steps: menuSteps,
        note: 'Chrome handles direct or menu installation depending on engagement or prior prompt dismissal. If already installed, open Chrome menu → Cast, save, and share → Open in KEYFLOW.',
      };
    }
    if (caps.isAndroid) {
      return {
        mode: 'browser_menu',
        badge: 'Android Menu Install',
        platformSummary: 'Android Browser • Add to Home screen / Install app',
        heading: 'Install KEYFLOW on Android',
        steps: menuSteps,
        note: 'If your browser does not show the one-click prompt, install directly from the browser menu above.',
      };
    }
    if (caps.isMacOsSafari) {
      return {
        mode: 'browser_menu',
        badge: 'macOS Add to Dock',
        platformSummary: 'macOS Safari • Install via File → Add to Dock',
        heading: 'Add KEYFLOW to your Mac Dock',
        steps: menuSteps,
        note: 'macOS Safari installs web apps directly from the File menu rather than a popup button.',
      };
    }
    return {
      mode: 'browser_menu',
      badge: 'Browser Menu Install',
      platformSummary: 'Chromium Desktop • Install via address bar or browser menu',
      heading: 'Install KEYFLOW via your browser menu',
      steps: menuSteps,
      note: 'Look for the address-bar install button or browser Apps / Save and share menu when available.',
    };
  }

  return {
    mode: 'unsupported',
    badge: 'Unsupported Browser',
    platformSummary: 'Install supported via Chrome, Edge, or Safari — not this browser',
    heading: caps.isFirefox
      ? 'Mozilla Firefox on desktop does not support standalone app installation'
      : 'This browser does not support standalone app installation',
    steps: [
      'Open KEYFLOW in Google Chrome or Microsoft Edge on Windows, macOS, Linux, or Android to install.',
      'On iPhone, iPad, or Mac, open KEYFLOW in Safari to use Add to Home Screen or Add to Dock.',
    ],
    note: 'Direct browser popup prompts and standalone installation depend on browser support. KEYFLOW continues working normally right here in your browser tab.',
  };
}

/**
 * Resolves the UI installation state deterministically.
 */
export function deriveInstallState({ isInstalled, canPromptInstall, promptOutcome, capabilities }) {
  if (isInstalled) {
    return PWA_INSTALL_STATES.INSTALLED;
  }
  if (canPromptInstall) {
    return PWA_INSTALL_STATES.AVAILABLE;
  }
  if (promptOutcome === 'dismissed') {
    return PWA_INSTALL_STATES.DISMISSED;
  }
  if (capabilities?.isIos) {
    return PWA_INSTALL_STATES.IOS_SAFARI;
  }
  return PWA_INSTALL_STATES.UNAVAILABLE;
}

function attachMediaListener(mediaQueryList, handler) {
  if (!mediaQueryList) return () => {};
  if (typeof mediaQueryList.addEventListener === 'function') {
    mediaQueryList.addEventListener('change', handler);
    return () => mediaQueryList.removeEventListener?.('change', handler);
  }
  if (typeof mediaQueryList.addListener === 'function') {
    mediaQueryList.addListener(handler);
    return () => mediaQueryList.removeListener?.(handler);
  }
  return () => {};
}

/**
 * Factory creating an isolated PWA installation controller.
 * Exported directly so tests can inject mock window/navigator/document targets.
 */
export function createPwaInstallController({ win, nav, doc, swUrl = '/sw.js', swScope = '/' } = {}) {
  let deferredPrompt = null;
  let initialized = false;
  let isInstalling = false;
  let isInstalledSession = false;
  let promptOutcome = null;
  let errorMessage = null;
  let swRegistrationPromise = null;
  let cachedSnapshot = null;

  const subscribers = new Set();
  const cleanupHandlers = [];

  const getRuntime = () => ({
    win: win ?? (typeof window !== 'undefined' ? window : null),
    nav: nav ?? (typeof navigator !== 'undefined' ? navigator : null),
    doc: doc ?? (typeof document !== 'undefined' ? document : null),
  });

  const computeSnapshot = () => {
    const rt = getRuntime();
    if (!rt.win && !rt.nav) {
      return SERVER_SNAPSHOT;
    }

    const capabilities = detectInstallCapabilities(rt.win, rt.nav);
    const isStandalone = isStandaloneDisplayMode(rt.win, rt.nav, rt.doc);
    const isInstalled = isStandalone || isInstalledSession;
    const canPromptInstall = Boolean(deferredPrompt) && !isInstalled;
    const installState = deriveInstallState({
      isInstalled,
      canPromptInstall,
      promptOutcome,
      capabilities,
    });

    const capabilitiesUnchanged =
      cachedSnapshot &&
      Object.keys(capabilities).every(
        (key) => cachedSnapshot.capabilities[key] === capabilities[key]
      );

    if (
      cachedSnapshot &&
      cachedSnapshot.installState === installState &&
      cachedSnapshot.isInstalled === isInstalled &&
      cachedSnapshot.isStandalone === isStandalone &&
      cachedSnapshot.isInstalledThisSession === isInstalledSession &&
      cachedSnapshot.canPromptInstall === canPromptInstall &&
      cachedSnapshot.isInstalling === isInstalling &&
      cachedSnapshot.promptOutcome === promptOutcome &&
      cachedSnapshot.errorMessage === errorMessage &&
      capabilitiesUnchanged
    ) {
      return cachedSnapshot;
    }

    cachedSnapshot = Object.freeze({
      installState,
      isInstalled,
      isStandalone,
      isInstalledThisSession: isInstalledSession,
      canPromptInstall,
      isInstalling,
      promptOutcome,
      errorMessage,
      capabilities,
    });
    return cachedSnapshot;
  };

  const notifySubscribers = () => {
    computeSnapshot();
    subscribers.forEach((listener) => {
      try {
        listener();
      } catch {
        // Isolate subscriber errors from controller loop
      }
    });
  };

  const registerServiceWorker = async () => {
    const rt = getRuntime();
    const capabilities = detectInstallCapabilities(rt.win, rt.nav);
    if (!capabilities.hasServiceWorkerSupport || !capabilities.isSecureContext) {
      return null;
    }
    if (swRegistrationPromise) {
      return swRegistrationPromise;
    }

    swRegistrationPromise = (async () => {
      try {
        const sw = rt.nav.serviceWorker;
        if (typeof sw.getRegistration === 'function') {
          const existing = await sw.getRegistration(swScope);
          const existingUrl =
            existing?.active?.scriptURL ||
            existing?.installing?.scriptURL ||
            existing?.waiting?.scriptURL ||
            '';
          if (existing && (!swUrl || existingUrl.endsWith(swUrl))) {
            return existing;
          }
        }
        return await sw.register(swUrl, { scope: swScope, updateViaCache: 'none' });
      } catch {
        return null;
      }
    })();

    return swRegistrationPromise;
  };

  const handleBeforeInstallPrompt = (event) => {
    event?.preventDefault?.();
    deferredPrompt = event || null;
    isInstalledSession = false;
    promptOutcome = null;
    errorMessage = null;
    notifySubscribers();
  };

  const handleAppInstalled = () => {
    deferredPrompt = null;
    isInstalling = false;
    isInstalledSession = true;
    promptOutcome = 'accepted';
    errorMessage = null;
    notifySubscribers();
  };

  const handleDisplayModeChange = () => {
    notifySubscribers();
  };

  const init = ({ registerWorker = true } = {}) => {
    const rt = getRuntime();
    if (!rt.win) return false;
    if (initialized) {
      if (!deferredPrompt && rt.win.__KEYFLOW_DEFERRED_PWA_PROMPT__) {
        deferredPrompt = rt.win.__KEYFLOW_DEFERRED_PWA_PROMPT__;
        rt.win.__KEYFLOW_DEFERRED_PWA_PROMPT__ = null;
        notifySubscribers();
      }
      return false;
    }
    initialized = true;

    if (!deferredPrompt && rt.win.__KEYFLOW_DEFERRED_PWA_PROMPT__) {
      deferredPrompt = rt.win.__KEYFLOW_DEFERRED_PWA_PROMPT__;
      rt.win.__KEYFLOW_DEFERRED_PWA_PROMPT__ = null;
    }

    if (typeof rt.win.addEventListener === 'function') {
      rt.win.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      rt.win.addEventListener('appinstalled', handleAppInstalled);
      cleanupHandlers.push(() => {
        rt.win.removeEventListener?.('beforeinstallprompt', handleBeforeInstallPrompt);
        rt.win.removeEventListener?.('appinstalled', handleAppInstalled);
      });
    }

    if (typeof rt.win.matchMedia === 'function') {
      STANDALONE_MEDIA_QUERIES.forEach((query) => {
        try {
          const mql = rt.win.matchMedia(query);
          cleanupHandlers.push(attachMediaListener(mql, handleDisplayModeChange));
        } catch {
          // Ignore unsupported query
        }
      });
    }

    if (registerWorker) {
      void registerServiceWorker();
    }

    notifySubscribers();
    return true;
  };

  const triggerInstall = async () => {
    const rt = getRuntime();
    if (!deferredPrompt && rt.win?.__KEYFLOW_DEFERRED_PWA_PROMPT__) {
      deferredPrompt = rt.win.__KEYFLOW_DEFERRED_PWA_PROMPT__;
      rt.win.__KEYFLOW_DEFERRED_PWA_PROMPT__ = null;
      notifySubscribers();
    }
    const snapshot = computeSnapshot();
    if (snapshot.isInstalled) {
      return { outcome: 'accepted', alreadyInstalled: true };
    }
    if (isInstalling) {
      return { outcome: 'busy' };
    }
    if (!deferredPrompt || typeof deferredPrompt.prompt !== 'function') {
      return { outcome: 'unavailable' };
    }

    const promptEvent = deferredPrompt;
    isInstalling = true;
    errorMessage = null;
    notifySubscribers();

    try {
      await promptEvent.prompt();
      const choiceResult = await promptEvent.userChoice;
      const outcome = choiceResult?.outcome === 'accepted' ? 'accepted' : 'dismissed';

      // Clear prompt reference only once browser finishes resolving the invocation
      if (deferredPrompt === promptEvent) {
        deferredPrompt = null;
      }

      if (outcome === 'accepted') {
        promptOutcome = 'accepted';
        isInstalledSession = true;
      } else {
        promptOutcome = 'dismissed';
        isInstalledSession = false;
      }

      return { outcome };
    } catch (err) {
      if (deferredPrompt === promptEvent) {
        deferredPrompt = null;
      }
      errorMessage = err?.message || 'Unable to launch browser installation prompt.';
      return { outcome: 'error', error: errorMessage };
    } finally {
      isInstalling = false;
      notifySubscribers();
    }
  };

  const subscribe = (listener) => {
    if (typeof listener !== 'function') {
      return () => {};
    }
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
    };
  };

  const destroy = () => {
    while (cleanupHandlers.length > 0) {
      const fn = cleanupHandlers.pop();
      try {
        fn?.();
      } catch {
        // Ignore teardown issues
      }
    }
    subscribers.clear();
    deferredPrompt = null;
    initialized = false;
    isInstalling = false;
    isInstalledSession = false;
    promptOutcome = null;
    errorMessage = null;
    swRegistrationPromise = null;
    cachedSnapshot = null;
  };

  return {
    init,
    destroy,
    getSnapshot: computeSnapshot,
    getServerSnapshot: () => SERVER_SNAPSHOT,
    subscribe,
    triggerInstall,
    registerServiceWorker,
    isInitialized: () => initialized,
  };
}

const defaultController = createPwaInstallController();

export const initPwaInstall = (options) => defaultController.init(options);
export const destroyPwaInstall = () => defaultController.destroy();
export const getPwaInstallSnapshot = () => defaultController.getSnapshot();
export const getPwaInstallServerSnapshot = () => defaultController.getServerSnapshot();
export const subscribePwaInstall = (listener) => defaultController.subscribe(listener);
export const triggerPwaInstall = () => defaultController.triggerInstall();
export const registerPwaServiceWorker = () => defaultController.registerServiceWorker();
