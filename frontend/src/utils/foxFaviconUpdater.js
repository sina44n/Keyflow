/**
 * KEYFLOW Safe Browser Favicon Updater
 * ====================================
 * Synchronizes existing <link rel="icon"> DOM elements cleanly with the currently
 * selected 21-expression Fox Mascot state without creating duplicate link tags,
 * flickering on rerenders, or mutating PWA manifest icons.
 * NOTE: Updating browser-tab favicons does NOT mutate Windows/Android installed PWA launcher icons.
 */

export const HAPPY_FOX_FAVICON_SRC = '/mascot/favicon/fox-01-happy.png';

const originalLinkAttributes = new WeakMap();
const loadedFaviconHrefs = new Set([HAPPY_FOX_FAVICON_SRC]);
const failedFaviconHrefs = new Set();
let lastAppliedHref = null;
let pendingRequestId = 0;

function getIconLinks(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];
  return Array.from(doc.querySelectorAll('link[rel="icon"]'));
}

function applyHrefToLinks(doc, targetHref) {
  const links = getIconLinks(doc);
  if (links.length === 0) return false;

  const alreadySynced =
    lastAppliedHref === targetHref &&
    links.every(
      (linkEl) =>
        linkEl.getAttribute('href') === targetHref &&
        linkEl.getAttribute('type') !== 'image/svg+xml'
    );
  if (alreadySynced) return false;

  for (const linkEl of links) {
    if (!originalLinkAttributes.has(linkEl)) {
      originalLinkAttributes.set(linkEl, {
        href: linkEl.getAttribute('href'),
        type: linkEl.getAttribute('type'),
      });
    }
    // Keep non-PNG svg override from blocking PNG favicon updates in Chromium/Firefox
    if (linkEl.getAttribute('type') === 'image/svg+xml') {
      linkEl.setAttribute('type', 'image/png');
    }
    linkEl.setAttribute('href', targetHref);
  }

  lastAppliedHref = targetHref;
  return true;
}

export function updateBrowserFavicon(
  expressionState,
  doc = typeof document !== 'undefined' ? document : null,
  options = null
) {
  if (!doc || !expressionState?.faviconSrc) return false;
  const links = getIconLinks(doc);
  if (links.length === 0) return false;

  const requestedHref = expressionState.faviconSrc;
  const resolvedHref = failedFaviconHrefs.has(requestedHref) ? HAPPY_FOX_FAVICON_SRC : requestedHref;

  const reqId = ++pendingRequestId;
  const createImage =
    options?.createImage !== undefined
      ? options.createImage
      : typeof Image !== 'undefined'
      ? () => new Image()
      : null;

  // Synchronous path when asset is happy default, already verified, or running outside image-capable browser DOM
  if (resolvedHref === HAPPY_FOX_FAVICON_SRC || loadedFaviconHrefs.has(resolvedHref) || !createImage) {
    return applyHrefToLinks(doc, resolvedHref);
  }

  const alreadyAtResolved =
    lastAppliedHref === resolvedHref &&
    links.every((linkEl) => linkEl.getAttribute('href') === resolvedHref);
  if (alreadyAtResolved) return false;

  try {
    const probe = createImage();
    if (!probe || typeof probe !== 'object') {
      return applyHrefToLinks(doc, resolvedHref);
    }

    probe.onload = () => {
      loadedFaviconHrefs.add(resolvedHref);
      if (reqId === pendingRequestId) {
        applyHrefToLinks(doc, resolvedHref);
      }
    };
    probe.onerror = () => {
      failedFaviconHrefs.add(resolvedHref);
      if (reqId === pendingRequestId) {
        applyHrefToLinks(doc, HAPPY_FOX_FAVICON_SRC);
      }
    };
    probe.src = resolvedHref;
    return true;
  } catch {
    return applyHrefToLinks(doc, HAPPY_FOX_FAVICON_SRC);
  }
}

export function restoreDefaultFavicon(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return false;
  pendingRequestId += 1;
  const links = getIconLinks(doc);
  let restored = false;

  for (const linkEl of links) {
    const saved = originalLinkAttributes.get(linkEl);
    if (saved) {
      if (saved.href) linkEl.setAttribute('href', saved.href);
      if (saved.type) linkEl.setAttribute('type', saved.type);
      restored = true;
    }
  }
  lastAppliedHref = null;
  return restored;
}

export function resetFaviconTrackerForTests() {
  lastAppliedHref = null;
  pendingRequestId = 0;
  loadedFaviconHrefs.clear();
  loadedFaviconHrefs.add(HAPPY_FOX_FAVICON_SRC);
  failedFaviconHrefs.clear();
}
