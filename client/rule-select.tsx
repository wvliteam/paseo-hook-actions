import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

type Theme = PluginSurfaceProps["theme"];
export type SelectOption<Value extends string = string> = { value: Value; label: string; subtitle?: string; description?: string };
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

export function RuleSelect<Value extends string>({ label, value, displayValue, description, buttonText, options, disabled = false, showSelectedSubtitle = true, onSelect, theme }: {
  label: string; value: Value; displayValue?: string; description?: string; buttonText?: string; options: readonly SelectOption<Value>[]; disabled?: boolean;
  onSelect(value: Value): void; theme: Theme; showSelectedSubtitle?: boolean;
}) {
  const menu = useMenu();
  const anchor = useRef<View>(null);
  const open = !!anchor.current && menu.active === anchor.current;
  const selected = options.find(option => option.value === value);
  const help = selected?.description ?? description;
  const [helpOpen, setHelpOpen] = useState(false);
  const colors = theme.colors;
  const onChoose = useRef(onSelect);
  useLayoutEffect(() => { onChoose.current = onSelect; }, [onSelect]);
  useEffect(() => {
    const node = anchor.current;
    if (disabled && node) menu.close(node);
    return () => { if (node) menu.close(node); };
  }, [disabled, menu.close]);
  return <View style={{ width: "100%", minWidth: 0, gap: 6 }}>
    <View style={{ position: "relative", minWidth: 0 }}>
    <Pressable ref={anchor} collapsable={false} testID="rule-select-trigger" accessibilityRole="button"
    accessibilityLabel={buttonText ?? (label + ": " + (selected?.label ?? displayValue ?? value))} accessibilityHint={help}
    accessibilityState={{ disabled, expanded: open }} aria-expanded={open} disabled={disabled}
    onPress={() => {
      setHelpOpen(false);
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
        paddingRight: help && buttonText ? 44 : 12,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: open ? colors.accent : hovered && !disabled ? colors.foregroundMuted : colors.border,
        backgroundColor: state.pressed ? colors.surface2 : colors.surface0,
        opacity: disabled ? 0.45 : 1,
      };
    }}>
    <View style={{ minWidth: 0, gap: 2 }}>
      {!buttonText && <Text numberOfLines={1} style={{ paddingRight: help ? 20 : 0, color: colors.foregroundMuted, fontSize: 11, fontWeight: "500", lineHeight: 14 }}>{label}</Text>}
      <View style={{ minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{buttonText ?? displayValue ?? selected?.label ?? (value || "请选择")}</Text>
        <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
          <Icon name="ChevronDown" size={14} color={colors.foregroundMuted} />
        </View>
      </View>
      {!buttonText && showSelectedSubtitle && selected?.subtitle && <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>{selected.subtitle}</Text>}
    </View>
    </Pressable>
    {help && <Pressable accessibilityRole="button" accessibilityLabel={label + "说明"} hitSlop={4}
      accessibilityHint={helpOpen ? "收起当前选项的完整说明" : "查看当前选项的完整说明"}
      accessibilityState={{ expanded: helpOpen }} aria-expanded={helpOpen}
      onPress={() => { menu.close(); setHelpOpen(current => !current); }}
      style={({ pressed }) => ({ position: "absolute", right: 2, top: 2, ...(buttonText ? { bottom: 2, width: 38, minHeight: 40 } : { width: 28, height: 22 }),
        alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed || helpOpen ? colors.surface2 : undefined })}>
      <Icon name="Info" size={buttonText ? 15 : 12} color={helpOpen ? colors.accent : colors.foregroundMuted} />
    </Pressable>}
    </View>
    {helpOpen && help && <Text testID="rule-select-help" selectable style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{help}</Text>}
  </View>;
}

function SelectOptions({ menu, placement, theme, close }: { menu: OpenSelect; placement: MenuPlacement; theme: Theme; close(): void }) {
  const colors = theme.colors;
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  // Keep the last inspected help available when the pointer moves into its scroll area.
  const [hintValue, setHintValue] = useState(menu.value);
  const hintOption = menu.options.find(option => option.value === hintValue) ?? menu.options[0];
  const hint = hintOption?.description;
  // Reserve a full option row even in a short viewport. Long help remains scrollable.
  // Size against all options, so moving between descriptions never shifts a click target.
  const helpLines = Math.max(1, ...menu.options.map(option => Math.ceil(
    (option.label.length + (option.description?.length ?? 0) + 1) * 12 / Math.max(1, placement.width - 24))));
  const hintHeight = Math.max(20, Math.min(16 + helpLines * 16, 112, placement.maxHeight - optionHeight - 2, placement.maxHeight * 0.42));
  return <View testID="rule-select-options" style={{
    position: "absolute", ...placement, zIndex: 1, elevation: 6,
    borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: "hidden", backgroundColor: colors.surface0,
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.12), 0 4px 12px rgba(0, 0, 0, 0.14)",
  }}>
    <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false} style={{ minHeight: 0 }}>
      {menu.options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.label}
        accessibilityHint={option.description} accessibilityState={{ selected: option.value === menu.value }}
        onHoverIn={() => { setHovered(option.value); setFocused(undefined); setHintValue(option.value); }} onHoverOut={() => setHovered(undefined)}
        onFocus={() => { setFocused(option.value); setHovered(undefined); setHintValue(option.value); }} onBlur={() => setFocused(undefined)}
        onPress={() => { close(); menu.choose(option.value); }}
        style={({ pressed }) => ({ minHeight: optionHeight, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12,
          backgroundColor: pressed || hovered === option.value || focused === option.value || option.value === menu.value ? colors.surface1 : colors.surface0 })}>
        <View style={{ flex: 1, paddingVertical: 8, gap: 2 }}>
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{option.label}</Text>
          {option.subtitle && <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>{option.subtitle}</Text>}
        </View>
        {option.value === menu.value && <Text style={{ color: colors.accent }}>✓</Text>}
      </Pressable>)}
    </ScrollView>
    {hint && <ScrollView key={hintOption.value} testID="rule-select-hint" keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false}
      style={{ height: hintHeight, flexGrow: 0, flexShrink: 0, borderTopWidth: 1, borderColor: colors.border }}
      contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8 }}>
      <Text accessibilityLiveRegion="polite" selectable style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{hintOption.label + "：" + hint}</Text>
    </ScrollView>}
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
