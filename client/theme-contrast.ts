export type ThemeColorPalette = {
  surface0: string;
  surface1: string;
  surface2: string;
  border: string;
  foreground: string;
  foregroundMuted: string;
  accent: string;
  accentForeground: string;
  statusSuccess: string;
  statusWarning: string;
  statusDanger: string;
};

export function parseHexColor(color: string): [number, number, number] | null {
  if (typeof color !== "string") return null;
  const hex = color.trim();
  if (!hex.startsWith("#")) return null;
  const raw = hex.slice(1);
  if (raw.length === 3) {
    const r = parseInt(raw[0] + raw[0], 16);
    const g = parseInt(raw[1] + raw[1], 16);
    const b = parseInt(raw[2] + raw[2], 16);
    return Number.isNaN(r + g + b) ? null : [r, g, b];
  }
  if (raw.length === 6) {
    const r = parseInt(raw.slice(0, 2), 16);
    const g = parseInt(raw.slice(2, 4), 16);
    const b = parseInt(raw.slice(4, 6), 16);
    return Number.isNaN(r + g + b) ? null : [r, g, b];
  }
  return null;
}

function toHex([r, g, b]: [number, number, number]): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

export function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(foreground: string, background: string): number {
  const fg = parseHexColor(foreground);
  const bg = parseHexColor(background);
  if (!fg || !bg) return 21;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function isDarkSurface(surface: string): boolean {
  const rgb = parseHexColor(surface);
  return rgb ? relativeLuminance(rgb) < 0.25 : false;
}

export function blendHex(foreground: string, background: string, alpha: number): string {
  const fg = parseHexColor(foreground);
  const bg = parseHexColor(background);
  if (!fg || !bg) return background;
  return toHex([
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ]);
}

/**
 * Calibrates a semantic host token color so its text contrast against `background` meets WCAG AA (>= minRatio),
 * blending toward the higher-contrast black or white endpoint while preserving host hue.
 */
export function calibrateReadableColor(color: string, background: string, minRatio = 4.5): string {
  const fg = parseHexColor(color);
  const bg = parseHexColor(background);
  if (!fg || !bg) return color;
  if (contrastRatio(color, background) >= minRatio) return color;
  const target: [number, number, number] = contrastRatio("#ffffff", background) > contrastRatio("#000000", background)
    ? [255, 255, 255] : [0, 0, 0];
  let best = toHex(target);
  let low = 0;
  let high = 1;
  for (let step = 0; step < 12; step += 1) {
    const mid = (low + high) / 2;
    const candidate = toHex([
      fg[0] + (target[0] - fg[0]) * mid,
      fg[1] + (target[1] - fg[1]) * mid,
      fg[2] + (target[2] - fg[2]) * mid,
    ]);
    if (contrastRatio(candidate, background) >= minRatio) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }
  return best;
}

/** Calibrates primary button fill so `accentForeground` achieves >= 4.5:1 contrast on both light and dark themes. */
export function primaryButtonFill(theme: { colors: Pick<ThemeColorPalette, "accent" | "accentForeground"> }): string {
  const { accent, accentForeground } = theme.colors;
  const fill = parseHexColor(accent);
  const text = parseHexColor(accentForeground);
  if (!fill || !text) return accent;
  if (contrastRatio(accentForeground, accent) >= 4.5) return accent;
  const target: [number, number, number] = relativeLuminance(text) > 0.5 ? [15, 23, 42] : [255, 255, 255];
  let best = accent;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 12; step += 1) {
    const mid = (low + high) / 2;
    const candidate = toHex([
      fill[0] + (target[0] - fill[0]) * mid,
      fill[1] + (target[1] - fill[1]) * mid,
      fill[2] + (target[2] - fill[2]) * mid,
    ]);
    if (contrastRatio(accentForeground, candidate) >= 4.5) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }
  return best;
}

/** Returns a WCAG-AA readable accent text color on the current card surface. */
export function accentTextColor(theme: { colors: Pick<ThemeColorPalette, "accent" | "surface0"> }): string {
  return calibrateReadableColor(theme.colors.accent, theme.colors.surface0, 4.5);
}

/** Derives a translucent RGBA tint from a hex color token so components stay theme-agnostic. */
export function withAlpha(color: string, alpha: number): string {
  const rgb = parseHexColor(color);
  if (!rgb) return color;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}
