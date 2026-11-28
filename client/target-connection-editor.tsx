import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { Target } from "../shared/hook-actions";
import { Field, Picker } from "./action-parameters";
type Theme = PluginSurfaceProps["theme"];
function JsonSetting({ label, value, theme, change }: { label: string; value: unknown; theme: Theme; change(value: unknown): void }) {
  const [draft, setDraft] = useState(() => value === undefined ? "" : JSON.stringify(value, null, 2));
  const last = useRef(value);
  useEffect(() => { if (!Object.is(last.current, value)) setDraft(value === undefined ? "" : JSON.stringify(value, null, 2)); last.current = value; }, [value]);
  const invalid = typeof value === "number" && Number.isNaN(value);
  return <View style={{ gap: 4 }}>
    <Field label={label} value={draft} theme={theme} multi onChange={text => {
      setDraft(text); let next: unknown = undefined;
      if (text.trim()) { try { next = JSON.parse(text); } catch { next = NaN; } }
      last.current = next; change(next);
    }} />
    {invalid && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>JSON 尚未完成，修正后才能保存。</Text>}
  </View>;
}
export function TargetConnectionEditor({ target, theme, change }: { target: Target; theme: Theme; change(value: Partial<Target>): void }) {
  const stdio = target.kind === "mcp" && target.transport === "stdio";
  return <View style={{ gap: 10 }}>
    {target.kind === "mcp" && <Picker label="MCP 传输方式" value={target.transport ?? "http"} choices={["http", "sse", "stdio"]} theme={theme}
      change={transport => change({
        transport: transport as Target["transport"], url: transport === "stdio" ? undefined : target.url ?? "",
        ...(transport === "stdio" ? { headers: undefined, command: target.command ?? "", args: target.args ?? [], env: target.env ?? {} } : { command: undefined, args: undefined, env: undefined })
      })} />}
    {stdio ? <>
      <Field label="MCP 启动命令" value={target.command ?? ""} theme={theme} onChange={command => change({ command })} />
      <JsonSetting label="MCP args（JSON 数组）" value={target.args} theme={theme} change={args => change({ args: args as Target["args"] })} />
      <JsonSetting label="MCP env（JSON 对象）" value={target.env} theme={theme} change={env => change({ env: env as Target["env"] })} />
    </> : <>
      <Field label="HTTP 地址" value={target.url ?? ""} theme={theme} onChange={url => change({ url })} />
      <JsonSetting label="HTTP headers（JSON 对象）" value={target.headers} theme={theme} change={headers => change({ headers: headers as Target["headers"] })} />
    </>}
    {target.kind === "webhook" ? <>
      <Picker label="Webhook 方法" value={target.method ?? "POST"} choices={["POST", "PUT", "PATCH"]} theme={theme} change={method => change({ method: method as Target["method"] })} />
      <Field label="Webhook 超时（毫秒，默认 10000）" value={target.timeoutMs === undefined ? "" : String(target.timeoutMs)} theme={theme} onChange={v => change({ timeoutMs: v.trim() ? Number(v) : undefined })} />
      <JsonSetting label="Webhook body（JSON，留空使用默认信封）" value={target.body} theme={theme} change={body => change({ body: body as Target["body"] })} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>正文字符串支持 {"{{text}}、{{event}}、{{agentId}}、{{deliveryId}}"}；字段只替换一次。</Text>
    </> : <Picker label="MCP alwaysLoad" value={String(target.alwaysLoad ?? false)} choices={["false", "true"]} theme={theme} change={v => change({ alwaysLoad: v === "true" })} />}
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>headers/env 值可填固定文本或 {'{"env":"VARIABLE_NAME"}'}，环境变量由 daemon 机器在执行时读取。</Text>
  </View>;
}
