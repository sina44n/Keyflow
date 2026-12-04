/**
 * KEYFLOW — Theme-Adaptive Landing Hero & Light Mechanical Keyboard Palette
 * =========================================================================
 * Derives balanced, WCAG-legible colors across all 16 KEYFLOW dark and light
 * studio themes while guaranteeing the homepage keyboard remains light, crisp,
 * and tactile with zero dark-box regressions.
 */

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

export function hexToRgb(hex) {
  const cleaned = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned[0] + cleaned[0], 16),
      g: parseInt(cleaned[1] + cleaned[1], 16),
      b: parseInt(cleaned[2] + cleaned[2], 16),
    };
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned.slice(0, 2), 16),
      g: parseInt(cleaned.slice(2, 4), 16),
      b: parseInt(cleaned.slice(4, 6), 16),
    };
  }
  return { r: 99, g: 102, b: 241 };
}

export function rgbToHex({ r, g, b }) {
  const toHex = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function rgbToHsl({ r, g, b }) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) {
    return { h: 0, s: 0, l };
  }

  const s = delta / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === rn) h = ((gn - bn) / delta) % 6;
  else if (max === gn) h = (bn - rn) / delta + 2;
  else h = (rn - gn) / delta + 4;

  h = (h * 60 + 360) % 360;
  return { h, s, l };
}

export function hslToRgb({ h, s, l }) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rp = 0;
  let gp = 0;
  let bp = 0;

  if (h < 60) [rp, gp, bp] = [c, x, 0];
  else if (h < 120) [rp, gp, bp] = [x, c, 0];
  else if (h < 180) [rp, gp, bp] = [0, c, x];
  else if (h < 240) [rp, gp, bp] = [0, x, c];
  else if (h < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];

  return {
    r: (rp + m) * 255,
    g: (gp + m) * 255,
    b: (bp + m) * 255,
  };
}

export function hslToHex(h, s, l) {
  return rgbToHex(hslToRgb({ h: ((h % 360) + 360) % 360, s: clamp(s, 0, 1), l: clamp(l, 0, 1) }));
}

