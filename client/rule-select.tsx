import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { useSelectTooltip } from "./select-tooltip";
import { isHovered, withAlpha } from "./ui-primitives";
import { onEscape } from "./web";

type Theme = PluginSurfaceProps["theme"];
export type SelectOption<Value extends string = string> = { value: Value; label: string; subtitle?: string; description?: string };
type MenuPlacement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };
type OpenSelect = { anchor: View; options: readonly SelectOption[]; value: string; choose(value: string): void; focusOnOpen?: boolean };
const optionHeight = 44;
const menuHeightLimit = 280;
const MenuContext = createContext<{
  active: View | undefined;
  toggle(menu: OpenSelect): void;
  close(anchor?: View): void;
  tooltip: ReturnType<typeof useSelectTooltip>;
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
  const { tx } = useI18n();
  const menu = useMenu();
  const anchor = useRef<View>(null);
  const helpAnchor = useRef<View>(null);
  const open = !!anchor.current && menu.active === anchor.current;
  const selected = options.find(option => option.value === value);
  const help = selected?.description ?? description;
  const helpOpen = !!helpAnchor.current && menu.tooltip.owner === helpAnchor.current;
  const showHelp = (source: "hover" | "focus" | "press") => {
    if (help && helpAnchor.current) menu.tooltip.show(helpAnchor.current, help, "rule-select-help", source);
  };
  const hideHelp = (source: "hover" | "focus") => { if (helpAnchor.current) menu.tooltip.hide(helpAnchor.current, source); };
  const colors = theme.colors;
  const onChoose = useRef(onSelect);
  const current = useRef({ options, value });
  current.current = { options, value };
  useLayoutEffect(() => { onChoose.current = onSelect; }, [onSelect]);
  useEffect(() => {
    const node = anchor.current;
    if (disabled && node) menu.close(node);
    return () => { if (node) menu.close(node); };
  }, [disabled, menu.close]);

  const openMenu = (focusOnOpen = false) => {
    menu.tooltip.dismiss();
    if (anchor.current) {
      menu.toggle({
        anchor: anchor.current,
        // The overlay outlives this render; keep its labels and selection current.
        get options() { return current.current.options; },
        get value() { return current.current.value; },
        focusOnOpen,
        choose: id => {
          const option = current.current.options.find(item => item.value === id);
          if (option) onChoose.current(option.value);
        },
      });
    }
  };

  const triggerKeyProps = Platform.OS === "web" ? {
    onKeyDown: (event: KeyboardEvent) => {
      if (disabled) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!open) openMenu(true);
        else {
          // Move focus into the already-open option list.
          const first = (globalThis as unknown as { document?: { querySelector(s: string): { focus?: () => void } | null } })
            .document?.querySelector('[data-testid="rule-select-options"] [role="button"], [data-testid="rule-select-options"] button');
          first?.focus?.();
        }
      }
    },
  } : {};

  return <View style={{ width: "100%", minWidth: 0, gap: 6 }}>
    <View style={{ position: "relative", minWidth: 0 }}>
    <Pressable ref={anchor} collapsable={false} testID="rule-select-trigger" accessibilityRole="button"
    accessibilityLabel={buttonText ?? (label + ": " + (selected?.label ?? displayValue ?? value))} accessibilityHint={help}
    accessibilityState={{ disabled, expanded: open }} aria-expanded={open} disabled={disabled}
    {...triggerKeyProps}
    onPress={() => openMenu(false)}
    style={state => {
      const hovered = isHovered(state);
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
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{buttonText ?? displayValue ?? selected?.label ?? (value || tx("请选择"))}</Text>
        <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
          <Icon name="ChevronDown" size={14} color={colors.foregroundMuted} />
        </View>
      </View>
      {!buttonText && showSelectedSubtitle && selected?.subtitle && <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>{selected.subtitle}</Text>}
    </View>
    </Pressable>
    {help && <Pressable ref={helpAnchor} collapsable={false} accessibilityRole="button" accessibilityLabel={label + tx("说明")} hitSlop={4}
      accessibilityHint={tx("查看当前选项的完整说明")}
      accessibilityState={{ expanded: helpOpen }} aria-expanded={helpOpen}
      {...(Platform.OS === "web" && helpOpen ? { "aria-describedby": "rule-select-help" } : {})}
      onHoverIn={() => showHelp("hover")} onHoverOut={() => hideHelp("hover")}
      onFocus={() => showHelp("focus")} onBlur={() => hideHelp("focus")} onPress={() => showHelp("press")}
      style={({ pressed }) => ({ position: "absolute", right: 2, top: 2, ...(buttonText ? { bottom: 2, width: 38, minHeight: 40 } : { width: 28, height: 22 }),
        alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed || helpOpen ? colors.surface2 : undefined })}>
      <Icon name="Info" size={buttonText ? 15 : 12} color={helpOpen ? colors.accent : colors.foregroundMuted} />
    </Pressable>}
    </View>
  </View>;
}

function SelectOptions({ menu, placement, theme, close }: { menu: OpenSelect; placement: MenuPlacement; theme: Theme; close(): void }) {
  const colors = theme.colors;
  const { tooltip } = useMenu();
  const menuRef = useRef<View>(null);
  const rows = useRef(new Map<string, View>());
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();

  const focusIndex = useCallback((index: number) => {
    const target = menu.options[index];
    if (!target) return;
    const node = rows.current.get(target.value);
    (node as unknown as { focus?: () => void } | null)?.focus?.();
  }, [menu.options]);

  useEffect(() => {
    if (!menu.focusOnOpen || !menu.options.length) return;
    const selectedIdx = Math.max(0, menu.options.findIndex(item => item.value === menu.value));
    const timer = setTimeout(() => focusIndex(selectedIdx), 0);
    return () => clearTimeout(timer);
  }, [menu, focusIndex]);

  const inspect = (option: SelectOption, source: "hover" | "focus") => {
    const row = rows.current.get(option.value);
    if (row && option.description) tooltip.show(row, option.label + "：" + option.description, "rule-select-hint", source, menuRef.current);
    else tooltip.dismiss();
  };
  const leave = (value: string, source: "hover" | "focus") => { const row = rows.current.get(value); if (row) tooltip.hide(row, source); };
  const restoreAnchorFocus = () => {
    (menu.anchor as unknown as { focus?: () => void } | null)?.focus?.();
  };

  return <View ref={menuRef} collapsable={false} testID="rule-select-options" style={{
    position: "absolute", ...placement, zIndex: 1, elevation: 6,
    borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: "hidden", backgroundColor: colors.surface0,
    boxShadow: `0 1px 3px ${withAlpha(colors.foreground, 0.12)}, 0 4px 12px ${withAlpha(colors.foreground, 0.14)}`,
  }}>
    <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false} style={{ minHeight: 0 }} onScrollBeginDrag={tooltip.dismiss}>
      {menu.options.map((option, index) => <Pressable key={option.value} ref={node => { if (node) rows.current.set(option.value, node); else rows.current.delete(option.value); }}
        collapsable={false} accessibilityRole="button" accessibilityLabel={option.label}
        accessibilityHint={option.description} accessibilityState={{ selected: option.value === menu.value }}
        {...(Platform.OS === "web" ? {
          onKeyDown: (event: KeyboardEvent) => {
            if (!menu.options.length) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              focusIndex((index + 1) % menu.options.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              focusIndex((index - 1 + menu.options.length) % menu.options.length);
            } else if (event.key === "Home") {
              event.preventDefault();
              focusIndex(0);
            } else if (event.key === "End") {
              event.preventDefault();
              focusIndex(menu.options.length - 1);
            }
          },
        } : {})}
        onHoverIn={() => { setHovered(option.value); inspect(option, "hover"); }}
        onHoverOut={() => { setHovered(undefined); leave(option.value, "hover"); }}
        onFocus={() => { setFocused(option.value); inspect(option, "focus"); }}
        onBlur={() => { setFocused(undefined); leave(option.value, "focus"); }}
        onPress={() => { close(); menu.choose(option.value); restoreAnchorFocus(); }}
        style={({ pressed }) => ({ minHeight: optionHeight, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12,
          backgroundColor: pressed || hovered === option.value || focused === option.value || option.value === menu.value ? colors.surface1 : colors.surface0 })}>
        <View style={{ flex: 1, paddingVertical: 8, gap: 2 }}>
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{option.label}</Text>
          {option.subtitle && <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>{option.subtitle}</Text>}
        </View>
        {option.value === menu.value && <Text style={{ color: colors.accent }}>✓</Text>}
      </Pressable>)}
    </ScrollView>
  </View>;
}

