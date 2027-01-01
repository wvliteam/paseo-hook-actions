import { uiCatalog } from "./i18n-catalog";

export type UiLocale = "zh-CN" | "en";
export type MessageValues = Readonly<Record<string, string | number>>;

/** Missing host context keeps the original Simplified Chinese UI; other app languages fall back to English. */
export function uiLocale(locale?: string): UiLocale {
  return !locale || /^zh(?:-|$)/i.test(locale) ? "zh-CN" : "en";
}

/** Only source-owned UI copy belongs here. Never pass saved names, IDs, prompts, notes, or provider errors. */
export function uiText(source: string, locale?: string, values?: MessageValues): string {
  const template = uiLocale(locale) === "en" ? uiCatalog[source] ?? source : source;
  if (!values) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (token, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : token);
}

function messagePattern(text: string) {
  const slots: string[] = [];
  const literal = text.split(/(\{\{\w+\}\})/g).map(part => {
    const slot = /^\{\{(\w+)\}\}$/.exec(part);
    if (slot) { slots.push(slot[1]); return "([\\s\\S]*?)"; }
    return part.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  }).join("");
  return { slots, pattern: new RegExp("^" + literal + "$") };
}
const builtinTemplates = Object.entries(uiCatalog)
  .filter(([source]) => /\{\{\w+\}\}/.test(source) && /[\u3400-\u9fff]/u.test(source))
  .map(([source, english]) => ({ source, zh: messagePattern(source), en: messagePattern(english) }));
const builtinSources = new Map(Object.entries(uiCatalog).map(([source, english]) => [english, source]));
const builtinSlots: Readonly<Record<string, readonly string[]>> = {
  "导入字段 {{field}}：{{message}}": ["message"],
  "条件组 {{p0}} 第 {{p1}} 项：{{p2}}": ["p2"],
  "步骤 {{p0}}：{{p1}}": ["p1"],
  "步骤 {{p0}} {{p1}}": ["p1"],
  "{{p0}}须在 {{p1}}–{{p2}}{{p3}} 之间。": ["p0", "p3"],
  "请输入 {{p0}}–{{p1}} 之间的整数{{p2}}（{{p3}}）。": ["p2", "p3"],
  "插件应答 {{p0}} · {{p1}}": ["p1"],
  "自动规则正在执行：{{p0}}。": ["p0"],
  "已提交：{{p0}}，正在等待结果。": ["p0"],
};

/** Formats explicitly source-owned copy. Text equality cannot establish provenance:
 * callers must display user values, stored reasons, and remote errors directly. */
export function builtinMessage(source: string, locale?: string): string {
  if (!source) return source;
  if (Object.hasOwn(uiCatalog, source)) return uiText(source, locale);
  const original = builtinSources.get(source);
  if (original !== undefined) return uiText(original, locale);
  if (source.length > 16384) return source;
  if (source.includes("\n")) return source.split("\n").map(line => builtinMessage(line, locale)).join("\n");
  const sourceLanguage = uiLocale(locale) === "zh-CN" ? "en" : "zh";
  for (const template of builtinTemplates) {
    const shape = template[sourceLanguage];
    const match = shape.pattern.exec(source);
    if (!match) continue;
    const values = Object.fromEntries(shape.slots.map((slot, index) => [slot,
      builtinSlots[template.source]?.includes(slot) ? builtinMessage(match[index + 1], locale) : match[index + 1]]));
    return uiText(template.source, locale, values);
  }
  return source;
}

/** Stable SDK message keys keep punctuation and interpolation out of translation-key syntax. */
export function uiMessageKey(source: string): string {
  let hash = 2166136261;
  for (let index = 0; index < source.length; index++) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return "copy_" + (hash >>> 0).toString(16);
}

export function uiResources() {
  const en: Record<string, string> = Object.create(null);
  const zhCN: Record<string, string> = Object.create(null);
  for (const [source, translation] of Object.entries(uiCatalog)) {
    const key = uiMessageKey(source);
    if (Object.hasOwn(en, key)) throw new Error("Duplicate UI translation key");
    en[key] = translation;
    zhCN[key] = source;
  }
  return { en, "zh-CN": zhCN };
}
