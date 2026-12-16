// Keep the file, clipboard, and parser on the same conservative input budget.
export const MAX_RULE_IMPORT_BYTES = 8 * 1024 * 1024;
export const RULE_IMPORT_TOO_LARGE = "规则 JSON 不能超过 8 MiB。请分批导入。";

export function ruleImportFits(text: string) {
  if (text.length > MAX_RULE_IMPORT_BYTES) return false;
  // TextEncoder is not guaranteed by native hosts.
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes++;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      i++;
      bytes += 4;
    } else bytes += 3;
    if (bytes > MAX_RULE_IMPORT_BYTES) return false;
  }
  return true;
}

export const RULE_IMPORT_TOO_DEEP = "规则 JSON 的嵌套层数过多。";

export function ruleImportDepthFits(text: string) {
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === "\\") index++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{" || char === "[") {
      if (++depth > 64) return false;
    } else if (char === "}" || char === "]") depth--;
  }
  return true; // JSON.parse still owns syntax validation.
}