export function RuleEditorScroll({ theme, compact = false, testID, children }: { theme: Theme; compact?: boolean; testID?: string; children: ReactNode }) {
  const viewport = useRef<View>(null);
  const tooltip = useSelectTooltip(viewport, theme);
  const { locale } = useI18n();
  // Hint text is captured on hover or focus. A language change may leave layout unchanged.
  useLayoutEffect(() => { tooltip.dismiss(); }, [locale, tooltip.dismiss]);
  const measureMenu = useRef<(() => void) | null>(null);
  const [openSelect, setOpenSelect] = useState<OpenSelect | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const close = useCallback((anchor?: View) => {
    tooltip.dismiss();
    setOpenSelect(current => !anchor || current?.anchor === anchor ? null : current);
  }, [tooltip.dismiss]);
  const toggle = (menu: OpenSelect) => {
    tooltip.dismiss();
    setPlacement(null);
    setOpenSelect(current => current?.anchor === menu.anchor ? null : menu);
  };

  // Close an open dropdown on Escape before letting the enclosing modal handle it.
  const menuOpenWithoutTooltip = !!openSelect && !tooltip.owner;
  useEffect(() => {
    if (!menuOpenWithoutTooltip || !openSelect) return;
    const anchor = openSelect.anchor;
    return onEscape(() => {
      close(anchor);
      (anchor as unknown as { focus?: () => void } | null)?.focus?.();
    });
  }, [menuOpenWithoutTooltip, openSelect, close]);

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

  const updateMenuPosition = () => { tooltip.dismiss(); measureMenu.current?.(); };
  return <MenuContext.Provider value={{ active: openSelect?.anchor, toggle, close, tooltip }}>
    <View ref={viewport} collapsable={false} testID={testID} onLayout={updateMenuPosition} style={{ flex: 1, minHeight: 0, position: "relative" }}>
      <ScrollView testID="rule-editor-scroll" style={{ flex: 1 }} contentContainerStyle={{ padding: compact ? 16 : 24 }}
        keyboardShouldPersistTaps="handled" scrollEventThrottle={16} onContentSizeChange={updateMenuPosition} onScroll={updateMenuPosition}>
        <View style={{ gap: 16 }} onStartShouldSetResponder={() => !!openSelect} onResponderRelease={() => close()}>
          {children}
        </View>
      </ScrollView>
      {openSelect && placement && <SelectOptions menu={openSelect} placement={placement} theme={theme} close={close} />}
      {tooltip.overlay}
    </View>
  </MenuContext.Provider>;
}
