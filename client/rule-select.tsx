import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { PendingRuleInputContext, type PendingRuleInputs } from "./modal-dirty-guard";
import { useSelectTooltip } from "./select-tooltip";
import { calibrateReadableColor, isHovered, withAlpha } from "./ui-primitives";
import { onEscape } from "./web";

type Theme = PluginSurfaceProps["theme"];
export type SelectOption<Value extends string = string> = { value: Value; label: string; subtitle?: string; description?: string };
type MenuPlacement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };
type OpenSelect = { anchor: View; options: readonly SelectOption[]; value?: string; choose(value: string): void; focusOnOpen?: boolean };
const optionHeight = 44;
const menuHeightLimit = 280;
const MenuContext = createContext<{
  active: View | undefined;
  toggle(menu: OpenSelect): void;
  close(anchor?: View): void;
  tooltip: ReturnType<typeof useSelectTooltip>;
  revealErrorDetails?: () => void;
} | null>(null);

function useMenu() {
  const menu = useContext(MenuContext);
  if (!menu) throw new Error("RuleSelect requires a RuleEditorScroll");
  return menu;
}

const ignoreClose = () => {};
export function useCloseRuleMenu() { return useContext(MenuContext)?.close ?? ignoreClose; }
export function useRevealRuleErrorDetails() { return useContext(MenuContext)?.revealErrorDetails; }
export function useHasOpenRuleOverlay() {
  const menu = useContext(MenuContext);
  return !!menu?.active || !!menu?.tooltip.owner;
}

type MenuButtonProps<Value extends string> = {
  label: string;
  options: readonly SelectOption<Value>[];
  disabled?: boolean;
  onSelect(value: Value): void;
  theme: Theme;
};

type SelectionProps<Value extends string> = {
  value: Value;
  displayValue?: string;
  description?: string;
  showSelectedSubtitle?: boolean;
  wrapSelectedValue?: boolean;
};

type ActionMenuProps<Value extends string> = MenuButtonProps<Value> & {
  accessibilityLabel?: string;
};

export function RuleSelect<Value extends string>(props: MenuButtonProps<Value> & SelectionProps<Value>) {
  return <RuleMenuTrigger {...props} />;
}

export function ActionMenuButton<Value extends string>(props: ActionMenuProps<Value>) {
  return <RuleMenuTrigger {...props} />;
}

function RuleMenuTrigger<Value extends string>({
  label, value, displayValue, description, accessibilityLabel, options, disabled = false,
  showSelectedSubtitle = true, wrapSelectedValue = false, onSelect, theme,
}: MenuButtonProps<Value> & Partial<SelectionProps<Value>> & { accessibilityLabel?: string }) {
  const { tx } = useI18n();
  const menu = useMenu();
  const anchor = useRef<View>(null);
  const helpAnchor = useRef<View>(null);
  const open = !!anchor.current && menu.active === anchor.current;
  const actionMenu = value === undefined;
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

  const chevron = <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
    <Icon name="ChevronDown" size={14} color={colors.foregroundMuted} />
  </View>;
  const selectLabel = <Text numberOfLines={1} style={{
    color: colors.foregroundMuted, fontSize: 11, fontWeight: "500", lineHeight: 14,
    ...(wrapSelectedValue ? { flex: 1, minWidth: 0 } : undefined),
  }}>{label}</Text>;
  return <View style={{ width: "100%", minWidth: 0, gap: 6 }}>
    <View style={{ position: "relative", minWidth: 0 }}>
    <Pressable ref={anchor} collapsable={false} testID="rule-select-trigger" accessibilityRole="button"
    accessibilityLabel={actionMenu ? accessibilityLabel ?? label : label + ": " + (selected?.label ?? displayValue ?? value)} accessibilityHint={help}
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
        paddingLeft: 12,
        paddingRight: help ? 48 : 12,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderStyle: actionMenu ? "dashed" : "solid",
        borderColor: open ? colors.accent : hovered && !disabled ? colors.foregroundMuted : colors.border,
        backgroundColor: state.pressed ? colors.surface2 : actionMenu && hovered ? colors.surface1 : colors.surface0,
        opacity: disabled ? 0.45 : 1,
      };
    }}>
    {actionMenu ? (
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 }}>
        <Icon name="Plus" size={15} color={colors.foreground} />
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{label}</Text>
      </View>
    ) : (
      <View style={{ minWidth: 0, gap: 2 }}>
        {wrapSelectedValue
          ? <View style={{ minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4 }}>{selectLabel}{chevron}</View>
          : selectLabel}
        <View style={{ minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text testID={wrapSelectedValue ? "rule-select-selected-value" : undefined} numberOfLines={wrapSelectedValue ? undefined : 1} style={{
            flex: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 18,
            ...(wrapSelectedValue && Platform.OS === "web" ? { overflowWrap: "anywhere" } : undefined),
          }}>{displayValue ?? selected?.label ?? (value || tx("请选择"))}</Text>
          {!wrapSelectedValue && chevron}
        </View>
        {showSelectedSubtitle && selected?.subtitle && <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>{selected.subtitle}</Text>}
      </View>
    )}
    </Pressable>
    {help && <Pressable ref={helpAnchor} collapsable={false} accessibilityRole="button" accessibilityLabel={label + tx("说明")} hitSlop={4}
      accessibilityHint={tx("查看当前选项的完整说明")}
      accessibilityState={{ expanded: helpOpen }} aria-expanded={helpOpen}
      {...(Platform.OS === "web" && helpOpen ? { "aria-describedby": "rule-select-help" } : {})}
      onHoverIn={() => showHelp("hover")} onHoverOut={() => hideHelp("hover")}
      onFocus={() => showHelp("focus")} onBlur={() => hideHelp("focus")} onPress={() => showHelp("press")}
      style={({ pressed }) => ({ position: "absolute", right: 0, top: 0, width: 44, height: 44,
        alignItems: "center", justifyContent: "center", borderRadius: 8, backgroundColor: pressed || helpOpen ? colors.surface2 : undefined })}>
      <Icon name="Info" size={14} color={helpOpen ? colors.accent : colors.foregroundMuted} />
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
        accessibilityHint={option.description} accessibilityState={menu.value === undefined ? undefined : { selected: option.value === menu.value }}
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
        {option.value === menu.value && <Text style={{ color: colors.accent, fontSize: 13 }}>✓</Text>}
      </Pressable>)}
    </ScrollView>
  </View>;
}

