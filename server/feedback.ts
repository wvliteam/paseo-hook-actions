import type { RecoverySettings } from "../shared/contracts";
import type { HookEvent } from "../shared/event-catalog";
import type { HookAction } from "../shared/hook-actions";
import { DeliveryUncertain } from "./types";
import { bounded } from "./recovery";
import { connectionValues, webhookBody } from "./targets";

type Feedback = Extract<HookAction, {type: "note" | "notify"}>;

export async function deliverFeedback(action: Feedback, delivery: string, config: RecoverySettings, signal: AbortSignal,
  event: HookEvent | "failed", agentId: string, append: (id: string, text: string) => Promise<void>) {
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
      redirect: "error", headers, body })
      .catch(() => { throw new DeliveryUncertain("通知送达结果待确认"); });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error("通知目标返回 HTTP " + response.status);
    return "通知已投递";
  } finally { clearTimeout(timeout); signal.removeEventListener("abort", stop); }
}
