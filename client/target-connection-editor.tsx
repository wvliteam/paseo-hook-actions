import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { Target } from "../shared/hook-actions";
import { RuleInput } from "./rule-form";
import { Field, Picker } from "./action-parameters";
import { connectionChoice } from "./select-copy";
type Theme = PluginSurfaceProps["theme"];
function JsonSetting({ label, value, theme, change }: { label: string; value: unknown; theme: Theme; change(value: unknown): void }) {
  const [draft, setDraft] = useState(() => value === undefined ? "" : JSON.stringify(value, null, 2));
  const last = useRef(value);
  useEffect(() => { if (!Object.is(last.current, value)) setDraft(value === undefined ? "" : JSON.stringify(value, null, 2)); last.current = value; }, [value]);
  const invalid = typeof value === "number" && Number.isNaN(value);
  return <View style={{ gap: 4 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
    <RuleInput label={label} value={draft} theme={theme} multiline monospace invalid={invalid} onChange={text => {
      setDraft(text); let next: unknown = undefined;
      if (text.trim()) { try { next = JSON.parse(text); } catch { next = NaN; } }
      last.current = next; change(next);
    }} />
    {invalid && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>JSON 格式有误，请检查引号、逗号和括号。</Text>}
  </View>;
}
export function TargetConnectionEditor({ target, theme, change }: { target: Target; theme: Theme; change(value: Partial<Target>): void }) {
  const stdio = target.kind === "mcp" && target.transport === "stdio";
  return <View style={{ gap: 10 }}>
    {target.kind === "mcp" && <Picker label="MCP 传输方式" value={target.transport ?? "http"} choices={["http", "sse", "stdio"]} choice={value => connectionChoice("transport", value)} theme={theme}
      change={transport => change({
        transport: transport as Target["transport"], url: transport === "stdio" ? undefined : target.url ?? "",
        ...(transport === "stdio" ? { headers: undefined, command: target.command ?? "", args: target.args ?? [], env: target.env ?? {} } : { command: undefined, args: undefined, env: undefined })
      })} />}
    {stdio ? <>
      <Field label="MCP 启动命令" value={target.command ?? ""} theme={theme} onChange={command => change({ command })} />
      <JsonSetting label="启动参数（JSON 数组）" value={target.args} theme={theme} change={args => change({ args: args as Target["args"] })} />
      <JsonSetting label="进程环境变量（JSON）" value={target.env} theme={theme} change={env => change({ env: env as Target["env"] })} />
    </> : <>
      <Field label="服务地址（HTTP/HTTPS）" value={target.url ?? ""} theme={theme} onChange={url => change({ url })} />
      <JsonSetting label="请求头（JSON）" value={target.headers} theme={theme} change={headers => change({ headers: headers as Target["headers"] })} />
    </>}
    {target.kind === "webhook" ? <>
      <Picker label="请求方法" value={target.method ?? "POST"} choices={["POST", "PUT", "PATCH"]} choice={value => connectionChoice("method", value)} theme={theme} change={method => change({ method: method as Target["method"] })} />
      <Field label="请求超时（毫秒）" value={target.timeoutMs === undefined ? "" : String(target.timeoutMs)} theme={theme} onChange={v => change({ timeoutMs: v.trim() ? Number(v) : undefined })} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>默认 10000，范围 100–120000 毫秒。</Text>
      <JsonSetting label="请求体（JSON，可选）" value={target.body} theme={theme} change={body => change({ body: body as Target["body"] })} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>留空发送 text、event、agentId、deliveryId。自定义请求体的字符串值仅支持 {"{{text}}、{{event}}、{{agentId}}、{{deliveryId}}"}；仅替换一次。事件字段请先在通知正文中组合。</Text>
    </> : <Picker label="始终加载" value={target.alwaysLoad === undefined ? "default" : String(target.alwaysLoad)}
      choices={["default", "true", "false"]} choice={value => connectionChoice("alwaysLoad", value)}
      theme={theme} change={v => change({ alwaysLoad: v === "default" ? undefined : v === "true" })} />}
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>请求头和进程环境变量的值可填固定文本或 {'{"env":"VARIABLE_NAME"}'}，在执行主机上读取环境变量，缺失时停止执行。</Text>
  </View>;
}
