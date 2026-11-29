import { Platform } from "react-native";

export type PointerCoordinates = { pageX: number; pageY: number; clientX?: number; clientY?: number };

// RNW's measureInWindow uses viewport coordinates; page coordinates include document scrolling.
export function pointerInWindow(point: PointerCoordinates) {
  if (Platform.OS !== "web") return { x: point.pageX, y: point.pageY };
  const target = (globalThis as unknown as { window?: { scrollX: number; scrollY: number } }).window;
  return { x: point.clientX ?? point.pageX - (target?.scrollX ?? 0), y: point.clientY ?? point.pageY - (target?.scrollY ?? 0) };
}

// Keep DOM-only behavior isolated so the same editor remains safe on native.
export function onEscape(dismiss: () => void) {
  if (Platform.OS !== "web") return () => {};
  type KeyHandler = (event: { key: string; preventDefault(): void; stopPropagation(): void }) => void;
  const target = (globalThis as unknown as { window?: {
    addEventListener(type: "keydown", handler: KeyHandler, capture: boolean): void;
    removeEventListener(type: "keydown", handler: KeyHandler, capture: boolean): void;
  } }).window;
  const handle: KeyHandler = event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  };
  target?.addEventListener("keydown", handle, true);
  return () => target?.removeEventListener("keydown", handle, true);
}
