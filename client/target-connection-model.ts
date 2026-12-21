export type ConnectionValue = string | { env: string };
export type KvKind = "headers" | "env";
export type KvValueMode = "fixed" | "env";

export type KvRow = {
  id: number;
  name: string;
  mode: KvValueMode;
  value: string;
};

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const MANAGED_HEADERS = new Set(["host", "content-length", "connection", "idempotency-key"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isEnvReference(value: unknown): value is { env: string } {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === "env" && typeof value.env === "string";
}

export function canUseArgsForm(value: unknown): value is string[] | undefined {
  return value === undefined || (Array.isArray(value) && value.every(item => typeof item === "string"));
}

export function canUseKvForm(value: unknown): value is Record<string, ConnectionValue> | undefined {
  if (value === undefined) return true;
  if (!isPlainObject(value)) return false;
  return Object.values(value).every(entry => typeof entry === "string" || isEnvReference(entry));
}

export function recordToKvRows(record: Record<string, ConnectionValue> | undefined, startId = 1): KvRow[] {
  if (!record) return [];
  return Object.entries(record).map(([name, entry], index) => (
    typeof entry === "string"
      ? { id: startId + index, name, mode: "fixed", value: entry }
      : { id: startId + index, name, mode: "env", value: entry.env }
  ));
}

export type KvRowIssue = {
  field: "name" | "value";
  message: string;
};

function kvReservedNameIssue(name: string): string | undefined {
  // Zod's record parser drops this own key, so it cannot be saved losslessly.
  if (name === "__proto__") return "请求头和环境变量不能使用 __proto__ 作为名称。";
}

export function kvJsonIssue(value: unknown): string | undefined {
  if (!isPlainObject(value)) return;
  for (const name of Object.keys(value)) {
    const issue = kvReservedNameIssue(name);
    if (issue) return issue;
  }
}

export function validateKvRows(
  rows: readonly KvRow[],
  kind: KvKind,
  options: { targetKind?: "webhook" | "mcp" } = {},
): Map<number, KvRowIssue> {
  const issues = new Map<number, KvRowIssue>();
  const seen = new Map<string, number[]>();

  for (const row of rows) {
    const key = kind === "headers" ? row.name.toLowerCase() : row.name;
    if (row.name.length > 0) {
      const list = seen.get(key) ?? [];
      list.push(row.id);
      seen.set(key, list);
    }
  }

  for (const row of rows) {
    const key = kind === "headers" ? row.name.toLowerCase() : row.name;
    const reservedNameIssue = kvReservedNameIssue(row.name);
    if (reservedNameIssue) {
      issues.set(row.id, { field: "name", message: reservedNameIssue });
      continue;
    }
    if (!row.name.trim()) {
      issues.set(row.id, { field: "name", message: kind === "headers" ? "请填写请求头名称。" : "请填写环境变量名。" });
      continue;
    }
    if (kind === "headers") {
      if (row.name.length > 256 || !HEADER_NAME_RE.test(row.name) || MANAGED_HEADERS.has(key)) {
        issues.set(row.id, { field: "name", message: "HTTP header 名称无效或由运行时管理" });
        continue;
      }
      if ((seen.get(key)?.length ?? 0) > 1) {
        issues.set(row.id, { field: "name", message: "请求头名称重复，请只保留一项。" });
        continue;
      }
    } else {
      if (!ENV_NAME_RE.test(row.name)) {
        issues.set(row.id, { field: "name", message: "环境变量名只能包含字母、数字和下划线，且不能以数字开头。" });
        continue;
      }
      if ((seen.get(key)?.length ?? 0) > 1) {
        issues.set(row.id, { field: "name", message: "环境变量名重复，请只保留一项。" });
        continue;
      }
    }

    if (row.mode === "env") {
      if (!ENV_NAME_RE.test(row.value)) {
        issues.set(row.id, { field: "value", message: "环境变量名只能包含字母、数字和下划线，且不能以数字开头。" });
      }
    } else {
      if (row.value.length > 8192) {
        issues.set(row.id, { field: "value", message: "值长度超过 8192 字符上限。" });
      } else if (kind === "headers" && /[\r\n]/.test(row.value)) {
        issues.set(row.id, { field: "value", message: "HTTP header 值不能包含换行" });
      } else if (kind === "headers" && options.targetKind === "webhook" && /[\0\u0100-\uFFFF]/.test(row.value)) {
        issues.set(row.id, { field: "value", message: "HTTP header 值包含不支持的字符" });
      }
    }
  }

  return issues;
}

export function kvRowsToRecord(
  rows: readonly KvRow[],
  kind: KvKind,
  options: { emptyValue?: Record<string, ConnectionValue> | undefined; targetKind?: "webhook" | "mcp" } = {},
): { ok: true; value: Record<string, ConnectionValue> | undefined } | { ok: false; issues: Map<number, KvRowIssue> } {
  if (rows.length === 0) return { ok: true, value: options.emptyValue };
  const issues = validateKvRows(rows, kind, { targetKind: options.targetKind });
  if (issues.size > 0) return { ok: false, issues };
  const record: Record<string, ConnectionValue> = {};
  for (const row of rows) {
    record[row.name] = row.mode === "env" ? { env: row.value } : row.value;
  }
  return { ok: true, value: record };
}
