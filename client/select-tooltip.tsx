import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ScrollView, Text, View } from "react-native";
import { onEscape, pointerInWindow, type PointerCoordinates } from "./web";

type Source = "hover" | "focus" | "tooltip";
type Target = { owner: View; text: string; testID: string; point?: { x: number; y: number } };
type Hint = Target & { x: number; y: number; width: number; height: number; anchored: boolean };

// The tooltip shares the editor's overlay rather than the menu's clipped scroll area.
export function useSelectTooltip(viewport: RefObject<View | null>, theme: PluginSurfaceProps["theme"]) {
  const [hint, setHint] = useState<Hint | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const bounds = useRef({ x: 0, y: 0 });
  const activity = useRef<Record<Source, Target | null>>({ hover: null, focus: null, tooltip: null });
  const currentOwner = useRef<View | null>(null);
  const revision = useRef(0);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keep = useCallback(() => { clearTimeout(hideTimer.current); }, []);
  const dismiss = useCallback(() => {
    keep();
    ++revision.current;
    currentOwner.current = null;
    activity.current.hover = null;
    activity.current.focus = null;
    activity.current.tooltip = null;
    setHint(null);
  }, [keep]);
  const dismissForEscape = useCallback(() => {
    const focus = activity.current.focus;
    dismiss();
    activity.current.focus = focus;
  }, [dismiss]);
  useEffect(() => () => { keep(); ++revision.current; }, [keep]);
  const visible = !!hint;
  useEffect(() => visible ? onEscape(dismissForEscape) : undefined, [visible, dismissForEscape]);

  const present = useCallback((target: Target) => {
    keep();
    const { owner, point } = target;
    if (currentOwner.current !== owner) activity.current.tooltip = null;
    currentOwner.current = owner;
    const current = ++revision.current;
    viewport.current?.measureInWindow((x, y, width, height) => {
      if (current !== revision.current || width <= 0 || height <= 0) return;
      bounds.current = { x, y };
      const display = (px: number, py: number) => {
        if (current !== revision.current) return;
        setSize({ width: 0, height: 0 });
        setHint({ ...target, x: px - x, y: py - y, width, height, anchored: !point });
      };
      if (point) display(point.x, point.y);
      else owner.measureInWindow((ax, ay, aw, ah) => display(ax + aw, ay + ah));
    });
  }, [keep, viewport]);
  const show = useCallback((owner: View, text: string, testID: string, point?: PointerCoordinates, source: "hover" | "focus" | "press" = "hover") => {
    const target = { owner, text, testID, point: point && pointerInWindow(point) };
    if (source !== "press") activity.current[source] = target;
    present(target);
  }, [present]);
  const move = useCallback((owner: View, point: PointerCoordinates) => {
    const pointer = pointerInWindow(point);
    if (activity.current.hover?.owner === owner) activity.current.hover.point = pointer;
    const x = pointer.x - bounds.current.x;
    const y = pointer.y - bounds.current.y;
    setHint(current => current?.owner === owner && !current.anchored ? { ...current, x, y } : current);
  }, []);
  const hide = useCallback((owner: View, source: Source = "hover") => {
    if (activity.current[source]?.owner === owner) activity.current[source] = null;
    if (currentOwner.current !== owner) return;
    keep();
    if (Object.values(activity.current).some(target => target?.owner === owner)) return;
    hideTimer.current = setTimeout(() => {
      if (currentOwner.current !== owner || Object.values(activity.current).some(target => target?.owner === owner)) return;
      const fallback = activity.current.focus ?? activity.current.hover;
      if (fallback) { present(fallback); return; }
      currentOwner.current = null;
      ++revision.current;
      setHint(null);
    }, 140);
  }, [keep, present]);

  const width = hint ? Math.min(360, Math.max(0, hint.width - 16)) : 0;
  const maxHeight = hint ? Math.min(240, Math.max(0, hint.height - 16)) : 0;
  const height = Math.min(size.height || maxHeight, maxHeight);
  const left = hint ? Math.max(8, Math.min(hint.x + 14 + width <= hint.width - 8 ? hint.x + 14 : hint.x - width - 14, hint.width - width - 8)) : 0;
  const top = hint ? Math.max(8, Math.min(hint.y + 14 + height <= hint.height - 8 ? hint.y + 14 : hint.y - height - 14, hint.height - height - 8)) : 0;
  const colors = theme.colors;
  const overlay = hint && <View testID={hint.testID} role="tooltip" accessibilityLiveRegion="polite"
    onPointerEnter={() => { activity.current.tooltip = hint; keep(); }}
    onPointerLeave={() => hide(hint.owner, "tooltip")} onAccessibilityEscape={dismissForEscape}
    onLayout={event => { const { width, height } = event.nativeEvent.layout; setSize({ width, height }); }}
    style={{ position: "absolute", left, top, width, maxHeight, zIndex: 2, elevation: 8,
      borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: "hidden", backgroundColor: colors.surface0,
      boxShadow: "0 2px 8px rgba(0, 0, 0, 0.16)" }}>
    <ScrollView key={hint.text} keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false} style={{ maxHeight }}
      contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 10 }}>
      <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{hint.text}</Text>
    </ScrollView>
  </View>;
  return { owner: hint?.owner, show, move, hide, dismiss, overlay };
}
