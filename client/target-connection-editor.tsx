import { useI18n } from "./i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { testWebhookRpc, type WebhookTestResult } from "../shared/contracts";
import { targetSchema, type Target } from "../shared/hook-actions";
import { webhookAllowsBody, webhookBodyFormats, webhookMethods } from "../shared/targets";
import { RuleButton, RuleInput, RuleStringListInput } from "./rule-form";
import { Field, Picker } from "./action-parameters";
import { connectionChoice } from "./select-copy";
import { Checkbox, isHovered, SegmentedControl, UI_HEIGHT, withAlpha } from "./ui-primitives";
import type { TargetRawEdit, TargetRawFields } from "./target-editor-state";
import {
  canUseArgsForm,
  canUseKvForm,
  kvJsonIssue,
  kvRowsToRecord,
  recordToKvRows,
  validateKvRows,
  type ConnectionValue,
  type KvKind,
  type KvRow,
  type KvRowIssue,
  type KvValueMode,
} from "./target-connection-model";
type Theme = PluginSurfaceProps["theme"];
function formatJson(value: unknown): string { return value === undefined ? "" : (JSON.stringify(value, null, 2) ?? ""); }

function ModeToggleButton({ label, accessibilityLabel, active, disabled, theme, onPress }: {
  label: string;
  accessibilityLabel: string;
  active: boolean;
  disabled?: boolean;
  theme: Theme;
  onPress(): void;
}) {
  const { colors } = theme;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      style={state => ({
        minHeight: UI_HEIGHT.touch,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: active ? colors.accent : colors.border,
        backgroundColor: disabled
          ? colors.surface1
          : state.pressed
            ? colors.surface2
            : active
              ? withAlpha(colors.accent, 0.1)
              : isHovered(state)
                ? colors.surface1
                : colors.surface0,
        opacity: disabled ? 0.5 : 1,
        justifyContent: "center",
      })}
    >
      <Text style={{ color: active ? colors.accent : colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
        {label}
      </Text>
    </Pressable>
  );
}

function parseJsonSetting(text: string, validate?: (value: unknown) => string | undefined): { value: unknown; issue?: string } {
  if (!text.trim()) return { value: undefined };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { value: NaN, issue: "JSON 格式有误，请检查引号、逗号和括号。" };
  }
  const issue = validate?.(value);
  return issue ? { value: NaN, issue } : { value };
}

function JsonSetting({ label, value, rawText, theme, change, validate, hideLabel = false }: {
  label: string;
  value: unknown;
  rawText?: string;
  theme: Theme;
  change(value: unknown, raw: string | null): void;
  validate?(value: unknown): string | undefined;
  hideLabel?: boolean;
}) {
  const { tx, builtin } = useI18n();
  const invalid = typeof value === "number" && Number.isNaN(value);
  const text = rawText ?? formatJson(value);
  const issue = invalid ? parseJsonSetting(text, validate).issue ?? "JSON 格式有误，请检查引号、逗号和括号。" : undefined;
  return <View style={{ gap: 4 }}>
    {!hideLabel && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>}
    <RuleInput label={label} value={text} theme={theme} multiline monospace invalid={invalid} onChange={text => {
      const parsed = parseJsonSetting(text, validate);
      change(parsed.value, text === formatJson(parsed.value) ? null : text);
    }} />
    {issue && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{builtin(issue)}</Text>}
  </View>;
}

