import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Platform, Pressable, View, type ViewStyle } from "react-native";
import { ruleDropTarget, type RuleFrame } from "./rule-order";
import { settingsTableActionSize } from "./settings-table";
import { isHovered, withAlpha } from "./ui-primitives";

type Drag = { id: string; offset: number; targetId: string; after: boolean; frames: RuleFrame[] };
type Session = { id: string; offset: number; frames: RuleFrame[] };

function gapBetween(frames: RuleFrame[], before: number) {
  const current = frames[before];
  const next = frames[before + 1];
  return current && next ? Math.max(0, next.y - current.y - current.height) : 0;
}

function gapAt(frames: RuleFrame[], index: number) {
  if (index > 0 && index < frames.length) return gapBetween(frames, index - 1);
  if (frames.length > 1) return gapBetween(frames, index === 0 ? 0 : frames.length - 2);
  return 0;
}

export function useRuleDrag(ids: string[], disabled: boolean, resetKey: string, onMove: (id: string, targetId: string) => void) {
  const rows = useRef(new Map<string, View>());
  const session = useRef<Session | null>(null);
  const latest = useRef({ ids, disabled, onMove });
  latest.current = { ids, disabled, onMove };
  const [drag, setDrag] = useState<Drag | null>(null);
  const cancel = () => { session.current = null; setDrag(null); };
  const idsKey = JSON.stringify(ids);
  useEffect(cancel, [idsKey, disabled, resetKey]);
  useEffect(() => () => { session.current = null; }, []);

  const update = (current: Session) => {
    if (session.current !== current) return;
    const target = ruleDropTarget(current.frames, current.id, current.offset);
    setDrag({ id: current.id, offset: target.offset, targetId: target.id, after: target.after, frames: [...current.frames] });
  };
  return {
    drag,
    register(id: string, node: View | null) {
      if (node) rows.current.set(id, node);
      else rows.current.delete(id);
    },
    start(id: string) {
      if (latest.current.disabled || latest.current.ids.length < 2 || session.current) return false;
      const current: Session = { id, offset: 0, frames: [] };
      session.current = current;
      setDrag({ id, offset: 0, targetId: id, after: false, frames: [] });
      const nodes = latest.current.ids.flatMap(rowId => {
        const node = rows.current.get(rowId);
        return node ? [{ id: rowId, node }] : [];
      });
      let remaining = nodes.length;
      for (const { id: rowId, node } of nodes) {
        node.measureInWindow((_x, y, _width, height) => {
          if (session.current !== current) return;
          if (height > 0) current.frames.push({ id: rowId, y, height });
          if (--remaining === 0) {
            current.frames.sort((a, b) => a.y - b.y);
            update(current);
          }
        });
      }
      return true;
    },
    move(offset: number) {
      const current = session.current;
      if (!current) return;
      current.offset = offset;
      update(current);
    },
    end(cancelled: boolean) {
      const current = session.current;
      session.current = null;
      setDrag(null);
      if (!current || cancelled || latest.current.disabled) return;
      const target = ruleDropTarget(current.frames, current.id, current.offset);
      if (target.id !== current.id) latest.current.onMove(current.id, target.id);
    },
    rowStyle(id: string, theme?: PluginSurfaceProps["theme"]): ViewStyle | undefined {
      const matchMedia = (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia;
      const reducedMotion = Platform.OS === "web" && !!matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      if (!drag) return undefined;
      if (drag.id === id) {
        const shadow = theme ? withAlpha(theme.colors.foreground, 0.16) : undefined;
        return {
          zIndex: 2, elevation: 6, opacity: 0.96,
          transform: [{ translateY: drag.offset }, ...(reducedMotion ? [] : [{ scale: 1.01 }])],
          ...(Platform.OS === "web" && shadow ? { boxShadow: `0 10px 28px ${shadow}` } as ViewStyle : undefined),
        };
      }
      const frames = drag.frames;
      const currentIdx = frames.findIndex(frame => frame.id === id);
      const sourceIdx = frames.findIndex(frame => frame.id === drag.id);
      const targetIdx = frames.findIndex(frame => frame.id === drag.targetId);
      if (currentIdx < 0 || sourceIdx < 0 || targetIdx < 0) return undefined;

      // Keep a full row-sized slot open as the insertion point moves. The dragged row
      // follows the pointer while every row it crosses moves out of its way.
      const insertion = targetIdx + (drag.after ? 1 : 0);
      const destination = insertion > sourceIdx ? insertion - 1 : insertion;
      const source = frames[sourceIdx];
      const gap = sourceIdx < destination
        ? gapBetween(frames, sourceIdx)
        : gapAt(frames, destination);
      const extent = source.height + gap;
      const shift = sourceIdx < destination && currentIdx > sourceIdx && currentIdx <= destination
        ? -extent
        : sourceIdx > destination && currentIdx >= destination && currentIdx < sourceIdx
          ? extent
          : 0;
      return {
        transform: [{ translateY: shift }],
        ...(Platform.OS === "web" && !reducedMotion
          ? { transition: "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)" } as ViewStyle
          : undefined),
      };
    },
  };
}

type HandleProps = {
  id: string;
  index: number;
  total: number;
  disabled: boolean;
  active: boolean;
  compact?: boolean;
  theme: PluginSurfaceProps["theme"];
  onChoosePosition(): void;
  onStart(): boolean;
  onMove(offset: number): void;
  onEnd(cancelled: boolean): void;
};

export function RuleOrderHandle(props: HandleProps) {
  const { tx, locale } = useI18n();
  const latest = useRef(props);
  latest.current = props;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gesture = useRef({ down: false, active: false, moved: false, mouse: false });
  const suppressClick = useRef(false);
  const clearTimer = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const finish = (cancelled: boolean) => {
    clearTimer();
    const current = gesture.current;
    if (!current.down) return;
    gesture.current = { down: false, active: false, moved: false, mouse: false };
    suppressClick.current = cancelled || current.active || current.moved;
    if (current.active) latest.current.onEnd(cancelled);
    // Web opens on the following click so a touch release cannot click through the new modal.
    else if (Platform.OS !== "web" && !cancelled && !current.moved && !latest.current.disabled) latest.current.onChoosePosition();
  };
  useEffect(() => { if (props.disabled) finish(true); }, [props.disabled]);
  useEffect(() => () => { clearTimer(); if (gesture.current.active) latest.current.onEnd(true); }, []);

  const responder = useMemo(() => {
    const activate = () => {
      clearTimer();
      const current = gesture.current;
      if (current.down && !latest.current.disabled) current.active = latest.current.onStart();
    };
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: () => !latest.current.disabled,
      onPanResponderGrant: event => {
        suppressClick.current = false;
        // React Native Web retains the original input type on its responder event.
        const type = (event.nativeEvent as typeof event.nativeEvent & { type?: string }).type;
        gesture.current = { down: true, active: false, moved: false, mouse: Platform.OS === "web" && !!type?.startsWith("mouse") };
        if (!gesture.current.mouse) timer.current = setTimeout(activate, 350);
      },
      onPanResponderStart: (_event, state) => { if (state.numberActiveTouches > 1) finish(true); },
      onPanResponderMove: (_event, state) => {
        const current = gesture.current;
        if (!current.down) return;
        if (state.numberActiveTouches > 1) { finish(true); return; }
        if (!current.active && Math.hypot(state.dx, state.dy) > (current.mouse ? 4 : 8)) {
          clearTimer();
          current.moved = true;
          if (current.mouse) activate();
        }
        if (current.active) latest.current.onMove(state.dy);
      },
      onPanResponderRelease: () => finish(false),
      onPanResponderTerminate: () => finish(true),
      onPanResponderTerminationRequest: () => !gesture.current.active,
      onShouldBlockNativeResponder: () => true,
    });
  }, []);
  // Only the handle owns the touch gesture; scrolling elsewhere stays host-owned.
  const position = tx("列表位置 {{p0}}，共 {{p1}} 条规则", { p0: props.index + 1, p1: props.total });
  const webStyle = Platform.OS === "web" ? ({ touchAction: "none", userSelect: "none", cursor: props.disabled ? "default" : props.active ? "grabbing" : "grab" } as unknown as ViewStyle) : undefined;
  return <View {...responder.panHandlers} style={webStyle}>
    <Pressable accessibilityRole="button" accessibilityLabel={tx("调整规则顺序 ") + props.id}
      accessibilityHint={tx("长按并上下拖动排序，轻点选择列表位置")} accessibilityState={{ disabled: props.disabled, selected: props.active }}
      accessibilityValue={{ text: position }}
      aria-selected={props.active} aria-disabled={props.disabled} aria-valuetext={position}
      disabled={props.disabled} onPress={event => {
        const detail = (event.nativeEvent as typeof event.nativeEvent & { detail?: number }).detail;
        if (!latest.current.disabled && (!suppressClick.current || detail === 0)) latest.current.onChoosePosition();
        suppressClick.current = false;
      }}
      style={state => {
        const hovered = isHovered(state);
        const size = settingsTableActionSize(props.compact);
        return {
          width: size,
          height: size,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 8,
          borderWidth: 1,
          borderColor: props.active ? props.theme.colors.accent : hovered ? props.theme.colors.border : "transparent",
          backgroundColor: props.active
            ? props.theme.colors.accent
            : state.pressed
              ? props.theme.colors.surface2
              : hovered
                ? props.theme.colors.surface1
                : "transparent",
          opacity: props.disabled ? 0.35 : 1,
        };
      }}>
      <Icon name="GripVertical" size={18} color={props.active ? props.theme.colors.accentForeground : props.theme.colors.foregroundMuted} />
    </Pressable>
  </View>;
}
