import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { withAlpha } from "./ui-primitives";
import { onEscape } from "./web";

type Source = "hover" | "focus" | "tooltip";
type AnchorBounds = { x: number; y: number; width: number; height: number };
type Target = { owner: View; text: string; testID: string; container?: View | null };
type Hint = Omit<Target, "container"> & {
  anchor: AnchorBounds;
  container?: AnchorBounds;
  viewportWidth: number;
  viewportHeight: number;
};

const HOVER_OPEN_DELAY_MS = 180;
const HOVER_WARM_WINDOW_MS = 400;
const HOVER_CLOSE_DELAY_MS = 200;

// The tooltip shares the editor's overlay rather than the menu's clipped scroll area.
export function useSelectTooltip(viewport: RefObject<View | null>, theme: PluginSurfaceProps["theme"]) {
  const [hint, setHint] = useState<Hint | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const activity = useRef<Record<Source, Target | null>>({ hover: null, focus: null, tooltip: null });
  const currentOwner = useRef<View | null>(null);
  const revision = useRef(0);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastShownAt = useRef(0);

  const clearTimers = useCallback(() => {
    clearTimeout(openTimer.current);
    clearTimeout(hideTimer.current);
  }, []);

  const dismiss = useCallback(() => {
    clearTimers();
    ++revision.current;
    currentOwner.current = null;
    activity.current.hover = null;
    activity.current.focus = null;
    activity.current.tooltip = null;
    setHint(null);
  }, [clearTimers]);

  const dismissForEscape = useCallback(() => {
    const focus = activity.current.focus;
    dismiss();
    activity.current.focus = focus;
  }, [dismiss]);

  useEffect(() => () => { clearTimers(); ++revision.current; }, [clearTimers]);
  const visible = !!hint;
  useEffect(() => visible ? onEscape(dismissForEscape, "overlay") : undefined, [visible, dismissForEscape]);

  const present = useCallback((target: Target) => {
    clearTimers();
    const { owner, container } = target;
    if (currentOwner.current !== owner) activity.current.tooltip = null;
    currentOwner.current = owner;
    const current = ++revision.current;
    viewport.current?.measureInWindow((vx, vy, vw, vh) => {
      if (current !== revision.current || vw <= 0 || vh <= 0) return;
      owner.measureInWindow((ax, ay, aw, ah) => {
        if (current !== revision.current) return;
        const anchor: AnchorBounds = { x: ax - vx, y: ay - vy, width: aw, height: ah };
        const commit = (containerBounds?: AnchorBounds) => {
          if (current !== revision.current) return;
          lastShownAt.current = Date.now();
          setSize({ width: 0, height: 0 });
          setHint({ ...target, anchor, container: containerBounds, viewportWidth: vw, viewportHeight: vh });
        };
        if (container) {
          container.measureInWindow((cx, cy, cw, ch) => {
            commit(cw > 0 && ch > 0 ? { x: cx - vx, y: cy - vy, width: cw, height: ch } : undefined);
          });
        } else {
          commit();
        }
      });
    });
  }, [clearTimers, viewport]);

  const show = useCallback((
    owner: View,
    text: string,
    testID: string,
    source: "hover" | "focus" | "press" = "hover",
    container?: View | null,
  ) => {
    const target: Target = { owner, text, testID, container };
    if (source !== "press") activity.current[source] = target;
    clearTimeout(hideTimer.current);
    clearTimeout(openTimer.current);
    const warm = !!currentOwner.current || Date.now() - lastShownAt.current < HOVER_WARM_WINDOW_MS;
    if (source !== "hover" || warm) {
      present(target);
      return;
    }
    openTimer.current = setTimeout(() => {
      if (activity.current.hover?.owner === owner) present(target);
    }, HOVER_OPEN_DELAY_MS);
  }, [present]);

  const hide = useCallback((owner: View, source: Source = "hover") => {
    if (activity.current[source]?.owner === owner) activity.current[source] = null;
    clearTimeout(openTimer.current);
    if (currentOwner.current !== owner) return;
    clearTimeout(hideTimer.current);
    if (Object.values(activity.current).some(target => target?.owner === owner)) return;
    hideTimer.current = setTimeout(() => {
      if (currentOwner.current !== owner || Object.values(activity.current).some(target => target?.owner === owner)) return;
      const fallback = activity.current.focus ?? activity.current.hover;
      if (fallback) { present(fallback); return; }
      currentOwner.current = null;
      lastShownAt.current = Date.now();
      ++revision.current;
      setHint(null);
    }, HOVER_CLOSE_DELAY_MS);
  }, [present]);

  const pad = 8;
  const gap = 6;
  const width = hint
    ? Math.min(hint.container ? Math.max(360, hint.container.width) : 360, Math.max(0, hint.viewportWidth - pad * 2))
    : 0;
  const baseMaxHeight = hint ? Math.min(200, Math.max(0, hint.viewportHeight - pad * 2)) : 0;
  let effectiveMaxHeight = baseMaxHeight;
  let height = Math.min(size.height || 72, effectiveMaxHeight);
  let left = pad;
  let top = pad;
  let suppressed = false;

  if (hint) {
    if (hint.container) {
      // Anchor option tooltips outside the dropdown menu (below first, then above) so options stay unobstructed.
      const c = hint.container;
      left = Math.max(pad, Math.min(c.x, hint.viewportWidth - width - pad));
      const belowMenuSpace = hint.viewportHeight - (c.y + c.height + gap) - pad;
      const aboveMenuSpace = c.y - gap - pad;
      if (belowMenuSpace >= height) {
        top = c.y + c.height + gap;
        effectiveMaxHeight = Math.min(baseMaxHeight, belowMenuSpace);
      } else if (aboveMenuSpace >= height) {
        effectiveMaxHeight = Math.min(baseMaxHeight, aboveMenuSpace);
        height = Math.min(size.height || 72, effectiveMaxHeight);
        top = c.y - gap - height;
      } else {
        // On ultra-short viewports, clamp to the side of the hovered row with more room so the row stays clickable.
        const belowRowSpace = hint.viewportHeight - (hint.anchor.y + hint.anchor.height + gap) - pad;
        const aboveRowSpace = hint.anchor.y - gap - pad;
        const useBelow = belowRowSpace >= aboveRowSpace;
        const sideSpace = useBelow ? belowRowSpace : aboveRowSpace;
        if (sideSpace < 36) {
          suppressed = true;
        } else {
          effectiveMaxHeight = Math.min(baseMaxHeight, sideSpace);
          height = Math.min(size.height || effectiveMaxHeight, effectiveMaxHeight);
          top = useBelow
            ? hint.anchor.y + hint.anchor.height + gap
            : Math.max(pad, hint.anchor.y - gap - height);
        }
      }
    } else {
      const a = hint.anchor;
      left = Math.max(pad, Math.min(a.x + a.width - width, hint.viewportWidth - width - pad));
      const below = a.y + a.height + gap;
      const above = a.y - gap - height;
      top = below + height <= hint.viewportHeight - pad
        ? below
        : above >= pad
          ? above
          : Math.max(pad, Math.min(below, hint.viewportHeight - height - pad));
    }
  }

  const colors = theme.colors;
  const overlay = hint && !suppressed && (
    <View
      testID={hint.testID}
      nativeID={hint.testID}
      {...(Platform.OS === "web" ? { id: hint.testID } : {})}
      role="tooltip"
      accessibilityLiveRegion="polite"
      onPointerEnter={() => { activity.current.tooltip = { owner: hint.owner, text: hint.text, testID: hint.testID }; clearTimeout(hideTimer.current); }}
      onPointerLeave={() => hide(hint.owner, "tooltip")}
      onAccessibilityEscape={dismissForEscape}
      onLayout={event => {
        const next = event.nativeEvent.layout;
        setSize(prev => prev.width === next.width && prev.height === next.height ? prev : { width: next.width, height: next.height });
      }}
      style={{
        position: "absolute",
        left,
        top,
        width,
        maxHeight: effectiveMaxHeight,
        zIndex: 2,
        elevation: 8,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 8,
        overflow: "hidden",
        backgroundColor: colors.surface0,
        boxShadow: `0 4px 14px ${withAlpha(colors.foreground, 0.16)}`,
      }}
    >
      <ScrollView
        key={hint.text}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        bounces={false}
        style={{ maxHeight: effectiveMaxHeight }}
        contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 10 }}
      >
        <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          {hint.text}
        </Text>
      </ScrollView>
    </View>
  );

  return { owner: hint?.owner, show, hide, dismiss, overlay };
}
