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

type RgbaColor = [number, number, number, number];

function parseColorWithAlpha(color: string): RgbaColor | null {
  if (typeof color !== "string") return null;
  const trimmed = color.trim();
  if (trimmed.startsWith("#")) {
    const raw = trimmed.slice(1);
    if (raw.length === 3 || raw.length === 4) {
      const r = parseInt(raw[0] + raw[0], 16);
      const g = parseInt(raw[1] + raw[1], 16);
      const b = parseInt(raw[2] + raw[2], 16);
      const a = raw.length === 4 ? parseInt(raw[3] + raw[3], 16) / 255 : 1;
      return Number.isNaN(r + g + b + a) ? null : [r, g, b, a];
    }
    if (raw.length === 6 || raw.length === 8) {
      const r = parseInt(raw.slice(0, 2), 16);
      const g = parseInt(raw.slice(2, 4), 16);
      const b = parseInt(raw.slice(4, 6), 16);
      const a = raw.length === 8 ? parseInt(raw.slice(6, 8), 16) / 255 : 1;
      return Number.isNaN(r + g + b + a) ? null : [r, g, b, a];
    }
    return null;
  }
  const rgb = /^rgba?\((.+)\)$/i.exec(trimmed);
  if (rgb) {
    const parts = rgb[1].trim().split(/\s*(?:,|\/)\s*|\s+/);
    const channelToken = /^\d{1,3}(?:\.\d+)?%?$/;
    const alphaToken = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)%?$/;
    if ((parts.length === 3 || parts.length === 4) &&
        channelToken.test(parts[0]) && channelToken.test(parts[1]) && channelToken.test(parts[2]) &&
        (parts.length === 3 || alphaToken.test(parts[3]))) {
      const parseChannel = (token: string) => token.endsWith("%") ? Number(token.slice(0, -1)) * 2.55 : Number(token);
      const r = parseChannel(parts[0]);
      const g = parseChannel(parts[1]);
      const b = parseChannel(parts[2]);
      const a = parts[3] === undefined ? 1 : (parts[3].endsWith("%") ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3]));
      if ([r, g, b].some(v => Number.isNaN(v) || v < 0 || v > 255) || Number.isNaN(a)) return null;
      return [r, g, b, Math.max(0, Math.min(1, a))];
    }
    return null;
  }
  // React Native supports HSL in host palettes as well as hex and RGB.
  const hsl = /^hsla?\((.+)\)$/i.exec(trimmed);
  if (hsl) {
    const parts = hsl[1].trim().split(/\s*(?:,|\/)\s*|\s+/);
    const hue = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(deg|turn|rad|grad)?$/i.exec(parts[0] ?? "");
    const percent = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)%$/;
    const alpha = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)%?$/;
    if (hue && (parts.length === 3 || parts.length === 4) && percent.test(parts[1]) && percent.test(parts[2]) &&
        (parts.length === 3 || alpha.test(parts[3]))) {
      const unit = hue[2]?.toLowerCase();
      const degrees = Number(hue[1]) * (unit === "turn" ? 360 : unit === "rad" ? 180 / Math.PI : unit === "grad" ? 0.9 : 1);
      if (!Number.isFinite(degrees)) return null;
      const h = ((degrees % 360) + 360) % 360;
      const s = Math.max(0, Math.min(1, Number.parseFloat(parts[1]) / 100));
      const l = Math.max(0, Math.min(1, Number.parseFloat(parts[2]) / 100));
      const a = parts[3] === undefined ? 1 : Number.parseFloat(parts[3]) / (parts[3].endsWith("%") ? 100 : 1);
      const channel = (n: number) => {
        const k = (n + h / 30) % 12;
        return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
      };
      return [channel(0), channel(8), channel(4), Math.max(0, Math.min(1, a))];
    }
  }
  return null;
}

function compositeOver(fg: RgbaColor, bg: [number, number, number]): [number, number, number] {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ];
}

export function parseHexColor(color: string): [number, number, number] | null {
  const parsed = parseColorWithAlpha(color);
  return parsed ? [parsed[0], parsed[1], parsed[2]] : null;
}

function toHex([r, g, b]: [number, number, number]): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/** Resolve a tinted surface against the opaque layer on which it is painted. */
export function opaqueSurface(surface: string, underlay: string): string {
  const layer = parseColorWithAlpha(surface);
  const base = parseColorWithAlpha(underlay);
  if (!layer) return surface;
  if (layer[3] === 1 || !base || base[3] !== 1) return surface;
  return toHex(compositeOver(layer, [base[0], base[1], base[2]]));
}

export function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(foreground: string, background: string): number {
  const fgRaw = parseColorWithAlpha(foreground);
  const bgRaw = parseColorWithAlpha(background);
  if (!fgRaw || !bgRaw || bgRaw[3] !== 1) return Number.NaN;
  const bg: [number, number, number] = [bgRaw[0], bgRaw[1], bgRaw[2]];
  const fg = fgRaw[3] < 1 ? compositeOver(fgRaw, bg) : [fgRaw[0], fgRaw[1], fgRaw[2]] as [number, number, number];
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
export function calibrateReadableColor(color: string, background: string, minRatio = 4.5, underlay?: string): string {
  const fgRaw = parseColorWithAlpha(color);
  const paintedBackground = underlay ? opaqueSurface(background, underlay) : background;
  const bgRaw = parseColorWithAlpha(paintedBackground);
  if (!fgRaw || !bgRaw || bgRaw[3] !== 1) return color;
  const bg: [number, number, number] = [bgRaw[0], bgRaw[1], bgRaw[2]];
  const fg = fgRaw[3] < 1 ? compositeOver(fgRaw, bg) : [fgRaw[0], fgRaw[1], fgRaw[2]] as [number, number, number];
  const bgHex = toHex(bg);
  if (contrastRatio(color, paintedBackground) >= minRatio) return color;
  const target: [number, number, number] = contrastRatio("#ffffff", bgHex) > contrastRatio("#000000", bgHex)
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
    if (contrastRatio(candidate, bgHex) >= minRatio) {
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
