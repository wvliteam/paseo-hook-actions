import { MAX_RULE_IMPORT_BYTES, RULE_IMPORT_TOO_LARGE, ruleImportFits } from "./rule-import-budget";

// Native hosts do not expose DOM types. Keep file operations behind capability checks.
type LocalDocument = {
  createElement(tag: "input"): {
    type: string; accept: string; files: ArrayLike<{ size: number; text(): Promise<string> }> | null;
    onchange: () => void; click(): void;
  };
  createElement(tag: "a"): { href: string; download: string; click(): void };
};
const localDocument = (globalThis as unknown as { document?: LocalDocument }).document;
export const supportsLocalFiles = !!localDocument && typeof URL !== "undefined" && typeof URL.createObjectURL === "function";

export function downloadRules(json: string) {
  downloadJson(json, "paseo-hook-actions-rules.json");
}

export function downloadJson(json: string, filename: string) {
  if (!localDocument) return;
  const link = localDocument.createElement("a");
  link.download = filename;
  const options = { type: "application/json", lastModified: Date.now() };
  link.href = URL.createObjectURL(new Blob([json], options));
  try { link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000); }
}

export function pickRulesFile(receive: (text: string) => void, failed: (message?: string) => void) {
  if (!localDocument) return;
  const input = localDocument.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > MAX_RULE_IMPORT_BYTES) { failed(RULE_IMPORT_TOO_LARGE); return; }
    try {
      const text = await file.text();
      if (!ruleImportFits(text)) { failed(RULE_IMPORT_TOO_LARGE); return; }
      receive(text);
    }
    catch { failed(); }
  };
  input.click();
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    const clip = (globalThis as { navigator?: { clipboard?: { writeText?(value: string): Promise<void> } } }).navigator?.clipboard;
    if (clip?.writeText) {
      await clip.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  return false;
}