export function RuleEditorScroll({ theme, compact = false, testID, header, footer, errorDetails, pendingInputs, children }: {
  theme: Theme; compact?: boolean; testID?: string; header?: ReactNode; footer?: ReactNode;
  errorDetails?: string; pendingInputs?: PendingRuleInputs; children: ReactNode;
}) {
  const viewport = useRef<View>(null);
  const scroll = useRef<ScrollView>(null);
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
    }, "overlay");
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
  const lastScrollOffset = useRef({ x: 0, y: 0 });
  const syncScrollOffset = useCallback(() => {
    if (Platform.OS !== "web") return;
    const node = (scroll.current as unknown as { getScrollableNode?: () => { scrollLeft?: number; scrollTop?: number } | null } | null)?.getScrollableNode?.();
    if (node) lastScrollOffset.current = { x: node.scrollLeft ?? 0, y: node.scrollTop ?? 0 };
  }, []);
  const menuTooltip = {
    ...tooltip,
    show: (...args: Parameters<typeof tooltip.show>) => {
      syncScrollOffset();
      tooltip.show(...args);
    },
  };
  const handleScroll = (event: { nativeEvent?: { contentOffset?: { x: number; y: number } } }) => {
    const offset = event.nativeEvent?.contentOffset;
    if (offset) {
      if (offset.x === lastScrollOffset.current.x && offset.y === lastScrollOffset.current.y) return;
      lastScrollOffset.current = { x: offset.x, y: offset.y };
    }
    updateMenuPosition();
  };
  const showErrorDetails = useCallback(() => {
    close();
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [close]);
  const previousError = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (errorDetails && errorDetails !== previousError.current) showErrorDetails();
    previousError.current = errorDetails;
  }, [errorDetails, showErrorDetails]);
  const revealErrorDetails = errorDetails ? showErrorDetails : undefined;
  return <MenuContext.Provider value={{ active: openSelect?.anchor, toggle, close, tooltip: menuTooltip, revealErrorDetails }}>
    <PendingRuleInputContext.Provider value={pendingInputs ?? null}>
    <View ref={viewport} collapsable={false} testID={testID} onLayout={updateMenuPosition} style={{ flex: 1, minHeight: 0, position: "relative" }}>
      {header && (
        <View
          testID="rule-editor-header"
          onStartShouldSetResponder={() => !!openSelect}
          onResponderRelease={() => close()}
          style={{
            flexShrink: 0,
            paddingHorizontal: compact ? 16 : 24,
            paddingVertical: compact ? 10 : 12,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            gap: 8,
          }}
        >
          {header}
        </View>
      )}
      <ScrollView ref={scroll} testID="rule-editor-scroll" style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: compact ? 16 : 24 }}
        keyboardShouldPersistTaps="handled" scrollEventThrottle={16} onContentSizeChange={updateMenuPosition} onScroll={handleScroll}>
        <View style={{ gap: 16 }} onStartShouldSetResponder={() => !!openSelect} onResponderRelease={() => close()}>
          {!!errorDetails && (
            <View testID="rule-editor-error-details" style={{
              minWidth: 0, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: withAlpha(theme.colors.statusDanger, 0.4),
              backgroundColor: theme.colors.surface0,
            }}>
              <Text selectable style={{
                color: calibrateReadableColor(theme.colors.statusDanger, theme.colors.surface0), fontSize: 12, lineHeight: 18,
                ...(Platform.OS === "web" ? { overflowWrap: "anywhere" } : undefined),
              }}>{errorDetails}</Text>
            </View>
          )}
          {children}
        </View>
      </ScrollView>
      {footer && (
        <View
          testID="rule-editor-footer"
          onStartShouldSetResponder={() => !!openSelect}
          onResponderRelease={() => close()}
          style={{
            flexShrink: 0,
            paddingHorizontal: compact ? 16 : 24,
            paddingTop: 12,
            paddingBottom: compact ? 14 : 18,
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            gap: 10,
          }}
        >
          {footer}
        </View>
      )}
      {openSelect && placement && <SelectOptions menu={openSelect} placement={placement} theme={theme} close={close} />}
      {tooltip.overlay}
    </View>
    </PendingRuleInputContext.Provider>
  </MenuContext.Provider>;
}
