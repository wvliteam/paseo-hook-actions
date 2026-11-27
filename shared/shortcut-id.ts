import { z } from "zod";

// Older definitions were keyed by display name, which can contain non-ASCII text.
export const shortcutIdSchema = z.string().min(1).max(160);
export function shortcutIdFor(entry: { id?: string; name: string }): string {
  return entry.id ?? "legacy:" + entry.name;
}
export function newShortcutId() {
  return "action-" + (globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + "-" + Math.random().toString(36).slice(2));
}