function ArgsSetting({ value, rawText, theme, change }: {
  value: Target["args"];
  rawText?: string;
  theme: Theme;
  change(value: Target["args"], raw: string | null): void;
}) {
  const { tx } = useI18n();
  const formCapable = canUseArgsForm(value);
  const [jsonMode, setJsonMode] = useState(() => rawText !== undefined || !formCapable);
  const effectiveJsonMode = jsonMode || !formCapable;
  const currentArgs = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const hasNul = currentArgs.some(item => item.includes("\0"));
  const toggleMode = () => {
    if (effectiveJsonMode) {
      if (!formCapable) return;
      change(value, null);
      setJsonMode(false);
    } else {
      setJsonMode(true);
    }
  };
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {effectiveJsonMode ? tx("启动参数（JSON 数组）") : tx("启动参数")}
        </Text>
        <ModeToggleButton
          label={effectiveJsonMode ? tx("可视化表单") : tx("JSON 源码")}
          accessibilityLabel={effectiveJsonMode ? tx("启动参数：可视化表单") : tx("启动参数：JSON 源码")}
          active={effectiveJsonMode}
          disabled={effectiveJsonMode && !formCapable}
          theme={theme}
          onPress={toggleMode}
        />
      </View>
      {effectiveJsonMode ? (
        <>
          <JsonSetting
            hideLabel
            label={tx("启动参数（JSON 数组）")}
            value={value}
            rawText={rawText}
            theme={theme}
            change={(next, raw) => change(next as Target["args"], raw)}
          />
          {!formCapable && !(typeof value === "number" && Number.isNaN(value)) && (
            <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
              {tx("启动参数必须是字符串数组。")}
            </Text>
          )}
        </>
      ) : (
        <>
          <RuleStringListInput
            label={tx("启动参数")}
            values={currentArgs}
            theme={theme}
            allowEmpty
            monospace
            maxItems={128}
            placeholder={tx("例如 --port 或 server.mjs")}
            addLabel={tx("添加启动参数")}
            emptyText={tx("未配置启动参数，留空即可直接运行命令。")}
            hint=""
            onChange={next => change(next, null)}
          />
          {hasNul && (
            <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
              {tx("stdio MCP 启动参数不能包含 NUL 字符")}
            </Text>
          )}
        </>
      )}
    </View>
  );
}

