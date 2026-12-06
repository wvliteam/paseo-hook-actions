import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useCloseRuleMenu } from "./rule-select";
import {
  accentTextColor,
  blendHex,
  calibrateReadableColor,
  contrastRatio,
  isDarkSurface,
  parseHexColor,
  primaryButtonFill,
  relativeLuminance,
  withAlpha,
} from "./theme-contrast";

export {
  accentTextColor,
  blendHex,
  calibrateReadableColor,
  contrastRatio,
  isDarkSurface,
  parseHexColor,
  primaryButtonFill,
  relativeLuminance,
  withAlpha,
};

type Theme = PluginSurfaceProps["theme"];
export type ChoiceOption<Value extends string = string> = {
  value: Value;
  label: string;
  description?: string;
};

export function isHovered(state: unknown): boolean {
  return !!state && typeof state === "object" && "hovered" in state && Boolean((state as { hovered?: boolean }).hovered);
}

export function UiButton({ label, onPress, theme, disabled = false, minHeight = 36, selected }: {
  label: string; onPress(): void; theme: Theme; disabled?: boolean; minHeight?: number; selected?: boolean;
}) {
  const closeMenu = useCloseRuleMenu();
  const colors = theme.colors;
  return <Pressable accessibilityRole="button"
    {...(selected !== undefined ? { accessibilityState: { selected }, ...(Platform.OS === "web" ? { "aria-pressed": selected } : {}) } : {})}
    disabled={disabled} onPress={() => { closeMenu(); onPress(); }}
    style={state => {
      const hovered = isHovered(state);
      return {
        minHeight,
        justifyContent: "center",
        paddingHorizontal: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: hovered && !disabled ? withAlpha(colors.foregroundMuted, 0.45) : colors.border,
        backgroundColor: state.pressed ? colors.surface2 : hovered ? colors.surface1 : colors.surface0,
        opacity: disabled ? 0.45 : 1,
      };
    }}>
    <Text style={{ color: colors.foreground, fontSize: 12.5, fontWeight: "500" }}>{label}</Text>
  </Pressable>;
}

export function CountPill({ children, theme }: { children: ReactNode; theme: Theme }) {
  const colors = theme.colors;
  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface0,
      }}
    >
      <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "500", fontVariant: ["tabular-nums"] }}>
        {children}
      </Text>
    </View>
  );
}

export function StatusPill({
  label,
  color,
  theme,
  muted = false,
}: {
  label: string;
  color: string;
  theme: Theme;
  muted?: boolean;
}) {
  const colors = theme.colors;
  const dark = isDarkSurface(colors.surface0);
  const surfaceBg = muted ? colors.surface2 : blendHex(color, colors.surface0, dark ? 0.18 : 0.1);
  const readableColor = muted
    ? calibrateReadableColor(colors.foregroundMuted, surfaceBg, 4.5)
    : calibrateReadableColor(color, surfaceBg, 4.8);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        backgroundColor: surfaceBg,
      }}
    >
      <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: readableColor }} />
      <Text style={{ color: readableColor, fontSize: 11.5, fontWeight: "600", lineHeight: 18 }}>
        {label}
      </Text>
    </View>
  );
}

type RadioOrientation = "horizontal" | "vertical";
type RadioOptionProps = ComponentProps<typeof Pressable> & {
  tabIndex?: number;
  onKeyDown?: (event: KeyboardEvent) => void;
};

function useRadioOptionProps<Value extends string>({
  value,
  options,
  disabled,
  orientation,
  closeMenu,
  onValueChange,
}: {
  value: Value;
  options: readonly ChoiceOption<Value>[];
  disabled: boolean;
  orientation: RadioOrientation;
  closeMenu(): void;
  onValueChange(value: Value): void;
}) {
  const refs = useRef<Array<View | null>>([]);
  const selectedIndex = options.findIndex(option => option.value === value);

  return (index: number): RadioOptionProps => {
    const tabIndex = disabled ? -1 : selectedIndex === -1 ? (index === 0 ? 0 : -1) : index === selectedIndex ? 0 : -1;
    const onKeyDown = (event: KeyboardEvent) => {
      if (disabled || options.length < 2) return;
      const delta = orientation === "horizontal"
        ? event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0
        : event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (!delta) return;

      event.preventDefault();
      const nextIndex = (index + delta + options.length) % options.length;
      closeMenu();
      onValueChange(options[nextIndex].value);
      (refs.current[nextIndex] as unknown as { focus?: () => void } | null)?.focus?.();
    };

    return {
      ref: node => { refs.current[index] = node; },
      ...(Platform.OS === "web" ? { tabIndex, onKeyDown } : {}),
    };
  };
}

