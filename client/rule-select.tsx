import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

type Theme = PluginSurfaceProps["theme"];
type SelectOption<Value extends string = string> = { value: Value; label: string; description?: string };
type MenuPlacement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };
type OpenSelect = { anchor: View; options: readonly SelectOption[]; value: string; choose(value: string): void };
const optionHeight = 44;
const menuHeightLimit = 280;
const MenuContext = createContext<{
  active: View | undefined;
  toggle(menu: OpenSelect): void;
  close(anchor?: View): void;
} | null>(null);

function useMenu() {
  const menu = useContext(MenuContext);
  if (!menu) throw new Error("RuleSelect requires a RuleEditorScroll");
  return menu;
}

const ignoreClose = () => {};
export function useCloseRuleMenu() { return useContext(MenuContext)?.close ?? ignoreClose; }

export function RuleSelect<Value extends string>({ label, value, displayValue, buttonText, options, disabled = false, onSelect, theme }: {
  label: string; value: Value; displayValue?: string; buttonText?: string; options: readonly SelectOption<Value>[]; disabled?: boolean;
  onSelect(value: Value): void; theme: Theme;
}) {
  const menu = useMenu();
  const anchor = useRef<View>(null);
  const open = !!anchor.current && menu.active === anchor.current;
  const selected = options.find(option => option.value === value);
  const colors = theme.colors;
  const onChoose = useRef(onSelect);
  useLayoutEffect(() => { onChoose.current = onSelect; }, [onSelect]);
  useEffect(() => {
    const node = anchor.current;
    if (disabled && node) menu.close(node);
    return () => { if (node) menu.close(node); };
  }, [disabled, menu.close]);
  return <Pressable ref={anchor} collapsable={false} testID="rule-select-trigger" accessibilityRole="button"
    accessibilityLabel={buttonText ?? (label + ": " + (selected?.label ?? displayValue ?? value))} accessibilityHint={selected?.description}
    accessibilityState={{ disabled, expanded: open }} aria-expanded={open} disabled={disabled}
    onPress={() => {
      if (anchor.current) menu.toggle({ anchor: anchor.current, options, value, choose: id => {
        const option = options.find(item => item.value === id);
        if (option) onChoose.current(option.value);
      } });
    }}
    style={state => {
      const hovered = "hovered" in state && Boolean((state as { hovered?: boolean }).hovered);
      return {
        width: "100%",
        minWidth: 0,
        minHeight: 44,
        justifyContent: "center",
        gap: 2,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: open ? colors.accent : hovered && !disabled ? colors.foregroundMuted : colors.border,
        backgroundColor: state.pressed ? colors.surface2 : colors.surface0,
        opacity: disabled ? 0.45 : 1,
      };
    }}>
    <View style={{ minWidth: 0, gap: 2 }}>
      {!buttonText && <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "500", lineHeight: 14 }}>{label}</Text>}
      <View style={{ minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{buttonText ?? displayValue ?? selected?.label ?? (value || "请选择")}</Text>
        <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
          <Icon name="ChevronDown" size={14} color={colors.foregroundMuted} />
        </View>
      </View>
    </View>
  </Pressable>;
}

function SelectOptions({ menu, placement, theme, close }: { menu: OpenSelect; placement: MenuPlacement; theme: Theme; close(): void }) {
  const colors = theme.colors;
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const hint = menu.options.find(option => option.value === (hovered ?? focused ?? menu.value))?.description;
  return <View testID="rule-select-options" style={{
    position: "absolute", ...placement, zIndex: 1, elevation: 6,
    borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: "hidden", backgroundColor: colors.surface0,
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.12), 0 4px 12px rgba(0, 0, 0, 0.14)",
  }}>
    <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false} style={{ minHeight: 0 }}>
      {menu.options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.label}
        accessibilityHint={option.description} accessibilityState={{ selected: option.value === menu.value }}
        onHoverIn={() => setHovered(option.value)} onHoverOut={() => setHovered(undefined)}
        onFocus={() => setFocused(option.value)} onBlur={() => setFocused(undefined)}
        onPress={() => { close(); menu.choose(option.value); }}
        style={({ pressed }) => ({ minHeight: optionHeight, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12,
          backgroundColor: pressed || hovered === option.value || focused === option.value || option.value === menu.value ? colors.surface1 : colors.surface0 })}>
        <Text numberOfLines={2} style={{ flex: 1, color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{option.label}</Text>
        {option.value === menu.value && <Text style={{ color: colors.accent }}>✓</Text>}
      </Pressable>)}
    </ScrollView>
    {hint && placement.maxHeight >= optionHeight * 3 && <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16,
      paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: 1, borderColor: colors.border }}>{hint}</Text>}
  </View>;
}

