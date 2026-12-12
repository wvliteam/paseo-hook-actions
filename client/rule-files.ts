// Native hosts do not expose DOM types. Keep file operations behind capability checks.
type LocalDocument = {
  createElement(tag: "input"): {
    type: string; accept: string; files: ArrayLike<{ text(): Promise<string> }> | null;
    onchange: () => void; click(): void;
  };
  createElement(tag: "a"): { href: string; download: string; click(): void };
};
const localDocument = (globalThis as unknown as { document?: LocalDocument }).document;
export const supportsLocalFiles = !!localDocument && typeof URL !== "undefined" && typeof URL.createObjectURL === "function";

export function downloadRules(json: string) {
  if (!localDocument) return;
  const link = localDocument.createElement("a");
  link.download = "paseo-hook-actions-rules.json";
  const options = { type: "application/json", lastModified: Date.now() };
  link.href = URL.createObjectURL(new Blob([json], options));
  try { link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000); }
}

export function pickRulesFile(receive: (text: string) => void, failed: () => void) {
  if (!localDocument) return;
  const input = localDocument.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try { receive(await file.text()); }
    catch { failed(); }
  };
  input.click();
}
