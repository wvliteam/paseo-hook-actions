import assert from "node:assert/strict";
import test from "node:test";
import {
  coerceMetadataLiteralForMode,
  inferMetadataLiteralMode,
  parseMetadataNumber,
} from "../client/metadata-literal-model";
import {
  canUseArgsForm,
  canUseKvForm,
  kvJsonIssue,
  kvRowsToRecord,
  recordToKvRows,
  validateKvRows,
  type KvRow,
} from "../client/target-connection-model";
import { builtinMessage, uiText } from "../shared/i18n";

test("canUseArgsForm accepts undefined and string arrays, rejecting non-string items or NaN", () => {
  assert.equal(canUseArgsForm(undefined), true);
  assert.equal(canUseArgsForm([]), true);
  assert.equal(canUseArgsForm(["--port", "3000"]), true);
  assert.equal(canUseArgsForm(["--port", 3000]), false);
  assert.equal(canUseArgsForm({ a: 1 }), false);
  assert.equal(canUseArgsForm(NaN), false);
});

test("canUseKvForm accepts undefined and fixed/env records, rejecting malformed shapes", () => {
  assert.equal(canUseKvForm(undefined), true);
  assert.equal(canUseKvForm({}), true);
  assert.equal(canUseKvForm({ Authorization: { env: "HOOK_TOKEN" }, "X-Env": "prod" }), true);
  assert.equal(canUseKvForm({ Authorization: { env: "HOOK_TOKEN", extra: 1 } }), false);
  assert.equal(canUseKvForm({ Authorization: 123 }), false);
  assert.equal(canUseKvForm(["not", "an", "object"]), false);
  assert.equal(canUseKvForm(NaN), false);
});

test("recordToKvRows and kvRowsToRecord round-trip fixed and env values while preserving empty fallback", () => {
  const original = { Authorization: { env: "HOOK_TOKEN" }, "X-Custom": "abc" };
  const rows = recordToKvRows(original);
  assert.deepEqual(rows, [
    { id: 1, name: "Authorization", mode: "env", value: "HOOK_TOKEN" },
    { id: 2, name: "X-Custom", mode: "fixed", value: "abc" },
  ]);
  const rebuilt = kvRowsToRecord(rows, "headers", { targetKind: "webhook" });
  assert.equal(rebuilt.ok, true);
  if (rebuilt.ok) assert.deepEqual(rebuilt.value, original);

  const emptyUndefined = kvRowsToRecord([], "headers", { emptyValue: undefined });
  assert.deepEqual(emptyUndefined, { ok: true, value: undefined });
  const emptyObject = kvRowsToRecord([], "env", { emptyValue: {} });
  assert.deepEqual(emptyObject, { ok: true, value: {} });
});

test("validateKvRows catches header case-insensitive duplicates, managed headers, invalid env names, and webhook char bounds", () => {
  const dupHeaders: KvRow[] = [
    { id: 1, name: "Authorization", mode: "env", value: "HOOK_TOKEN" },
    { id: 2, name: "authorization", mode: "fixed", value: "Bearer x" },
  ];
  const dupIssues = validateKvRows(dupHeaders, "headers", { targetKind: "webhook" });
  assert.equal(dupIssues.get(1)?.field, "name");
  assert.equal(dupIssues.get(2)?.field, "name");

  const managedAndBadValue: KvRow[] = [
    { id: 1, name: "Host", mode: "fixed", value: "evil.invalid" },
    { id: 2, name: "X-Line", mode: "fixed", value: "a\nb" },
    { id: 3, name: "X-Uni", mode: "fixed", value: "中文" },
    { id: 4, name: "X-Env", mode: "env", value: "1BAD" },
  ];
  const headerIssues = validateKvRows(managedAndBadValue, "headers", { targetKind: "webhook" });
  assert.equal(headerIssues.get(1)?.field, "name");
  assert.equal(headerIssues.get(2)?.field, "value");
  assert.equal(headerIssues.get(3)?.field, "value");
  assert.equal(headerIssues.get(4)?.field, "value");

  const envRows: KvRow[] = [
    { id: 1, name: "9INVALID", mode: "fixed", value: "1" },
    { id: 2, name: "TOKEN", mode: "env", value: "" },
    { id: 3, name: "DUP", mode: "fixed", value: "a" },
    { id: 4, name: "DUP", mode: "fixed", value: "b" },
  ];
  const envIssues = validateKvRows(envRows, "env", { targetKind: "mcp" });
  assert.equal(envIssues.get(1)?.field, "name");
  assert.equal(envIssues.get(2)?.field, "value");
  assert.equal(envIssues.get(3)?.field, "name");
  assert.equal(envIssues.get(4)?.field, "name");
});