export function RuleEditorScroll({ theme, compact = false, children }: { theme: Theme; compact?: boolean; children: ReactNode }) {
  const viewport = useRef<View>(null);
  const measureMenu = useRef<(() => void) | null>(null);
  const [openSelect, setOpenSelect] = useState<OpenSelect | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const close = useCallback((anchor?: View) => setOpenSelect(current => !anchor || current?.anchor === anchor ? null : current), []);
  const toggle = (menu: OpenSelect) => {
    setPlacement(null);
    setOpenSelect(current => current?.anchor === menu.anchor ? null : menu);
  };

  useLayoutEffect(() => {
    const root = viewport.current;
    if (!openSelect || !root) return;
    // Scrolling, switching fields or closing the editor can invalidate an in-flight measurement.
    let revision = 0;
    const measure = () => {
      const current = ++revision;
      root.measureInWindow((x, y, width, height) => {
        if (current !== revision) return;
        openSelect.anchor.measureInWindow((ax, ay, aw, ah) => {
          if (current !== revision) return;
          const gap = 4;
          const anchorTop = ay - y;
          const anchorBottom = anchorTop + ah;
          const above = anchorTop - gap;
          const below = height - anchorBottom - gap;
          const upward = below < Math.min(menuHeightLimit, openSelect.options.length * optionHeight + 2) && above > below;
          const maxHeight = Math.min(menuHeightLimit, upward ? above : below);
          const menuWidth = Math.min(width, Math.max(aw, 200));
          if (aw <= 0 || ah <= 0 || menuWidth <= 0 || maxHeight <= 0 || anchorBottom <= 0 || anchorTop >= height) {
            setOpenSelect(null);
            return;
          }
          setPlacement({
            left: Math.max(0, Math.min(ax - x, width - menuWidth)), width: menuWidth, maxHeight,
            ...(upward ? { bottom: height - anchorTop + gap } : { top: anchorBottom + gap }),
          });
        });
      });
    };
    measureMenu.current = measure;
    measure();
    return () => { ++revision; measureMenu.current = null; };
  }, [openSelect]);

  const updateMenuPosition = () => measureMenu.current?.();
  return <MenuContext.Provider value={{ active: openSelect?.anchor, toggle, close }}>
    <View ref={viewport} collapsable={false} onLayout={updateMenuPosition} style={{ flex: 1, minHeight: 0, position: "relative" }}>
      <ScrollView testID="rule-editor-scroll" style={{ flex: 1 }} contentContainerStyle={{ padding: compact ? 16 : 24 }}
        keyboardShouldPersistTaps="handled" scrollEventThrottle={16} onContentSizeChange={updateMenuPosition} onScroll={openSelect ? updateMenuPosition : undefined}>
        <View style={{ gap: 16 }} onStartShouldSetResponder={() => !!openSelect} onResponderRelease={() => close()}>
          {children}
        </View>
      </ScrollView>
      {openSelect && placement && <SelectOptions menu={openSelect} placement={placement} theme={theme} close={close} />}
    </View>
  </MenuContext.Provider>;
}