export function hexToRgba(hex, alpha = 1) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1)})`;
}

export function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const [bright, dark] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (bright + 0.05) / (dark + 0.05);
}

function pickBestInk(bgHex, darkInk = '#17152B', lightInk = '#FFFFFF') {
  return contrastRatio(bgHex, lightInk) >= 4.2 ? lightInk : darkInk;
}

/**
 * Ensures any accent color on white/light UI cards stays vivid yet crisp (contrast >= 4.5:1 on white).
 */
function tuneAccentForLightUi(h, s, l, isNeutral) {
  if (isNeutral) {
    return hslToHex(222, 0.16, 0.36);
  }
  let targetL = clamp(l, 0.38, 0.56);
  const targetS = clamp(s, 0.55, 0.88);
  let candidate = hslToHex(h, targetS, targetL);
  while (contrastRatio(candidate, '#FFFFFF') < 4.5 && targetL > 0.26) {
    targetL -= 0.03;
    candidate = hslToHex(h, targetS, targetL);
  }
  return candidate;
}

/**
 * Computes a luminous soft-lifted accent for the "Achieve More" display gradient & pills.
 */
function tuneDisplayAccent(h, s, l, isDarkTheme, isNeutral) {
  if (isNeutral) {
    return isDarkTheme
      ? { start: '#F8FAFC', end: '#CBD5E1' }
      : { start: '#334155', end: '#1E293B' };
  }
  if (isDarkTheme) {
    const sat = clamp(s, 0.62, 0.92);
    let startL = clamp(l, 0.64, 0.78);
    let endL = clamp(startL - 0.08, 0.52, 0.68);
    while (contrastRatio(hslToHex(h + 8, sat, endL), '#050608') < 4.5 && endL < 0.84) {
      endL = Math.min(0.84, endL + 0.03);
      startL = Math.min(0.90, Math.max(startL, endL + 0.07));
    }
    return {
      start: hslToHex(h, sat, startL),
      end: hslToHex(h + 8, sat, endL),
    };
  }
  // Light themes: vivid luminous Image-2 feel (e.g. deep indigo #32214A lifts cleanly to #6D5DF6 -> #5342E0)
  const sat = clamp(Math.max(s, 0.68), 0.56, 0.92);
  let startL = clamp(l < 0.34 ? 0.56 : l, 0.40, 0.58);
  let endL = clamp(startL - 0.08, 0.34, 0.50);
  // Protect contrast on yellow/amber light themes (e.g. midnight-slate)
  while (contrastRatio(hslToHex(h, sat, endL), '#FFFFFF') < 3.6 && endL > 0.22) {
    endL = Math.max(0.22, endL - 0.03);
    startL = Math.max(0.26, Math.min(startL, endL + 0.06));
  }
  return {
    start: hslToHex(h, sat, startL),
    end: hslToHex(h + 6, sat, endL),
  };
}

export function buildLandingPalette(themeObj) {
  const fallback = {
    id: 'burgundy-cream',
    mode: 'light',
    accent: '#9E2A2B',
    bg: '#FFFDF9',
    surface: '#F7F2EA',
    border: '#D5C5B8',
  };
  const theme = themeObj && themeObj.accent ? themeObj : fallback;
  const isDarkTheme = theme.mode === 'dark';
  const rawRgb = hexToRgb(theme.accent);
  const rawHsl = rgbToHsl(rawRgb);
  const isNeutral = rawHsl.s < 0.08;
  const hue = isNeutral ? 222 : rawHsl.h;
  const baseSat = isNeutral ? 0.14 : clamp(rawHsl.s, 0.38, 0.92);

  const displayGrad = tuneDisplayAccent(hue, baseSat, rawHsl.l, isDarkTheme, isNeutral);
  const uiAccent = tuneAccentForLightUi(hue, baseSat, rawHsl.l, isNeutral);
  const uiAccentLight = isNeutral
    ? '#64748B'
    : hslToHex(hue, clamp(baseSat * 0.92, 0.45, 0.90), clamp(rawHsl.l < 0.35 ? 0.58 : 0.56, 0.48, 0.64));
  const uiAccentDeep = isNeutral
    ? '#334155'
    : hslToHex(hue, clamp(baseSat, 0.45, 0.90), clamp(rawHsl.l < 0.35 ? 0.47 : 0.44, 0.34, 0.52));

  const buttonGradStart = contrastRatio(uiAccentLight, '#FFFFFF') >= 3.8 ? uiAccentLight : uiAccent;
  const buttonGradEnd = contrastRatio(uiAccentDeep, '#FFFFFF') >= 4.4 ? uiAccentDeep : uiAccent;
  const buttonTextColor = pickBestInk(buttonGradEnd, '#17152B', '#FFFFFF');

  // Keyboard Legend Ink — always dark crisp ink on light keys
  const keyLegendInk = isNeutral ? '#1E293B' : hslToHex(hue, clamp(baseSat * 0.42, 0.18, 0.38), 0.21);
  const keyLegendSecondaryInk = isNeutral ? '#475569' : hslToHex(hue, clamp(baseSat * 0.32, 0.14, 0.32), 0.38);

  // Alphanumeric keys — bright pearl-white cap with dimensional sidewalls and visible front skirt
  const alphaDishTop = '#FFFFFF';
  const alphaDishMid = '#FCFCFF';
  const alphaDishBottom = isNeutral ? '#F2F5FA' : hslToHex(hue, clamp(baseSat * 0.36, 0.12, 0.34), 0.95);
  const alphaDishStroke = isNeutral ? '#D9E1EC' : hslToHex(hue, clamp(baseSat * 0.32, 0.12, 0.34), 0.87);
  const alphaSkirtTop = isNeutral ? '#D6DFEB' : hslToHex(hue, clamp(baseSat * 0.42, 0.14, 0.44), 0.83);
  const alphaSkirtBottom = isNeutral ? '#BAC4D4' : hslToHex(hue, clamp(baseSat * 0.44, 0.16, 0.46), 0.74);

  // Outer left/bottom modifier keys — soft controlled pastel caps (always light, never dark blocks)
  const modDishTop = isNeutral ? '#F3F6FA' : hslToHex(hue, clamp(baseSat * 0.38, 0.14, 0.40), 0.94);
  const modDishMid = isNeutral ? '#E9EFF6' : hslToHex(hue, clamp(baseSat * 0.42, 0.16, 0.44), 0.91);
  const modDishBottom = isNeutral ? '#DCE4EF' : hslToHex(hue, clamp(baseSat * 0.44, 0.18, 0.46), 0.87);
  const modDishStroke = isNeutral ? '#C9D3E2' : hslToHex(hue, clamp(baseSat * 0.38, 0.16, 0.42), 0.80);
  const modSkirtTop = isNeutral ? '#C9D3E2' : hslToHex(hue, clamp(baseSat * 0.46, 0.18, 0.48), 0.77);
  const modSkirtBottom = isNeutral ? '#B1BDCE' : hslToHex(hue, clamp(baseSat * 0.48, 0.20, 0.50), 0.67);

  // Top-right/right accent modifiers (Backspace, Enter) — cool muted pastel tint matching reference
  const accentModDishTop = isNeutral ? '#CFD8E4' : hslToHex(hue, clamp(baseSat * 0.40, 0.18, 0.44), 0.81);
  const accentModDishBottom = isNeutral ? '#B9C4D4' : hslToHex(hue, clamp(baseSat * 0.44, 0.20, 0.48), 0.73);
  const accentModDishStroke = isNeutral ? '#9AA8BC' : hslToHex(hue, clamp(baseSat * 0.42, 0.20, 0.45), 0.65);
  const accentModSkirtTop = isNeutral ? '#A0AEC0' : hslToHex(hue, clamp(baseSat * 0.46, 0.22, 0.48), 0.63);
  const accentModSkirtBottom = isNeutral ? '#8896AA' : hslToHex(hue, clamp(baseSat * 0.48, 0.22, 0.50), 0.54);
  const accentModInk = pickBestInk(accentModDishBottom, keyLegendInk, '#FFFFFF');

  // Target active keycap highlight — subtle luminous pastel accent (airier & softer than opaque blocks)
  const targetDishTop = isNeutral
    ? '#DFE6F0'
    : hslToHex(hue, clamp(baseSat * 0.68, 0.38, 0.76), 0.84);
  const targetDishBottom = isNeutral
    ? '#CBD5E1'
    : hslToHex(hue, clamp(baseSat * 0.74, 0.42, 0.82), 0.76);
  const targetSkirt = isNeutral
    ? '#94A3B8'
    : hslToHex(hue, clamp(baseSat * 0.76, 0.42, 0.82), 0.63);
  const targetStroke = isNeutral
    ? '#64748B'
    : hslToHex(hue, clamp(baseSat * 0.78, 0.44, 0.84), 0.55);
  const targetInk = pickBestInk(targetDishBottom, keyLegendInk, '#FFFFFF');

  // Sculpted lower mechanical keyboard chassis & deeply recessed cavity well
  const caseTop = isNeutral ? '#F7F9FC' : hslToHex(hue, clamp(baseSat * 0.28, 0.10, 0.30), 0.96);
  const caseDeck = isNeutral ? '#EDF2F7' : hslToHex(hue, clamp(baseSat * 0.34, 0.12, 0.36), 0.92);
  const caseFrontTop = isNeutral ? '#DCE3EE' : hslToHex(hue, clamp(baseSat * 0.38, 0.14, 0.40), 0.84);
  const caseFrontBottom = isNeutral ? '#C4CFDF' : hslToHex(hue, clamp(baseSat * 0.42, 0.16, 0.44), 0.75);
  const caseStroke = isNeutral ? '#D0DAE7' : hslToHex(hue, clamp(baseSat * 0.32, 0.12, 0.36), 0.85);
  const wellTop = isNeutral ? '#D8E0EB' : hslToHex(hue, clamp(baseSat * 0.38, 0.16, 0.42), 0.84);
  const wellBottom = isNeutral ? '#E5ECF4' : hslToHex(hue, clamp(baseSat * 0.34, 0.14, 0.38), 0.89);
  const wellStroke = isNeutral ? '#C3CEDD' : hslToHex(hue, clamp(baseSat * 0.36, 0.14, 0.40), 0.78);
  const keyContactShadow = isNeutral
    ? 'rgba(20, 30, 50, 0.21)'
    : hexToRgba(hslToHex(hue, 0.40, 0.20), 0.22);
  const keyboardChassisShadow = isNeutral
    ? 'rgba(20, 30, 50, 0.16)'
    : hexToRgba(hslToHex(hue, 0.42, 0.22), 0.18);
  const skirtSideHighlight = 'rgba(255, 255, 255, 0.34)';
  const skirtSideShade = isNeutral
    ? 'rgba(30, 41, 59, 0.08)'
    : hexToRgba(hslToHex(hue, 0.45, 0.24), 0.10);

  return {
    themeId: theme.id,
    isDarkTheme,
    isNeutral,
    hue,
    // Hero typography & surfaces
    headlineInk: isDarkTheme ? '#F8FAFC' : '#1E193B',
    displayGradientStart: displayGrad.start,
    displayGradientEnd: displayGrad.end,
    underlineColor: isDarkTheme ? displayGrad.start : buttonGradStart,
    uiAccent,
    buttonGradStart,
    buttonGradEnd,
    buttonTextColor,
    buttonGlowShadow: isDarkTheme
      ? `0 14px 30px -6px ${hexToRgba(displayGrad.start, 0.38)}`
      : `0 16px 32px -8px ${hexToRgba(buttonGradEnd, 0.42)}`,
    // Hero ambient page washes
    heroGlowSoft: hexToRgba(isDarkTheme ? displayGrad.start : uiAccentLight, isDarkTheme ? 0.20 : 0.16),
    heroGlowSecondary: hexToRgba(isDarkTheme ? displayGrad.end : uiAccent, isDarkTheme ? 0.14 : 0.11),
    heroWaveFill: isDarkTheme
      ? hexToRgba(displayGrad.start, 0.08)
      : hslToHex(hue, clamp(baseSat * 0.36, 0.12, 0.42), 0.94),
    orbitalStroke: hexToRgba(isDarkTheme ? displayGrad.start : uiAccentLight, isDarkTheme ? 0.34 : 0.34),
    // Floating K keycap badge
    kBadgeBgStart: isNeutral ? '#94A3B8' : hslToHex(hue, clamp(baseSat * 0.82, 0.45, 0.88), 0.72),
    kBadgeBgEnd: isNeutral ? '#64748B' : hslToHex(hue, clamp(baseSat * 0.85, 0.48, 0.90), 0.58),
    kBadgeBorder: isNeutral ? 'rgba(255,255,255,0.65)' : 'rgba(255,255,255,0.72)',
    kBadgeShadow: hexToRgba(buttonGradEnd, isDarkTheme ? 0.42 : 0.36),
    // Floating Interactive Typing Platform (always light tactile frosted frame matching Image 2)
    panelSurface: isDarkTheme
      ? 'linear-gradient(180deg, rgba(255, 255, 255, 0.98) 0%, rgba(246, 245, 253, 0.97) 100%)'
      : 'linear-gradient(180deg, rgba(255, 255, 255, 0.97) 0%, rgba(248, 247, 255, 0.96) 100%)',
    panelBorder: isNeutral ? '#DCE3EE' : hslToHex(hue, clamp(baseSat * 0.32, 0.12, 0.36), 0.89),
    panelLipColor: isNeutral ? '#C4CEE0' : hslToHex(hue, clamp(baseSat * 0.36, 0.14, 0.40), 0.80),
    panelShadow: isDarkTheme
      ? `0 30px 66px -14px rgba(0, 0, 0, 0.68), 0 0 42px -10px ${hexToRgba(displayGrad.start, 0.28)}`
      : `0 30px 64px -14px ${hexToRgba(hslToHex(hue, 0.42, 0.26), 0.20)}, 0 12px 26px -8px ${hexToRgba(hslToHex(hue, 0.36, 0.30), 0.10)}`,
    panelTextPrimary: '#1E1A36',
    panelTextMuted: '#686482',
    panelDivider: isNeutral ? '#E5EAF2' : hslToHex(hue, clamp(baseSat * 0.24, 0.10, 0.28), 0.91),
    modePillInactiveBg: '#FFFFFF',
    modePillInactiveBorder: isNeutral ? '#E2E8F0' : hslToHex(hue, clamp(baseSat * 0.24, 0.10, 0.28), 0.91),
    modePillInactiveText: '#4B4866',
    typingBoxBg: '#FFFFFF',
    typingBoxBorder: isNeutral ? '#E2E8F0' : hslToHex(hue, clamp(baseSat * 0.25, 0.10, 0.30), 0.90),
    // Secondary CTA + Badge + Bottom Strip (theme-aware light vs dark hero)
    pillBadgeBg: isDarkTheme ? 'rgba(255, 255, 255, 0.09)' : 'rgba(255, 255, 255, 0.88)',
    pillBadgeBorder: isDarkTheme ? 'rgba(255, 255, 255, 0.16)' : hslToHex(hue, clamp(baseSat * 0.28, 0.10, 0.32), 0.89),
    pillBadgeText: isDarkTheme ? '#F1F5F9' : '#312B4E',
    secondaryCtaBg: isDarkTheme ? 'rgba(255, 255, 255, 0.10)' : 'rgba(255, 255, 255, 0.94)',
    secondaryCtaBorder: isDarkTheme ? 'rgba(255, 255, 255, 0.18)' : hslToHex(hue, clamp(baseSat * 0.28, 0.10, 0.32), 0.88),
    secondaryCtaText: isDarkTheme ? '#F8FAFC' : '#262140',
    statsDivider: isDarkTheme ? 'rgba(255, 255, 255, 0.14)' : hslToHex(hue, clamp(baseSat * 0.24, 0.10, 0.28), 0.88),
    // Keyboard light mechanical palette
    keyboard: {
      caseTop,
      caseDeck,
      caseFrontTop,
      caseFrontBottom,
      caseStroke,
      wellTop,
      wellBottom,
      wellStroke,
      keyContactShadow,
      keyboardChassisShadow,
      skirtSideHighlight,
      skirtSideShade,
      keyLegendInk,
      keyLegendSecondaryInk,
      alphaDishTop,
      alphaDishMid,
      alphaDishBottom,
      alphaDishStroke,
      alphaSkirtTop,
      alphaSkirtBottom,
      modDishTop,
      modDishMid,
      modDishBottom,
      modDishStroke,
      modSkirtTop,
      modSkirtBottom,
      accentModDishTop,
      accentModDishBottom,
      accentModDishStroke,
      accentModSkirtTop,
      accentModSkirtBottom,
      accentModInk,
      targetDishTop,
      targetDishBottom,
      targetSkirt,
      targetStroke,
      targetInk,
    },
  };
}

export default buildLandingPalette;
