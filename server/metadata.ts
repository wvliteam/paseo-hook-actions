import type { JsonValue } from "./sdk-types";
import type { HookAction } from "../shared/hook-actions";
import { metadataJsonValue, metadataKeySchema } from "../shared/metadata";
import { bounded } from "./recovery";
import { ActionFailed, DeliveryUncertain, type Session } from "./types";

function metadataPatch(action: Extract<HookAction, { type: "metadata.set" }>) {
  const patch: Record<string, JsonValue> = {};
  for (const [key, spec] of Object.entries(action.patch)) {
    metadataKeySchema.parse(key);
    if (spec.kind !== "literal") throw new Error("元数据值尚未解析");
    patch[key] = metadataJsonValue.parse(spec.value);
  }
  if (!Object.keys(patch).length) throw new Error("请添加至少一个元数据键");
  return patch;
}

export function applyInitialMetadata(metadata: Record<string, JsonValue> | undefined, action: Extract<HookAction, { type: "metadata.set" }>) {
  const result = { ...metadata };
  for (const [key, value] of Object.entries(metadataPatch(action))) {
    if (value === null) delete result[key];
    else result[key] = value;
  }
  return result;
}

export async function writeMetadata(session: Session, action: Extract<HookAction, { type: "metadata.set" }>,
  signal: AbortSignal, workspaceId: string | null | undefined): Promise<string> {
  if (!session.setMetadata) throw new ActionFailed("当前宿主不支持写入会话元数据");
  const patch = metadataPatch(action);
  const live = await bounded(session.snapshot(), signal);
  if (live.id !== session.id || live.background || live.archivedAt || live.status === "closed" ||
      (live.workspaceId ?? null) !== (workspaceId ?? null) || signal.aborted) throw new Error("会话已变更或动作已取消");
  try {
    // The SDK checks entityMetadata at its transport boundary before making the write.
    await bounded(session.setMetadata(patch), new AbortController().signal);
  } catch (error) {
    if (error instanceof Error && /update the host to use metadata|setAgentMetadata rejected/i.test(error.message)) {
      throw new ActionFailed(error.message.startsWith("Update") ? "当前宿主不支持写入会话元数据" : "宿主已拒绝元数据更新");
    }
    throw new DeliveryUncertain("元数据提交结果待确认");
  }
  return "会话元数据已更新";
}
