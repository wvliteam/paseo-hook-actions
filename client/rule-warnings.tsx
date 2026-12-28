import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useState } from "react";
import { useI18n } from "./i18n";
import type { RuleWarning } from "./rule-checks";
import { AlertBanner, UiButton } from "./ui-primitives";

export function RuleWarnings({ warnings, theme }: {
  warnings: RuleWarning[];
  theme: PluginSurfaceProps["theme"];
}) {
  const { tx } = useI18n();
  const [expanded, setExpanded] = useState(false);
  if (!warnings.length) return null;

  function describe(warning: RuleWarning) {
    if (warning.kind === "bounds") {
      return tx("{{ruleId}} 第 {{group}} 组的 {{field}} 数值条件互相矛盾，该组无法命中。", warning);
    }
    if (warning.kind === "independent") {
      return tx("{{ruleId}} 与 {{earlierId}} 匹配条件相同，两条提醒会各自到期触发。", warning);
    }
    if (warning.kind === "duplicate") {
      return tx("{{ruleId}} 与前面的 {{earlierId}} 匹配条件相同，前者优先级较低。", warning);
    }
    return tx("{{ruleId}} 被前面的无条件规则 {{earlierId}} 覆盖。", warning);
  }

  const visible = expanded ? warnings : warnings.slice(0, 1);
  return <AlertBanner theme={theme} tone="warning" action={warnings.length > 1 && (
    <UiButton theme={theme}
      label={expanded ? tx("收起提示") : tx("查看全部 {{count}} 条提示", { count: warnings.length })}
      onPress={() => setExpanded(!expanded)}
    />
  )}>
    {tx("草稿检查（可继续保存）")}{'\n'}{visible.map(describe).join("\n")}
  </AlertBanner>;
}
