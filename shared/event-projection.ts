import type { Facts } from "./event-catalog";

// Permission projections distinguish missing data from unverifiable data. An invalid
// higher-priority source must never be replaced by a different candidate.
const INVALID = { invalid: true } as const;
type Invalid = typeof INVALID;
type PermissionFacts = Record<string, string | number | boolean | Invalid>;
export const PERMISSION_FIELDS_VERSION = 3;
const MAX_TEXT = 65536;
const MAX_OPTIONS = 256;
type Property = { state: "missing" } | { state: "invalid" } | { state: "value"; value: unknown };
function property(root: unknown, path: readonly string[]): Property {
  let value = root;
  for (const key of path) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return { state: "invalid" };
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) return { state: "missing" };
    if (!("value" in descriptor)) return { state: "invalid" };
    value = descriptor.value;
  }
  return { state: "value", value };
}
function permissionText(request: unknown, paths: readonly (readonly string[])[]): string | Invalid | undefined {
  for (const path of paths) {
    const candidate = property(request, path);
    if (candidate.state === "missing") continue;
    if (candidate.state === "invalid") return INVALID;
    return typeof candidate.value === "string" && candidate.value.length <= MAX_TEXT ? candidate.value : INVALID;
  }
}
export function permissionDetails(request: unknown): PermissionFacts {
  const result: PermissionFacts = {};
  const put = (key: string, value: string | Invalid | undefined) => { if (value !== undefined) result["request." + key] = value; };
  put("command", permissionText(request, [["detail", "command"], ["input", "command"], ["input", "cmd"]]));
  put("cwd", permissionText(request, [["detail", "cwd"], ["input", "cwd"], ["input", "workdir"]]));
  put("path", permissionText(request, [["detail", "filePath"], ["input", "file_path"], ["input", "filePath"], ["input", "path"]]));
  put("url", permissionText(request, [["detail", "url"], ["input", "url"]]));
  const url = result["request.url"];
  if (url !== undefined) {
    if (typeof url !== "string") put("domain", INVALID);
    else {
      try {
        const parsed = new URL(url);
        if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Unsupported URL protocol");
        put("domain", parsed.hostname);
      } catch { put("url", INVALID); put("domain", INVALID); }
    }
  }
  const actions = property(request, ["actions"]);
  if (actions.state !== "missing") {
    const names = ["optionIds", "optionLabels", "optionBehaviors", "optionCount"];
    const invalidate = () => { for (const name of names) result["request." + name] = INVALID; };
    if (actions.state !== "value" || !Array.isArray(actions.value) || actions.value.length > MAX_OPTIONS) invalidate();
    else {
      const rows: object[] = [];
      for (let i = 0; i < actions.value.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(actions.value, String(i));
        const row: unknown = descriptor && "value" in descriptor ? descriptor.value : undefined;
        if (!row || typeof row !== "object" || Array.isArray(row)) break;
        rows.push(row);
      }
      if (rows.length !== actions.value.length) invalidate();
      else {
        result["request.optionCount"] = rows.length;
        for (const [field, key] of [["optionIds", "id"], ["optionLabels", "label"], ["optionBehaviors", "behavior"]]) {
          const values: string[] = [];
          let size = 2;
          for (const row of rows) {
            const entry = property(row, [key]);
            if (entry.state !== "value" || typeof entry.value !== "string" || entry.value.length > MAX_TEXT ||
              (key === "behavior" && !["allow", "deny"].includes(entry.value))) break;
            size += JSON.stringify(entry.value).length + (values.length ? 1 : 0);
            if (size > MAX_TEXT) break;
            values.push(entry.value);
          }
          result["request." + field] = values.length === rows.length ? JSON.stringify(values) : INVALID;
        }
      }
    }
  }
  return result;
}

const cappedToolMessageFields = ["tool.callId", "tool.error.message", "tool.error.code", "tool.command", "tool.cwd", "tool.url", "tool.path"];

/** Matching uses full facts; action interpolation retains the old 4,000-character display budget. */
export function toolFailureActionFacts(facts: Facts): Facts {
  let messageFacts = facts;
  for (const key of cappedToolMessageFields) {
    const value = facts[key];
    if (typeof value !== "string" || value.length <= 4000) continue;
    if (messageFacts === facts) messageFacts = { ...facts };
    const last = value.charCodeAt(3999);
    messageFacts[key] = value.slice(0, last >= 0xd800 && last <= 0xdbff ? 3999 : 4000);
  }
  return messageFacts;
}

// Diagnostic text is display-only and never used as a permission fallback.
const get = (value: unknown, key: string): unknown => value && typeof value === "object"
  ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
const diagnosticText = (value: unknown) => typeof value === "string" && value.length <= MAX_TEXT ? value : undefined;
export function failedToolDetails(tool: unknown): Record<string, string | number | Invalid> {
  const result: Record<string, string | number | Invalid> = {};
  const detail = get(tool, "detail"), error = get(tool, "error");
  const put = (key: string, value: unknown) => {
    if (typeof value === "string") result["tool." + key] = value.length <= MAX_TEXT ? value : INVALID;
  };
  put("callId", get(tool, "callId"));
  put("error.message", typeof error === "string" ? error : get(error, "message"));
  const code = get(error, "code");
  if (typeof code === "string" || typeof code === "number") put("error.code", String(code));
  for (const key of ["command", "cwd", "url"]) put(key, get(detail, key));
  put("path", get(detail, "filePath"));
  const exit = get(detail, "exitCode");
  if (typeof exit === "number" && Number.isFinite(exit)) result["tool.exitCode"] = exit;
  const summary: string[] = [];
  let length = 2; // braces
  for (const key of ["type", "command", "cwd", "filePath", "url", "query"]) {
    const value = diagnosticText(get(detail, key));
    if (value === undefined) continue;
    const entry = JSON.stringify(key) + ":" + JSON.stringify(value.slice(0, 1000));
    const size = entry.length + (summary.length ? 1 : 0);
    if (length + size > 4000) continue;
    summary.push(entry);
    length += size;
  }
  result["tool.inputSummary"] = "{" + summary.join(",") + "}";
  return result;
}
