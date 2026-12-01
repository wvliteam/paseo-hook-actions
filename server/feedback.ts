import type { RecoverySettings } from "../shared/contracts";
import type { HookEvent } from "../shared/event-catalog";
import type { HookAction } from "../shared/hook-actions";
import { isFeedback } from "../shared/rules";
import { DeliveryUncertain, type Session } from "./types";
import { bounded } from "./recovery";
import { writeMetadata } from "./metadata";
import { connectionValues, webhookBody } from "./targets";

type Feedback = Extract<HookAction, {type: "note" | "notify"}>;
export type SessionUpdateAction = Extract<HookAction, { type: "note" | "notify" | "metadata.set" }>;
export const NOTIFY_QUOTA_EXCEEDED = "通知已达到此规则每小时上限";

export type FeedbackEvent = HookEvent | "failed" | "tool.hook_notify";

export async function deliverFeedback(action: Feedback, delivery: string, config: RecoverySettings, signal: AbortSignal,
  event: FeedbackEvent, agentId: string, append: (id: string, text: string) => Promise<void>) {
  if (signal.aborted) throw new Error("反馈投递已取消");
  if (action.type === "note") {
    // Once append has been invoked, retain its acknowledgement even if later steps are canceled.
    try { await bounded(append(delivery, action.text), new AbortController().signal); }
    catch { throw new DeliveryUncertain("备注写入结果待确认"); }
    return "备注已写入";
  }
  const target = config.targets.find(t => t.kind === "webhook" && t.id === action.target);
  if (!target) throw new Error("通知目标不存在");
  if (!target.url) throw new Error("通知目标缺少 URL");
  const envelope = { text: action.text, event, agentId, deliveryId: delivery };
  const body = JSON.stringify(target.body === undefined ? envelope : webhookBody(target.body, envelope));
  const headers = { "content-type": "application/json", ...connectionValues(target.headers, true), "idempotency-key": delivery };
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal.addEventListener("abort", stop, { once: true });
  const timeout = setTimeout(stop, target.timeoutMs ?? 10000);
  try {
    if (signal.aborted) throw new Error("已停止通知投递");
    const response = await fetch(target.url, { method: target.method ?? "POST", signal: abort.signal,
      redirect: "manual", headers, body })
      .catch(() => { throw new DeliveryUncertain("通知送达结果待确认"); });
    await response.body?.cancel().catch(() => {});
    if (response.status >= 300 && response.status < 400) throw new Error("通知目标返回重定向 HTTP " + response.status + "（不支持自动跳转）");
    if (!response.ok) throw new Error("通知目标返回 HTTP " + response.status);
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
    reserveNotify?: (limit: number) => Promise<boolean>;
    unsupportedMessage?: string;
  },
): Promise<string> {
  if (action.type === "metadata.set") {
    if (!options.session) throw new Error(options.unsupportedMessage ?? "当前事件不支持元数据更新");
    return writeMetadata(options.session, action, options.signal, options.workspaceId);
  }
  if (!isFeedback(action)) throw new Error(options.unsupportedMessage ?? "不支持的会话更新动作");
  if (action.type === "notify" && action.maxPerHour !== undefined && options.reserveNotify) {
    if (!await options.reserveNotify(action.maxPerHour)) throw new Error(NOTIFY_QUOTA_EXCEEDED);
  }
  return deliverFeedback(action, options.delivery, options.config, options.signal, options.event, options.agentId, options.append);
}
