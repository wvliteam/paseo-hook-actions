import { randomUUID } from "node:crypto";
import type { RecoverySettings, WebhookTestResult } from "../shared/contracts";
import type { HookEvent } from "../shared/event-catalog";
import type { HookAction, Target } from "../shared/hook-actions";
import { isFeedback } from "../shared/rules";
import type { WebhookEnvelope } from "../shared/targets";
import { ActionFailed, DeliveryUncertain, type Session } from "./types";
import { bounded } from "./recovery";
import { writeMetadata } from "./metadata";
import { webhookRequest } from "./targets";

type Feedback = Extract<HookAction, {type: "note" | "notify"}>;
type NotifyAction = Extract<Feedback, { type: "notify" }>;
export type SessionUpdateAction = Extract<HookAction, { type: "note" | "notify" | "metadata.set" }>;
export const NOTIFY_QUOTA_EXCEEDED = "通知已达到此规则每小时上限";
export type NotificationQuota = { refund(): Promise<void> };
export class NotificationNotSent extends ActionFailed {}
export async function refundNotificationQuota(quota?: NotificationQuota) {
  if (quota) await quota.refund().catch(() => console.error("Unable to refund an unused notification quota"));
}

export type FeedbackEvent = HookEvent | "failed" | "tool.hook_notify";

const DNS_ERROR_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NONAME"]);
const TIMEOUT_ERROR_CODES = new Set([
  "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ABORT_ERR",
]);
const TLS_ERROR_CODES = new Set([
  "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "CERT_NOT_YET_VALID", "ERR_SSL_WRONG_VERSION_NUMBER",
]);

function extractNetworkErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string" && direct) return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string" && nested) return nested;
  }
  return undefined;
}

export function classifyWebhookNetworkError(
  error: unknown,
  timeoutMs: number,
  abortedByTimeout: boolean,
  abortedByCaller: boolean,
): string {
  if (abortedByTimeout) return `请求超时（>${timeoutMs} ms）`;
  if (abortedByCaller) return "测试请求已取消";
  const code = extractNetworkErrorCode(error);
  if (code) {
    if (DNS_ERROR_CODES.has(code)) return "无法解析目标域名，请检查服务地址";
    if (code === "ECONNREFUSED") return "目标服务拒绝连接，请检查端口与服务状态";
    if (code === "ECONNRESET" || code === "EPIPE" || code === "UND_ERR_SOCKET") return "与目标服务的连接被中断，请稍后重试";
    if (TIMEOUT_ERROR_CODES.has(code)) return "连接目标服务超时，请检查网络连通性";
    if (TLS_ERROR_CODES.has(code) || code.startsWith("ERR_TLS_") || code.startsWith("ERR_SSL_")) {
      return "TLS 证书校验失败，请检查目标 HTTPS 配置";
    }
  }
  if (error instanceof TypeError && !code) {
    return "请求地址或请求头格式无效，请检查目标配置";
  }
  return "网络请求失败，请检查地址与网络连通性";
}

const invalidWebhookRequest = "请求地址或请求头格式无效，请检查目标配置";

function prepareWebhookRequest(target: Target, envelope: WebhookEnvelope) {
  const url = target.url;
  if (!url) throw new NotificationNotSent("通知目标缺少 URL");
  let request: ReturnType<typeof webhookRequest>;
  try { request = webhookRequest(target, envelope); }
  catch (error) { throw new NotificationNotSent(error instanceof Error ? error.message : "请求配置解析失败"); }
  // Request construction only validates locally. In particular, Fetch can
  // reject Header ByteString conversion before opening a connection.
  try { new Request(url, request); }
  catch { throw new NotificationNotSent(invalidWebhookRequest); }
  return { url, request, timeoutMs: target.timeoutMs ?? 10000 };
}

function prepareTargetNotification(targetId: string, config: RecoverySettings, envelope: WebhookEnvelope) {
  const target = config.targets.find(value => value.kind === "webhook" && value.id === targetId);
  if (!target) throw new NotificationNotSent("通知目标不存在");
  return prepareWebhookRequest(target, envelope);
}

export function prepareNotification(action: NotifyAction, deliveryId: string, config: RecoverySettings, event: FeedbackEvent, agentId: string) {
  return prepareTargetNotification(action.target, config, { text: action.text, event, agentId, deliveryId });
}

