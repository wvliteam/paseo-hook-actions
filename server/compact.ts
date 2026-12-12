import type { RecoverySettings } from "../shared/contracts";
import { isCompletePage } from "./prompt-tracker";
import { assertIdle, assertUsable, bounded, executeCompact, Inbox, sessionConfigHash, timelineScanner } from "./recovery";
import { DeliveryUncertain, type Live, type Session } from "./types";

export async function runThresholdCompact(
  session: Session, messageId: string, settings: RecoverySettings, signal: AbortSignal, pollMs: number,
  prepare: () => Promise<void>, onInbox: (inbox: Inbox) => void, compactAbsoluteCapMs?: number, startTimer?: () => () => void,
): Promise<void> {
  const initial = await bounded(session.snapshot(), signal);
  assertUsable(initial, settings);
  assertIdle(initial);
  const expectedConfig = sessionConfigHash(initial);
  let inbox: Inbox | undefined;
  const waiting: Live[] = [];
  let overflow = false;
  const observation = session.observe(event => {
    if (inbox) inbox.live(event);
    else if (waiting.length < 1024) waiting.push(event);
    else overflow = true;
  });
  let submitted = false;
  try {
    await bounded(observation.ready, signal);
    const baseline = await bounded(session.page(), signal);
    if (!isCompletePage(baseline) || !baseline.epoch || !Number.isSafeInteger(baseline.window.maxSeq) || overflow) {
      throw new Error("无法核对压缩前的时间线");
    }
    const state = { epoch: baseline.epoch, baselineSeq: baseline.window.maxSeq, failedTurnId: null,
      compactMessageId: messageId, resumeMessageId: "", resumeSentAt: null, resumeTurnId: null, resumeUserSeq: null };
    const active = new Inbox(state, { actions: [{ type: "command", command: "compact" }] });
    inbox = active;
    active.armed = true;
    onInbox(active);
    for (const event of waiting) active.live(event);
    waiting.length = 0;
    const scan = timelineScanner(session, active, signal);
    const fence = async () => {
      active.guard();
      const current = await bounded(session.snapshot(), signal);
      assertUsable(current, settings);
      if (current.workspaceId !== initial.workspaceId || sessionConfigHash(current) !== expectedConfig) throw new Error("会话配置或工作区已变更");
      await scan();
      active.guard();
      return current;
    };
    await executeCompact(session, messageId, settings, signal, active, pollMs, fence, {
      prepare, submitting: () => { submitted = true; return startTimer?.(); }, absoluteCapMs: compactAbsoluteCapMs,
    });
  } catch (error) {
    if (submitted) throw new DeliveryUncertain(error instanceof Error ? error.message : "压缩已提交，结果待确认");
    throw error;
  } finally {
    observation.close();
  }
}
