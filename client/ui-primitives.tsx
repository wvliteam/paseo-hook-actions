import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useCloseRuleMenu } from "./rule-select";

type Theme = PluginSurfaceProps["theme"];
export type ChoiceOption<Value extends string = string> = {
  value: Value;
  label: string;
  description?: string;
};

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
  const radioOptionProps = useRadioOptionProps({ value, options, disabled, orientation: "horizontal", closeMenu, onValueChange });
  const colors = theme.colors;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "stretch",
        minHeight: 44,
        padding: 4,
        gap: 4,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 8,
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
            style={({ pressed }) => ({
              minHeight: 36,
              justifyContent: "center",
              alignItems: "center",
              paddingHorizontal: 10,
              borderRadius: 4,
              backgroundColor: selected ? colors.surface0 : pressed ? colors.surface2 : "transparent",
              borderWidth: selected ? 1 : 0,
              borderColor: selected ? colors.border : "transparent",
            })}
          >
            <Text
              numberOfLines={1}
              style={{
                color: selected ? colors.foreground : colors.foregroundMuted,
                fontSize: 13,
                fontWeight: selected ? "600" : "400",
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
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={{ gap: 6, opacity: disabled ? 0.5 : 1 }}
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
              style={({ pressed }) => ({
                minHeight: 44,
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: selected ? colors.accent : colors.border,
                backgroundColor: pressed ? colors.surface2 : selected ? colors.surface1 : colors.surface0,
              })}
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
                <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: selected ? "600" : "400" }}>
                  {option.label}
                </Text>
                {!!option.description && (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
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
  const accent = tone === "danger" ? colors.statusDanger : colors.statusWarning;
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
        borderRadius: 8,
        borderWidth: 1,
        borderColor: accent,
        backgroundColor: colors.surface1,
      }}
    >
      <Text style={{ flex: 1, minWidth: 160, color: accent, fontSize: 12, lineHeight: 18 }}>
        {children}
      </Text>
      {action}
    </View>
  );
}

export function useDelayedFlag(active: boolean, delayMs = 300, minVisibleMs = 500) {
  const [visible, setVisible] = useState(false);
  const shownAt = useRef<number | null>(null);

  useEffect(() => {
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
  }, [active, delayMs, minVisibleMs, visible]);

  return visible;
}

export function SkeletonLines({
  theme,
  rows = 3,
}: {
  theme: Theme;
  rows?: number;
}) {
  const widths = ["78%", "92%", "64%", "85%"] as const;
  return (
    <View accessibilityLabel="正在加载" style={{ gap: 10 }}>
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