test("KV form and JSON source reject the __proto__ key that would be lost while saving", () => {
  const rows: KvRow[] = [{ id: 1, name: "__proto__", mode: "fixed", value: "configured" }];
  const issue = "请求头和环境变量不能使用 __proto__ 作为名称。";
  for (const kind of ["headers", "env"] as const) {
    const converted = kvRowsToRecord(rows, kind);
    assert.equal(converted.ok, false);
    if (!converted.ok) assert.deepEqual(converted.issues.get(1), { field: "name", message: issue });
  }
  assert.equal(kvJsonIssue(JSON.parse('{"__proto__":"configured"}')), issue);
  assert.equal(kvJsonIssue({ Authorization: "configured" }), undefined);
});

test("inferMetadataLiteralMode, parseMetadataNumber and coerceMetadataLiteralForMode handle typed literals", () => {
  assert.equal(inferMetadataLiteralMode("done"), "string");
  assert.equal(inferMetadataLiteralMode(""), "string");
  assert.equal(inferMetadataLiteralMode(42), "number");
  assert.equal(inferMetadataLiteralMode(0), "number");
  assert.equal(inferMetadataLiteralMode(NaN), "json");
  assert.equal(inferMetadataLiteralMode(true), "boolean");
  assert.equal(inferMetadataLiteralMode(false), "boolean");
  assert.equal(inferMetadataLiteralMode({ a: 1 }), "json");
  assert.equal(inferMetadataLiteralMode([1, 2]), "json");

  assert.equal(parseMetadataNumber("42.5"), 42.5);
  assert.equal(parseMetadataNumber(" -3 "), -3);
  assert.ok(Number.isNaN(parseMetadataNumber("")));
  assert.ok(Number.isNaN(parseMetadataNumber("12px")));
  assert.equal(coerceMetadataLiteralForMode("42", "number"), 42);
  assert.equal(coerceMetadataLiteralForMode("hello", "number"), NaN);
  assert.equal(coerceMetadataLiteralForMode(true, "string"), "true");
  assert.equal(coerceMetadataLiteralForMode("true", "boolean"), true);
  assert.equal(coerceMetadataLiteralForMode("false", "boolean"), false);
  assert.equal(coerceMetadataLiteralForMode("hello", "boolean"), NaN);
  assert.equal(coerceMetadataLiteralForMode({ status: "draft" }, "string"), NaN);
  assert.equal(coerceMetadataLiteralForMode(NaN, "json"), NaN);
});

test("UX-09 validation and UI strings localize cleanly to English", () => {
  const keys = [
    "请填写请求头名称。",
    "请求头名称重复，请只保留一项。",
    "环境变量名只能包含字母、数字和下划线，且不能以数字开头。",
    "可视化表单",
    "JSON 源码",
    "请先修正表单中的错误，再切换到 JSON 源码。",
    "请求头和环境变量不能使用 __proto__ 作为名称。",
    "手动构造样例",
    "真实会话观察样本",
    "值类型",
    "文本值",
    "数字值",
    "布尔值",
    "请输入文本，或选择使用空文本。",
    "使用空文本",
    "请选择真或假。",
  ];
  for (const key of keys) {
    const en = builtinMessage(key, "en");
    assert.notEqual(en, key);
    assert.doesNotMatch(en, /[\u3400-\u9fff]/u);
    assert.equal(uiText(key, "en"), en);
  }
});