function KvConnectionSetting({ kind, targetKind, value, rawText, theme, change }: {
  kind: KvKind;
  targetKind: Target["kind"];
  value: Record<string, ConnectionValue> | undefined;
  rawText?: string;
  theme: Theme;
  change(value: Record<string, ConnectionValue> | undefined, raw: string | null): void;
}) {
  const { tx, builtin } = useI18n();
  const colors = theme.colors;
  const formCapable = canUseKvForm(value);
  const emptyFallback = useRef<Record<string, ConnectionValue> | undefined>(
    value !== undefined && formCapable && Object.keys(value).length === 0 ? {} : undefined,
  );
  const nextRowId = useRef(1);
  const [jsonMode, setJsonMode] = useState(() => rawText !== undefined || !formCapable);
  const [rows, setRows] = useState<KvRow[]>(() => {
    const initial = formCapable ? recordToKvRows(value, 1) : [];
    nextRowId.current = initial.length + 1;
    return initial;
  });
  const lastEmitted = useRef<unknown>(value);

  useEffect(() => {
    if (Object.is(lastEmitted.current, value)) return;
    lastEmitted.current = value;
    if (canUseKvForm(value)) {
      const synced = recordToKvRows(value, nextRowId.current);
      nextRowId.current += synced.length;
      setRows(synced);
    } else {
      setJsonMode(true);
    }
  }, [value]);

  const effectiveJsonMode = jsonMode;
  const issues = useMemo(
    () => (effectiveJsonMode ? new Map<number, KvRowIssue>() : validateKvRows(rows, kind, { targetKind })),
    [effectiveJsonMode, rows, kind, targetKind],
  );

  const label = kind === "headers" ? tx("请求头") : tx("进程环境变量");
  const jsonLabel = kind === "headers" ? tx("请求头（JSON）") : tx("进程环境变量（JSON）");
  const addLabel = kind === "headers" ? tx("添加请求头") : tx("添加环境变量");
  const nameLabel = kind === "headers" ? tx("请求头名称") : tx("环境变量名");
  const valueLabel = kind === "headers" ? tx("请求头值") : tx("环境变量值");
  const envRefLabel = kind === "headers" ? tx("请求头环境变量名") : tx("引用环境变量名");
  const removeLabel = kind === "headers" ? tx("移除请求头") : tx("移除环境变量");
  const emptyText = kind === "headers" ? tx("未配置自定义请求头。") : tx("未配置额外环境变量。");

  const commitRows = (nextRows: KvRow[]) => {
    setRows(nextRows);
    const converted = kvRowsToRecord(nextRows, kind, { emptyValue: emptyFallback.current, targetKind });
    const nextValue = converted.ok ? converted.value : (NaN as unknown as Record<string, ConnectionValue>);
    lastEmitted.current = nextValue;
    change(nextValue, null);
  };

  const toggleMode = () => {
    if (effectiveJsonMode) {
      if (!formCapable) return;
      const synced = recordToKvRows(value, nextRowId.current);
      nextRowId.current += synced.length;
      setRows(synced);
      lastEmitted.current = value;
      change(value, null);
      setJsonMode(false);
    } else {
      const converted = kvRowsToRecord(rows, kind, { emptyValue: emptyFallback.current, targetKind });
      if (!converted.ok) return;
      lastEmitted.current = converted.value;
      change(converted.value, null);
      setJsonMode(true);
    }
  };

  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {effectiveJsonMode ? jsonLabel : label}
        </Text>
        <ModeToggleButton
          label={effectiveJsonMode ? tx("可视化表单") : tx("JSON 源码")}
          accessibilityLabel={tx("{{p0}}：{{p1}}", { p0: label, p1: effectiveJsonMode ? tx("可视化表单") : tx("JSON 源码") })}
          active={effectiveJsonMode}
          disabled={effectiveJsonMode ? !formCapable : issues.size > 0}
          theme={theme}
          onPress={toggleMode}
        />
      </View>
      {effectiveJsonMode ? (
        <>
          <JsonSetting
            hideLabel
            label={jsonLabel}
            value={value}
            rawText={rawText}
            theme={theme}
            validate={kvJsonIssue}
            change={(next, raw) => {
              lastEmitted.current = next;
              change(next as Record<string, ConnectionValue> | undefined, raw);
            }}
          />
          {!formCapable && !(typeof value === "number" && Number.isNaN(value)) && (
            <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
              {tx("当前 JSON 结构无法切换到表单视图，请修正为键值对象（值为文本或 {\"env\":\"VARIABLE_NAME\"}）。")}
            </Text>
          )}
        </>
      ) : (
        <View style={{ gap: 8 }}>
          {issues.size > 0 && (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {tx("请先修正表单中的错误，再切换到 JSON 源码。")}
            </Text>
          )}
          {rows.length === 0 && (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{emptyText}</Text>
          )}
          {rows.map((row, index) => {
            const issue = issues.get(row.id);
            const updateRow = (patch: Partial<KvRow>) =>
              commitRows(rows.map(item => (item.id === row.id ? { ...item, ...patch } : item)));
            return (
              <View
                key={row.id}
                style={{
                  gap: 6,
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: issue ? colors.statusDanger : colors.border,
                  backgroundColor: colors.surface0,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <RuleInput
                      label={`${nameLabel} ${index + 1}`}
                      value={row.name}
                      placeholder={kind === "headers" ? "Authorization" : "API_TOKEN"}
                      monospace
                      invalid={issue?.field === "name"}
                      theme={theme}
                      onChange={name => updateRow({ name })}
                    />
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${removeLabel} ${index + 1}`}
                    onPress={() => commitRows(rows.filter(item => item.id !== row.id))}
                    style={state => ({
                      width: UI_HEIGHT.touch,
                      height: UI_HEIGHT.touch,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: state.pressed ? colors.surface2 : isHovered(state) ? colors.surface1 : colors.surface0,
                      alignItems: "center",
                      justifyContent: "center",
                    })}
                  >
                    <Icon name="Trash2" size={14} color={colors.foregroundMuted} />
                  </Pressable>
                </View>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                  <SegmentedControl<KvValueMode>
                    label={`${label} ${index + 1}${tx("：值模式")}`}
                    value={row.mode}
                    options={[
                      { value: "fixed", label: tx("固定值") },
                      { value: "env", label: tx("环境变量") },
                    ]}
                    theme={theme}
                    onValueChange={mode => updateRow({ mode })}
                  />
                  <View style={{ flex: 1, minWidth: 140 }}>
                    <RuleInput
                      label={`${row.mode === "env" ? envRefLabel : valueLabel} ${index + 1}`}
                      value={row.value}
                      placeholder={row.mode === "env" ? "HOOK_TOKEN" : (kind === "headers" ? "Bearer ..." : "production")}
                      monospace
                      invalid={issue?.field === "value"}
                      theme={theme}
                      onChange={nextValue => updateRow({ value: nextValue })}
                    />
                  </View>
                </View>
                {issue && (
                  <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>
                    {builtin(issue.message)}
                  </Text>
                )}
              </View>
            );
          })}
          <View style={{ flexDirection: "row" }}>
            <RuleButton
              label={addLabel}
              theme={theme}
              onPress={() => {
                const id = nextRowId.current++;
                commitRows([...rows, { id, name: "", mode: "fixed", value: "" }]);
              }}
            />
          </View>
        </View>
      )}
    </View>
  );
}
import { createWebhookTestController, webhookConfigSignature } from "./webhook-test-guard";

export function TargetConnectionEditor({ target, theme, change, rawFields }: {
  target: Target;
  theme: Theme;
  change(value: Partial<Target>, rawEdit?: TargetRawEdit): void;
  rawFields: TargetRawFields;
}) {
  const { tx, locale, builtin } = useI18n();
  const testWebhook = useRpc(testWebhookRpc);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<(WebhookTestResult & { local: boolean }) | null>(null);
  const signature = webhookConfigSignature(target);
  const latestSignature = useRef(signature);
  latestSignature.current = signature;
  const controllerRef = useRef<ReturnType<typeof createWebhookTestController> | null>(null);
  if (!controllerRef.current) controllerRef.current = createWebhookTestController();

  useEffect(() => {
    if (controllerRef.current!.syncSignature(signature)) {
      setTesting(false);
      setTestResult(null);
    }
  }, [signature]);

  const stdio = target.kind === "mcp" && target.transport === "stdio";
  const bodyFormat = target.bodyFormat ?? "json";
  const allowsBody = webhookAllowsBody(target.method);
  const alwaysLoad = target.alwaysLoad === undefined ? "default" : String(target.alwaysLoad);
  const runWebhookTest = async () => {
    if (testing) return;
    const candidate = { ...target, id: target.id.trim() || "webhook-test" };
    const parsed = targetSchema.safeParse(candidate);
    if (!parsed.success) {
      setTestResult({ ok: false, durationMs: 0, message: parsed.error.issues[0]?.message ?? "目标配置无效，请检查地址与 JSON 格式", local: true });
      return;
    }
    const token = controllerRef.current!.start(signature);
    setTesting(true);
    setTestResult(null);
    try {
      const result = await testWebhook({ target: parsed.data });
      if (!controllerRef.current!.isCurrent(token, latestSignature.current)) return;
      // This result envelope contains plugin-owned diagnostics; rejected RPC errors below stay raw.
      setTestResult({ ...result, local: true });
    } catch (error) {
      if (!controllerRef.current!.isCurrent(token, latestSignature.current)) return;
      setTestResult({ ok: false, durationMs: 0, message: error instanceof Error ? error.message : "测试请求发送失败", local: !(error instanceof Error) });
    } finally {
      if (controllerRef.current!.isCurrent(token, latestSignature.current)) setTesting(false);
    }
  };
  return <View style={{ gap: 10 }}>
    {target.kind === "mcp" && <Picker label={tx("MCP 传输方式")} value={target.transport ?? "http"} choices={["http", "sse", "stdio"]} choice={value => connectionChoice("transport", value, locale)} theme={theme}
      change={transport => change({
        transport: transport as Target["transport"], url: transport === "stdio" ? undefined : target.url ?? "",
        ...(transport === "stdio" ? { headers: undefined, command: target.command ?? "", args: target.args ?? [], env: target.env ?? {} } : { command: undefined, args: undefined, env: undefined })
      })} />}
    {stdio ? <>
      <Field label={tx("MCP 启动命令")} value={target.command ?? ""} theme={theme} onChange={command => change({ command })} />
      <ArgsSetting value={target.args} rawText={rawFields.args} theme={theme} change={(args, text) => change({ args }, { field: "args", text })} />
      <KvConnectionSetting kind="env" targetKind={target.kind} value={target.env} rawText={rawFields.env} theme={theme} change={(env, text) => change({ env }, { field: "env", text })} />
    </> : <>
      <Field label={tx("服务地址（HTTP/HTTPS）")} value={target.url ?? ""} theme={theme} onChange={url => change({ url })} />
      <KvConnectionSetting kind="headers" targetKind={target.kind} value={target.headers} rawText={rawFields.headers} theme={theme} change={(headers, text) => change({ headers }, { field: "headers", text })} />
    </>}
    {target.kind === "webhook" ? <>
      <Checkbox
        label={tx("允许访问本机与私有网络地址")}
        description={tx("默认拒绝本机和内网 IP 或常见本地域名；普通域名不做 DNS 解析。")}
        checked={target.allowPrivateNetwork === true}
        theme={theme}
        onChange={checked => change({ allowPrivateNetwork: checked ? true : undefined })}
      />
      <Picker label={tx("请求方法")} value={target.method ?? "POST"} choices={webhookMethods} choice={value => connectionChoice("method", value, locale)} theme={theme}
        change={method => change({ method: method as Target["method"], ...(!webhookAllowsBody(method) && { body: undefined }) })} />
      <Field label={tx("请求超时（毫秒）")} value={target.timeoutMs === undefined ? "" : String(target.timeoutMs)} theme={theme} onChange={v => change({ timeoutMs: v.trim() ? Number(v) : undefined })} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("默认 10000，范围 100–120000 毫秒。")}</Text>
      {allowsBody ? <>
        <Picker label={tx("请求体格式")} value={bodyFormat} choices={webhookBodyFormats} choice={value => connectionChoice("bodyFormat", value, locale)} theme={theme}
          change={format => change({ bodyFormat: format as Target["bodyFormat"],
            ...(target.body !== undefined && format === "text" && typeof target.body !== "string" ? { body: JSON.stringify(target.body, null, 2) } : {}) })} />
        {bodyFormat === "text"
          ? <Field label={tx("请求体（文本，可选）")} multi value={typeof target.body === "string" ? target.body : ""} theme={theme}
              onChange={body => change({ body: body === "" ? undefined : body })} />
          : <JsonSetting label={bodyFormat === "form" ? tx("请求体（表单 JSON，可选）") : tx("请求体（JSON，可选）")} value={target.body} rawText={rawFields.body} theme={theme}
              change={(body, text) => change({ body: body as Target["body"] }, { field: "body", text })} />}
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{bodyFormat === "text"
          ? tx("留空发送通知正文。")
          : tx("留空发送 text、event、deliveryId，以及会话事件的 agentId 或工作区事件的 workspaceId。")}
          {bodyFormat === "form" && " " + tx("表单填写扁平 JSON 对象，数组值发送为同名的多个字段。")}
          {" "}{tx("自定义请求体的字符串值仅支持")}{"{{text}}、{{event}}、{{agentId}}、{{workspaceId}}、{{deliveryId}}"}{tx("；仅替换一次。事件字段请先在通知正文中组合。")}
          {" "}{tx("自定义请求体须使用当前事件提供的 ID 占位符。")}</Text>
      </> : <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("GET 和 HEAD 不发送请求体；选择这两种方法时会清除自定义请求体。")}</Text>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <RuleButton label={testing ? tx("测试发送中…") : tx("发送测试通知")} disabled={testing || !target.url?.trim()} theme={theme} onPress={() => void runWebhookTest()} />
        {testResult && <Text accessibilityRole={testResult.ok ? undefined : "alert"} style={{ flex: 1, minWidth: 160, fontSize: 12, lineHeight: 18, color: testResult.ok ? theme.colors.statusSuccess : theme.colors.statusDanger }}>{testResult.local ? builtin(testResult.message) : testResult.message}</Text>}
      </View>
    </> : <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("始终加载")}</Text>
      <SegmentedControl
        label={tx("始终加载")}
        value={alwaysLoad}
        options={["default", "true", "false"].map(value => connectionChoice("alwaysLoad", value, locale))}
        theme={theme}
        onValueChange={value => change({ alwaysLoad: value === "default" ? undefined : value === "true" })}
      />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        {connectionChoice("alwaysLoad", alwaysLoad, locale).description}
      </Text>
    </View>}
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("请求头和进程环境变量支持固定值或从执行主机读取环境变量（JSON 源码中写作")}{'{"env":"VARIABLE_NAME"}'}{tx("）；所引用的环境变量缺失时会停止执行。")}</Text>
  </View>;
}
