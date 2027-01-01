import { z } from "zod";
import { canonicalType, completionFor } from "./action-bindings";
import { minimumEntryDefinitionVersion } from "./catalog-version";
import { timings, type HookEvent } from "./event-catalog";
import { templateSpec, type ValueSpec } from "./value-spec";
import type { HookAction, HookRule } from "./hook-actions";
import { stepIdentity, type RecoveryRule } from "./rules";

export const completionSchema = z.enum(["accepted", "turn_finished", "compaction_settled", "request_submitted", "decision_generated", "acknowledged", "startup_returned"]);
export const contractSnapshotSchema = z.object({
  definitionVersion: z.number().int().positive(), hook: z.string(), agentId: z.string(), eventId: z.string().nullable(),
  provider: z.string().optional(), workspaceId: z.string().nullable().optional(),
  providers: z.array(z.string()), workspaceIds: z.array(z.string()).optional(),
  conditions: z.array(z.array(z.object({ field: z.string(), op: z.string(), threshold: z.number().optional() }))),
  legacyTrigger: z.object({ errorCodes: z.number(), messageFragments: z.number() }).optional(),
  actions: z.array(z.object({ stepId: z.string(), shortcutId: z.string().optional(), action: z.string(), completion: completionSchema,
    fieldInputs: z.array(z.string()) })),
});

export function parameterFields(action: HookAction) {
  const specs: ValueSpec[] = Object.values(("params" in action && action.params) || {});
  if (action.type === "metadata.set") specs.push(...Object.values(action.patch));
  if ("substitute" in action && action.substitute) {
    const text = "prompt" in action ? action.prompt : "text" in action ? action.text : "";
    specs.push(templateSpec(text));
  }
  return [...new Set(specs.flatMap(spec => spec.kind === "field" ? [spec.fieldId] :
    spec.kind === "template" ? spec.parts.flatMap(part => part.kind === "field" ? [part.fieldId] : []) : []))];
}

export function snapshotContract(event: HookEvent | "failed", agentId: string, eventId: string | null,
  rule: HookRule | RecoveryRule, actions: HookAction[], scope: { provider?: string; workspaceId?: string | null }): z.output<typeof contractSnapshotSchema> {
  const conditions = "event" in rule ? rule.tests : rule.conditions;
  return {
    definitionVersion: Math.max(rule.definitionVersion ?? 1, minimumEntryDefinitionVersion(rule)),
    hook: timings[event].label,
    agentId, eventId, provider: scope.provider, workspaceId: scope.workspaceId, providers: [...rule.providers], workspaceIds: rule.workspaceIds?.slice(),
    // Arbitrary comparison values, prompts, metadata, permission input and webhook bodies may contain private data.
    conditions: (conditions ?? []).map(group => group.map(test => ({ field: test.field, op: test.op,
      ...(test.op === "gte" && Number.isFinite(Number(test.value)) && { threshold: Number(test.value) }) }))),
    ...("trigger" in rule && !conditions && { legacyTrigger: {
      errorCodes: rule.trigger.errorCodes.length, messageFragments: rule.trigger.messageContains.length } }),
    actions: actions.map((action, i) => ({
      stepId: stepIdentity(action, i), ...(action.shortcutId && { shortcutId: action.shortcutId }), action: canonicalType(action), completion: completionFor(action),
      fieldInputs: parameterFields(action),
    })),
  };
}
