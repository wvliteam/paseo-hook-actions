import type { ChildProcess } from "node:child_process";
import type { Execution } from "../shared/hook-actions";

type TimelineNote = { item: { type: string; id?: string; kind?: string; data?: unknown } };

export function metadataNoteDelivered(
  history: readonly Execution[], entries: readonly TimelineNote[], first: Pick<Execution, "id" | "turnId">,
) {
  const next = history.find(row => row.id !== first.id && !!row.turnId && row.turnId !== first.turnId &&
    row.ruleId === "read-custom-state" && row.source === "user" && row.state === "confirmed");
  const delivery = next?.steps.find(step => step.type === "note")?.deliveryId;
  return !!delivery && entries.filter(({ item }) => item.type === "plugin" && item.kind === "hook-note" &&
    item.id === delivery && (item.data as { text?: unknown } | undefined)?.text === "ready-for-review").length === 1;
}

// Register before any awaited startup work; close can happen before teardown starts.
export function stopOnClose(child: Pick<ChildProcess, "exitCode" | "signalCode"> & {
  once(event: "close", listener: () => void): unknown;
  kill(signal: NodeJS.Signals): boolean;
}) {
  let closed = false;
  const close = new Promise<true>(resolve => child.once("close", () => { closed = true; resolve(true); }));
  const wait = async (ms: number) => {
    if (closed) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([close, new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), ms); })]);
    } finally { clearTimeout(timer); }
  };
  const running = () => child.exitCode === null && child.signalCode === null;
  return async (timeoutMs = 5000) => {
    if (closed) return;
    if (running()) child.kill("SIGTERM");
    if (await wait(timeoutMs)) return;
    if (running()) child.kill("SIGKILL");
    if (!await wait(timeoutMs)) throw new Error("未确认退出测试 daemon，保留临时目录供检查");
  };
}
