import { Platform } from "react-native";

export type PointerCoordinates = { pageX: number; pageY: number; clientX?: number; clientY?: number };

// RNW's measureInWindow uses viewport coordinates; page coordinates include document scrolling.
export function pointerInWindow(point: PointerCoordinates) {
  if (Platform.OS !== "web") return { x: point.pageX, y: point.pageY };
  const target = (globalThis as unknown as { window?: { scrollX: number; scrollY: number } }).window;
  return { x: point.clientX ?? point.pageX - (target?.scrollX ?? 0), y: point.clientY ?? point.pageY - (target?.scrollY ?? 0) };
}

type EscapeKeyHandler = (event: { key: string; preventDefault(): void; stopPropagation(): void }) => void;
type EscapeWindow = {
  addEventListener(type: "keydown", handler: EscapeKeyHandler, capture: boolean): void;
  removeEventListener(type: "keydown", handler: EscapeKeyHandler, capture: boolean): void;
};

const escapeStack: Array<{ dismiss: () => void; layer: "overlay" | "base" }> = [];
let attachedEscapeWindow: EscapeWindow | null = null;

const handleStackedEscape: EscapeKeyHandler = event => {
  if (event.key !== "Escape" || escapeStack.length === 0) return;
  event.preventDefault();
  event.stopPropagation();
  for (let i = escapeStack.length - 1; i >= 0; i--) {
    if (escapeStack[i].layer === "overlay") {
      escapeStack[i].dismiss();
      return;
    }
  }
  escapeStack[escapeStack.length - 1].dismiss();
};

// Keep DOM-only behavior isolated so the same editor remains safe on native.
// Uses a LIFO stack so the topmost active overlay/prompt handles Escape exclusively.
export function onEscape(dismiss: () => void, layer: "overlay" | "base" = "base") {
  if (Platform.OS !== "web") return () => {};
  const target = (globalThis as unknown as { window?: EscapeWindow }).window;
  if (!target) return () => {};
  const entry = { dismiss, layer };
  escapeStack.push(entry);
  if (attachedEscapeWindow !== target) {
    attachedEscapeWindow?.removeEventListener("keydown", handleStackedEscape, true);
    target.addEventListener("keydown", handleStackedEscape, true);
    attachedEscapeWindow = target;
  }
  return () => {
    const index = escapeStack.lastIndexOf(entry);
    if (index >= 0) escapeStack.splice(index, 1);
    if (escapeStack.length === 0 && attachedEscapeWindow) {
      attachedEscapeWindow.removeEventListener("keydown", handleStackedEscape, true);
      attachedEscapeWindow = null;
    }
  };
}
