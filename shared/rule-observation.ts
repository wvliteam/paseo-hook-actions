import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { requestKinds } from "./event-catalog";

const sample = z.object({
  event: z.enum(["failed", "completed", "permission", "slowRequest", "slowTurn"]),
  provider: z.string().max(64).optional(),
  workspaceId: z.string().max(128).optional(),
  hasTurn: z.boolean(),
  requestKind: z.enum(requestKinds).optional(),
  waitMinutes: z.number().nonnegative().optional(),
  errorCode: z.string().max(80).optional(),
  limitCodeEvidence: z.object({
    semantics: z.literal("codex-limit-legacy-token-v1"),
    status: z.enum(["matched", "not-matched", "unverified"]),
  }).optional(),
});
const decision = z.enum(["received", "disabled", "background", "no-match", "budget-exhausted", "deduplicated", "selected", "started", "rule-skipped", "lower-priority", "terminal", "delegated", "blocked", "deferred"]);
const reasonCode = z.enum([
  "active-recovery", "consumed-by-existing-flow", "workspace-mismatch", "recovery-not-idle",
  "last-error-unverified", "input-turn-mismatch", "previous-uncertain", "workflow-active", "workflow-tripped",
  "permission-projection-invalid", "permission-request-invalid", "permission-schedule-deferred", "settings-unavailable",
]);
const entry = z.object({
  id: z.number(), correlation: z.number().optional(), at: z.number(), event: z.string(), decision,
  ruleId: z.string().optional(), revision: z.string().optional(), reasonCode: reasonCode.optional(), reason: z.string().max(160).optional(), result: z.string().max(30).optional(), sample: sample.optional(),
});
const state = z.object({
  state: z.enum(["off", "active", "capacity"]),
  startedAt: z.number().nullable(), expiresAt: z.number().nullable(), entries: z.array(entry), samples: z.array(entry).optional(), windowId: z.string().optional(),
});
export type ObservationReasonCode = z.infer<typeof reasonCode>;
export type ObservationSample = z.infer<typeof sample>;
export type ObservationEntry = z.infer<typeof entry>;
export type ObservationState = z.infer<typeof state>;
export const observeRulesRpc = defineRpc({
  name: "hooks.observe-rules",
  input: z.object({ agentId: z.string().min(1).max(256), operation: z.enum(["read", "start", "stop"]) }),
  output: state,
});