export async function testWebhookTarget(target: Target, signal?: AbortSignal): Promise<WebhookTestResult> {
  const startedAt = Date.now();
  const elapsed = () => Math.max(0, Date.now() - startedAt);
  if (target.kind !== "webhook") {
    return { ok: false, durationMs: elapsed(), message: "仅支持对 Webhook 类型目标发送测试通知" };
  }
  if (!target.url) {
    return { ok: false, durationMs: elapsed(), message: "请先填写通知目标的 HTTP/HTTPS 地址" };
  }
  const delivery = "test-" + randomUUID();
  const envelope: WebhookEnvelope = { text: "Paseo Hook Actions Webhook 连通性测试通知", event: "test", agentId: "test", deliveryId: delivery };
  if (target.body !== undefined) envelope.workspaceId = "test";
  let prepared: ReturnType<typeof prepareWebhookRequest>;
  try {
    prepared = prepareWebhookRequest(target, envelope);
  } catch (error) {
    return { ok: false, durationMs: elapsed(), message: error instanceof Error ? error.message : "请求配置解析失败" };
  }
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const { url, request, timeoutMs } = prepared;
  const timeout = setTimeout(stop, timeoutMs);
  try {
    if (signal?.aborted) return { ok: false, durationMs: elapsed(), message: "测试请求已取消" };
    const response = await fetch(url, {
      ...request,
      signal: abort.signal,
      redirect: "manual",
    });
    await response.body?.cancel().catch(() => {});
    if (response.status >= 300 && response.status < 400) {
      return { ok: false, status: response.status, durationMs: elapsed(), message: `目标返回重定向 HTTP ${response.status}（不支持自动跳转）` };
    }
    if (!response.ok) {
      return { ok: false, status: response.status, durationMs: elapsed(), message: `目标返回 HTTP ${response.status}` };
    }
    return { ok: true, status: response.status, durationMs: elapsed(), message: `测试通知已送达（HTTP ${response.status}，耗时 ${elapsed()} ms）` };
  } catch (error) {
    const abortedByTimeout = abort.signal.aborted && !signal?.aborted;
    const message = classifyWebhookNetworkError(error, timeoutMs, abortedByTimeout, !!signal?.aborted);
    return { ok: false, durationMs: elapsed(), message };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", stop);
  }
}

export async function deliverFeedback(action: Feedback, delivery: string, config: RecoverySettings, signal: AbortSignal,
  event: FeedbackEvent, agentId: string, append: (id: string, text: string) => Promise<void>) {
  if (signal.aborted) throw new Error("反馈投递已取消");
  if (action.type === "note") {
    // Once append has been invoked, retain its acknowledgement even if later steps are canceled.
    try { await bounded(append(delivery, action.text), new AbortController().signal); }
    catch { throw new DeliveryUncertain("备注写入结果待确认"); }
    return "备注已写入";
  }
  const prepared = prepareNotification(action, delivery, config, event, agentId);
  return sendNotification(prepared, signal);
}

export async function deliverWorkspaceNotification({ action, deliveryId, config, signal, event, workspaceId }: {
  action: NotifyAction;
  deliveryId: string;
  config: RecoverySettings;
  signal: AbortSignal;
  event: "workspaceCreated" | "workspaceArchived";
  workspaceId: string;
}) {
  const prepared = prepareTargetNotification(action.target, config, { text: action.text, event, workspaceId, deliveryId });
  return sendNotification(prepared, signal);
}

async function sendNotification({ url, request, timeoutMs }: ReturnType<typeof prepareWebhookRequest>, signal: AbortSignal) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal.addEventListener("abort", stop, { once: true });
  const timeout = setTimeout(stop, timeoutMs);
  try {
    if (signal.aborted) throw new NotificationNotSent("已停止通知投递");
    const response = await fetch(url, { ...request, signal: abort.signal, redirect: "manual" })
      .catch(() => { throw new DeliveryUncertain("通知送达结果待确认"); });
    await response.body?.cancel().catch(() => {});
    if (response.status >= 300 && response.status < 400) throw new ActionFailed("通知目标返回重定向 HTTP " + response.status + "（不支持自动跳转）");
    if (!response.ok) throw new ActionFailed("通知目标返回 HTTP " + response.status);
    return "通知已投递";
  } finally { clearTimeout(timeout); signal.removeEventListener("abort", stop); }
}

export async function performSessionUpdate(
  action: HookAction,
  options: {
    session?: Session;
    delivery: string;
    config: RecoverySettings;
    signal: AbortSignal;
    event: FeedbackEvent;
    agentId: string;
    workspaceId: string | null;
    append: (id: string, text: string) => Promise<void>;
    unsupportedMessage?: string;
  },
): Promise<string> {
  if (action.type === "metadata.set") {
    if (!options.session) throw new Error(options.unsupportedMessage ?? "当前事件不支持元数据更新");
    return writeMetadata(options.session, action, options.signal, options.workspaceId);
  }
  if (!isFeedback(action)) throw new Error(options.unsupportedMessage ?? "不支持的会话更新动作");
  return deliverFeedback(action, options.delivery, options.config, options.signal, options.event, options.agentId, options.append);
}
