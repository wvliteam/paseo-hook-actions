import { z } from "zod";

export const FIELD_OPTIONS = [
  { value: "provider", label: "Provider" },
  { value: "error.code", label: "错误码" },
  { value: "error.message", label: "错误文本" },
] as const;
export const OP_OPTIONS = [
  { value: "equal", label: "equal · 等于" },
  { value: "not_equal", label: "not_equal · 不等于" },
  { value: "contains", label: "contains · 包含" },
  { value: "wildcard", label: "wildcard · 通配符" },
  { value: "regex", label: "regex · 正则" },
] as const;
export const conditionSchema = z.object({
  field: z.enum(["provider", "error.code", "error.message"]),
  op: z.enum(["equal", "not_equal", "contains", "wildcard", "regex"]),
  value: z.string().min(1).max(256),
}).superRefine((condition, context) => {
  if (condition.op === "regex") {
    try { new RegExp(condition.value); }
    catch { context.addIssue({ code: "custom", path: ["value"], message: "正则表达式无效" }); }
  }
});
export type RuleCondition = z.infer<typeof conditionSchema>;
// OR between groups, AND within each group.
export const conditionGroupsSchema = z.array(z.array(conditionSchema).min(1).max(16)).min(1).max(256);

export function escapeRegex(value: string): string {
  return [...value].map(char => "\\^$.*+?()[]{}|".includes(char) ? "\\" + char : char).join("");
}

export function matchConditions(groups: RuleCondition[][], provider: string, message: string, codes: string[]): boolean {
  return groups.some(group => group.every(condition => {
    // Providers may wrap an error code in plain text instead of a structured code property.
    const tokenCode = condition.field === "error.code" && (condition.op === "equal" || condition.op === "not_equal") &&
      new RegExp("(^|[^a-zA-Z0-9_])" + escapeRegex(condition.value) + "($|[^a-zA-Z0-9_])").test(message.slice(0, 65536));
    const values = condition.field === "provider" ? [provider] : condition.field === "error.code" ? [...codes, ...(tokenCode ? [condition.value] : [])] : [message.slice(0, 65536)];
    const match = (value: string) => {
      switch (condition.op) {
        case "equal": return value === condition.value;
        case "not_equal": return value !== condition.value;
        case "contains": return value.toLocaleLowerCase().includes(condition.value.toLocaleLowerCase());
        case "wildcard": return new RegExp("^" + condition.value.split("*").map(escapeRegex).join(".*") + "$", "s").test(value);
        case "regex": try { return new RegExp(condition.value).test(value); } catch { return false; }
      }
    };
    return condition.op === "not_equal" ? values.length > 0 && values.every(match) : values.some(match);
  }));
}

export function conditionsExpression(groups: RuleCondition[][]): string {
  return groups.map(group => "(" + group.map(condition => "$" + condition.field + " " + condition.op + " r" + JSON.stringify(condition.value)).join(" AND ") + ")").join(" OR ");
}