export function SegmentedControl<Value extends string>({
  label,
  value,
  options,
  disabled = false,
  fullWidth = false,
  theme,
  onValueChange,
}: {
  label: string;
  value: Value;
  options: readonly ChoiceOption<Value>[];
  disabled?: boolean;
  fullWidth?: boolean;
  theme: Theme;
  onValueChange(value: Value): void;
}) {
  const closeMenu = useCloseRuleMenu();
  const radioOptionProps = useRadioOptionProps({ value, options, disabled, orientation: "horizontal", closeMenu, onValueChange });
  const colors = theme.colors;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        flexWrap: fullWidth ? "nowrap" : "wrap",
        alignItems: "stretch",
        alignSelf: fullWidth ? "stretch" : "flex-start",
        width: fullWidth ? "100%" : undefined,
        maxWidth: "100%",
        minHeight: fullWidth ? 42 : 40,
        padding: 3,
        gap: 3,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 9,
        backgroundColor: colors.surface1,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            {...radioOptionProps(index)}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: selected, disabled }}
            aria-checked={selected}
            disabled={disabled}
            onPress={() => {
              closeMenu();
              onValueChange(option.value);
            }}
            style={state => {
              const hovered = isHovered(state);
              return {
                flex: fullWidth ? 1 : undefined,
                minWidth: fullWidth ? 0 : undefined,
                minHeight: fullWidth ? 36 : 32,
                justifyContent: "center",
                alignItems: "center",
                paddingHorizontal: fullWidth ? 6 : 11,
                borderRadius: 6,
                backgroundColor: selected ? colors.surface0 : state.pressed ? colors.surface2 : hovered ? withAlpha(colors.foreground, 0.04) : "transparent",
                borderWidth: 1,
                borderColor: selected ? colors.border : "transparent",
                ...(selected && Platform.OS === "web"
                  ? ({ boxShadow: `0 1px 2px ${withAlpha(colors.foreground, 0.08)}` } as ViewStyle)
                  : undefined),
              };
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                color: selected ? colors.foreground : colors.foregroundMuted,
                fontSize: 12,
                fontWeight: selected ? "600" : "500",
                fontVariant: ["tabular-nums"],
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function RadioGroup<Value extends string>({
  label,
  value,
  options,
  disabled = false,
  theme,
  onValueChange,
}: {
  label: string;
  value: Value;
  options: readonly ChoiceOption<Value>[];
  disabled?: boolean;
  theme: Theme;
  onValueChange(value: Value): void;
}) {
  const closeMenu = useCloseRuleMenu();
  const radioOptionProps = useRadioOptionProps({ value, options, disabled, orientation: "vertical", closeMenu, onValueChange });
  const colors = theme.colors;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>{label}</Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={{ gap: 8, opacity: disabled ? 0.5 : 1 }}
      >
        {options.map((option, index) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              {...radioOptionProps(index)}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{ checked: selected, disabled }}
              aria-checked={selected}
              disabled={disabled}
              onPress={() => {
                closeMenu();
                onValueChange(option.value);
              }}
              style={state => {
                const hovered = isHovered(state);
                return {
                  minHeight: 44,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: selected ? colors.accent : hovered ? withAlpha(colors.foregroundMuted, 0.45) : colors.border,
                  backgroundColor: state.pressed
                    ? colors.surface2
                    : selected
                      ? withAlpha(colors.accent, 0.06)
                      : hovered
                        ? colors.surface1
                        : colors.surface0,
                };
              }}
            >
              <View
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 8,
                  borderWidth: 1.5,
                  borderColor: selected ? colors.accent : colors.foregroundMuted,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {selected && (
                  <View
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 4,
                      backgroundColor: colors.accent,
                    }}
                  />
                )}
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: selected ? "600" : "500" }}>
                  {option.label}
                </Text>
                {!!option.description && (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                    {option.description}
                  </Text>
                )}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function AlertBanner({
  tone,
  theme,
  children,
  action,
}: {
  tone: "warning" | "danger";
  theme: Theme;
  children: ReactNode;
  action?: ReactNode;
}) {
  const colors = theme.colors;
  const rawAccent = tone === "danger" ? colors.statusDanger : colors.statusWarning;
  const dark = isDarkSurface(colors.surface0);
  const bg = blendHex(rawAccent, colors.surface0, dark ? 0.16 : 0.08);
  const readableAccent = calibrateReadableColor(rawAccent, bg, 4.5);
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: withAlpha(rawAccent, 0.32),
        backgroundColor: bg,
      }}
    >
      <View style={{ flex: 1, minWidth: 160, flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: readableAccent, flexShrink: 0 }} />
        <Text style={{ flex: 1, color: readableAccent, fontSize: 12, fontWeight: "500", lineHeight: 18 }}>
          {children}
        </Text>
      </View>
      {action}
    </View>
  );
}

export function useDelayedFlag(active: boolean, delayMs = 300, minVisibleMs = 500, cancel = false) {
  const [visible, setVisible] = useState(false);
  const shownAt = useRef<number | null>(null);

  useEffect(() => {
    if (cancel) {
      shownAt.current = null;
      setVisible(false);
      return;
    }
    if (active) {
      if (visible) return;
      const timer = setTimeout(() => {
        shownAt.current = Date.now();
        setVisible(true);
      }, delayMs);
      return () => clearTimeout(timer);
    }
    if (!visible) return;
    const elapsed = shownAt.current ? Date.now() - shownAt.current : minVisibleMs;
    const remaining = Math.max(0, minVisibleMs - elapsed);
    const timer = setTimeout(() => {
      shownAt.current = null;
      setVisible(false);
    }, remaining);
    return () => clearTimeout(timer);
  }, [active, cancel, delayMs, minVisibleMs, visible]);

  return cancel ? false : visible;
}

export function SkeletonLines({
  theme,
  rows = 3,
}: {
  theme: Theme;
  rows?: number;
}) {
  const { tx } = useI18n();
  const widths = ["78%", "92%", "64%", "85%"] as const;
  return (
    <View
      accessibilityLabel={tx("正在加载")}
      accessibilityState={{ busy: true }}
      aria-busy={true}
      testID="skeleton-lines"
      style={{ gap: 10 }}
    >
      {Array.from({ length: rows }, (_, i) => (
        <View
          key={i}
          style={{
            height: 14,
            width: widths[i % widths.length],
            borderRadius: 6,
            backgroundColor: theme.colors.surface2,
            opacity: 0.7,
          }}
        />
      ))}
    </View>
  );
}
