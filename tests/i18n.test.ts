import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UiLocaleProvider, useI18n } from "../client/i18n";
import { actionChoice, connectionChoice, fieldChoice, targetChoice } from "../client/select-copy";
import { shortcutSummary } from "../client/shortcut-summary";
import { permissionHistory } from "../client/status-classification";
import { uiCatalog } from "../shared/i18n-catalog";
import { builtinMessage, uiLocale, uiMessageKey, uiResources, uiText } from "../shared/i18n";
import { recoveryRuleSchema, ruleProviderSummary } from "../shared/rules";

function LabelProbe() {
  const { tx } = useI18n();
  return createElement("span", null, tx("保存规则"));
}

test("locale is scoped to each surface and missing context preserves Simplified Chinese", () => {
  assert.equal(uiLocale(), "zh-CN");
  assert.equal(uiLocale("zh-Hans-CN"), "zh-CN");
  assert.equal(uiLocale("en-US"), "en");
  assert.equal(uiLocale("fr"), "en");
  const english = renderToStaticMarkup(createElement(UiLocaleProvider, { locale: "en", children: createElement(LabelProbe) }));
  const chinese = renderToStaticMarkup(createElement(UiLocaleProvider, { locale: "zh-CN", children: createElement(LabelProbe) }));
  assert.equal(english, "<span>Save rules</span>");
  assert.equal(chinese, "<span>保存规则</span>");
  assert.equal(renderToStaticMarkup(createElement(LabelProbe)), "<span>保存规则</span>");
});

test("registration resources have unique SDK-safe keys and identical interpolation slots", () => {
  const resources = uiResources();
  const slots = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]).sort();
  for (const [source, english] of Object.entries(uiCatalog)) {
    const key = uiMessageKey(source);
    assert.match(key, /^copy_[a-f0-9]+$/);
    assert.equal(resources.en[key], english);
    assert.equal(resources["zh-CN"][key], source);
    assert.deepEqual(slots(source), slots(english), source);
    assert.doesNotMatch(english, /[\u3400-\u9fff]/u, source);
  }
});

test("English option labels and descriptions use the same persisted field and action identifiers", () => {
  const field = fieldChoice("request.command", "permission", "en");
  assert.equal(field.value, "request.command");
  assert.equal(field.label, "Request command");
  assert.doesNotMatch(field.description!, /[\u3400-\u9fff]/u);
  assert.equal(actionChoice("notify", "en").label, "Send notification");
  assert.equal(connectionChoice("bodyFormat", "form", "en").label, "URL-encoded form");
  assert.equal(fieldChoice("metadata.custom.string.retryCount", "started", "en").label, "Custom retryCount · Text");
});

test("saved IDs, action text, templates, names, and unknown provider errors are not translated", () => {
  const id = "保存规则";
  assert.equal(targetChoice({ kind: "webhook", id, url: "https://example.invalid" }, "en").label, id);
  assert.equal(shortcutSummary({ type: "note", text: "取消" }, "en"), "Note · 取消");
  assert.equal(shortcutSummary({ type: "notify", target: id, text: "用户正文" }, "en"), "Notification target · 保存规则\nBody · 用户正文\nNotification limit (per hour/rule/session) · Unlimited");
  assert.equal(uiText("请求 {{p0}}", "en", { p0: "{{p0}}用户原文" }), "Request {{p0}}用户原文");
  const raw = "provider error: 中文原文 {{text}}";
  assert.equal(builtinMessage(raw, "en"), raw);
});

test("explicitly source-owned validation copy supports both languages", () => {
  const record = { reason: "另一个恢复任务持有会话锁" };
  assert.equal(builtinMessage(record.reason, "en"), "Another recovery task holds the session lock");
  assert.equal(builtinMessage("找不到共享动作链 用户自定义ID", "en"), "Shared chain 用户自定义ID was not found");
  assert.equal(builtinMessage(record.reason, "zh-CN"), record.reason);
  assert.equal(builtinMessage("Another recovery task holds the session lock", "zh-CN"), record.reason);
  assert.equal(builtinMessage("", "zh-CN"), "");
  assert.deepEqual(record, { reason: "另一个恢复任务持有会话锁" });
});

test("provider summaries localize only fallback labels, including values identical to UI copy", () => {
  const labels = { all: "All", unconfigured: "Unconfigured", conditional: "Match by conditions" };
  const rule = recoveryRuleSchema.parse({ id: "provider-copy", providers: ["*"],
    trigger: { errorCodes: ["test"], messageContains: [] }, actions: [{ type: "note", text: "test" }],
    conditions: [[{ field: "provider", op: "equal", value: "codex" }]] });
  for (const value of ["取消", "Cancel", "全部", "All", "未配置", "按条件匹配", "provider details\n取消"]) {
    assert.equal(ruleProviderSummary({ ...rule, conditions: [[{ field: "provider", op: "equal", value }]] }, labels), value);
    assert.equal(ruleProviderSummary({ ...rule, conditions: undefined, providers: [value] }, labels), value);
  }
  assert.equal(ruleProviderSummary({ ...rule, conditions: undefined }, labels), "All");
  assert.equal(ruleProviderSummary({ ...rule, conditions: [[{ field: "error.code", op: "equal", value: "test" }]] }, labels), "All");
  assert.equal(ruleProviderSummary({ ...rule, conditions: [[{ field: "provider", op: "contains", value: "co" }]] }, labels), "Match by conditions");
  assert.equal(ruleProviderSummary({ ...rule, conditions: undefined, providers: [] }, labels), "Unconfigured");
  assert.equal(ruleProviderSummary({ ...rule, conditions: undefined }), "全部");
});

test("permission history translates labels without interpreting user IDs as messages", () => {
  const evidence = { requestId: "取消\n保存规则", decision: "option" as const, option: "请求 用户原文",
    submission: "accepted" as const, final: { behavior: "allow" as const, selectedActionId: "未提交" } };
  assert.equal(permissionHistory(evidence, "en"), "Request 取消\n保存规则\nPlugin response option · 请求 用户原文 · SDK accepted\nFinal request result allow · 未提交 (responder unknown)");
  assert.equal(permissionHistory(evidence, "zh-CN"), "请求 取消\n保存规则\n插件应答 option · 请求 用户原文 · SDK 已接收\n请求最终结果 allow · 未提交（应答方未知）");
});
