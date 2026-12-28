import { cloneJsonConfig } from "../shared/clone-json-config";
import type { RecoverySettings } from "../shared/contracts";
import type { HookEvent } from "../shared/event-catalog";
import { resolveFailure, type ActionList, type HookRule } from "../shared/hook-actions";
import { editableActions, type RecoveryRule } from "../shared/rules";
import { serializeDirtySnapshot } from "./config-snapshot";

export type DraftBaseSnapshot = {
  values: RecoverySettings;
  revision: string;
  wire?: Record<string, unknown>;
};

export type NewEventDraft = {
  rule: HookRule;
  initial?: HookRule;
  blocked: string[];
};

export function hasNewRuleDraftChanges({
  failureRule, initialFailure, activeHook, eventDrafts, hasPreset, hasBlockedItems,
}: {
  failureRule: RecoveryRule;
  initialFailure: RecoveryRule | null;
  activeHook: HookRule | null;
  eventDrafts: ReadonlyMap<HookEvent, NewEventDraft>;
  hasPreset: boolean;
  hasBlockedItems: boolean;
}): boolean {
  if (hasPreset || hasBlockedItems ||
    serializeDirtySnapshot(failureRule) !== serializeDirtySnapshot(initialFailure)) return true;

  const hookChanged = (rule: HookRule, initial: HookRule | undefined) =>
    !initial || serializeDirtySnapshot(rule) !== serializeDirtySnapshot(initial);

  // The active form is newer than its cached entry. Other timings retain their
  // own defaults and edits, so visiting a timing alone is not a change.
  if (activeHook && hookChanged(activeHook, eventDrafts.get(activeHook.event)?.initial)) return true;
  for (const [event, entry] of eventDrafts) {
    if (event !== activeHook?.event && (entry.blocked.length > 0 || hookChanged(entry.rule, entry.initial))) return true;
  }
  return false;
}

export type RuleEditSession = {
  originalId: string;
  index: number;
  rule: RecoveryRule;
  sourceListId?: string;
  initialSnapshot: string;
  openedFromView: boolean;
  openedBase: DraftBaseSnapshot;
};

export function editedRecoveryRule({ rule, sourceListId }: RuleEditSession): RecoveryRule {
  if (!sourceListId) return rule;
  return { ...rule, actions: [], actionListId: sourceListId };
}

export type RuleEditConflict = {
  hasConflict: boolean;
  kind: "none" | "deleted" | "reordered" | "modified";
  remoteIndex: number;
};

export function createRuleEditSession(params: {
  rules: readonly RecoveryRule[];
  index: number;
  actionLists: readonly ActionList[];
  isEditing: boolean;
  draftBase: DraftBaseSnapshot | null;
  latestValues: RecoverySettings;
  latestRevision: string;
  latestWire?: Record<string, unknown>;
}): RuleEditSession | null {
  const rule = params.rules[params.index];
  if (!rule) return null;
  const resolved = resolveFailure(rule, [...params.actionLists]);
  const editableRule = { ...resolved, actions: editableActions(resolved.actions) };
  const openedBase: DraftBaseSnapshot = params.isEditing && params.draftBase
    ? params.draftBase
    : { values: params.latestValues, revision: params.latestRevision, wire: params.latestWire };
  return {
    originalId: rule.id,
    index: params.index,
    sourceListId: rule.actionListId,
    rule: editableRule,
    initialSnapshot: serializeDirtySnapshot({ rule: editableRule, sourceListId: rule.actionListId }),
    openedFromView: !params.isEditing,
    openedBase,
  };
}

export function inspectRuleEditConflict(
  session: Pick<RuleEditSession, "originalId" | "index" | "openedBase">,
  latestValues: RecoverySettings,
  latestRevision: string,
): RuleEditConflict {
  if (session.openedBase.revision === latestRevision) {
    return { hasConflict: false, kind: "none", remoteIndex: session.index };
  }
  const remoteIndex = latestValues.rules.findIndex(rule => rule.id === session.originalId);
  if (remoteIndex === -1) {
    return { hasConflict: true, kind: "deleted", remoteIndex: -1 };
  }
  if (remoteIndex !== session.index) {
    return { hasConflict: true, kind: "reordered", remoteIndex };
  }
  return { hasConflict: true, kind: "modified", remoteIndex };
}

export function resolveEditTargetIndex(
  rulesDraft: readonly RecoveryRule[],
  session: Pick<RuleEditSession, "originalId" | "index">,
): number {
  const byId = rulesDraft.findIndex(rule => rule.id === session.originalId);
  if (byId >= 0) return byId;
  return session.index >= 0 && session.index < rulesDraft.length ? session.index : -1;
}

export function applyEditedRuleToDraft(
  rulesDraft: readonly RecoveryRule[],
  session: Pick<RuleEditSession, "originalId" | "index">,
  updatedRule: RecoveryRule,
): { targetIndex: number; nextRules: RecoveryRule[] } {
  const targetIndex = resolveEditTargetIndex(rulesDraft, session);
  if (targetIndex < 0) {
    return { targetIndex: rulesDraft.length, nextRules: [...rulesDraft, updatedRule] };
  }
  return {
    targetIndex,
    nextRules: rulesDraft.map((rule, index) => (index === targetIndex ? updatedRule : rule)),
  };
}

export type HookRuleEditSession = {
  originalId: string;
  index: number;
  rule: HookRule;
  drafts: Map<HookEvent, HookRule>;
  initialEvent: HookEvent;
  initialSnapshot: string;
  openedFromView: boolean;
  openedBase: DraftBaseSnapshot;
};

export function createHookRuleEditSession(params: {
  hookRules: readonly HookRule[];
  index: number;
  isEditing: boolean;
  draftBase: DraftBaseSnapshot | null;
  latestValues: RecoverySettings;
  latestRevision: string;
  latestWire?: Record<string, unknown>;
}): HookRuleEditSession | null {
  const rule = params.hookRules[params.index];
  if (!rule) return null;
  const openedBase: DraftBaseSnapshot = params.isEditing && params.draftBase
    ? params.draftBase
    : { values: params.latestValues, revision: params.latestRevision, wire: params.latestWire };
  return {
    originalId: rule.id,
    index: params.index,
    rule: cloneJsonConfig(rule),
    drafts: new Map(),
    initialEvent: rule.event,
    initialSnapshot: serializeDirtySnapshot(rule),
    openedFromView: !params.isEditing,
    openedBase,
  };
}

export function isHookEditDirty(session: HookRuleEditSession): boolean {
  if (serializeDirtySnapshot(session.rule) !== session.initialSnapshot) return true;
  return [...session.drafts].some(([event, rule]) =>
    event !== session.rule.event &&
    serializeDirtySnapshot({ ...rule, event: session.initialEvent }) !== session.initialSnapshot);
}

export function inspectHookRuleEditConflict(
  session: Pick<HookRuleEditSession, "originalId" | "index" | "openedBase">,
  latestValues: RecoverySettings,
  latestRevision: string,
): RuleEditConflict {
  if (session.openedBase.revision === latestRevision) {
    return { hasConflict: false, kind: "none", remoteIndex: session.index };
  }
  const remoteIndex = latestValues.hookRules.findIndex(rule => rule.id === session.originalId);
  if (remoteIndex === -1) {
    return { hasConflict: true, kind: "deleted", remoteIndex: -1 };
  }
  if (remoteIndex !== session.index) {
    return { hasConflict: true, kind: "reordered", remoteIndex };
  }
  return { hasConflict: true, kind: "modified", remoteIndex };
}

export function resolveHookEditTargetIndex(
  hookRulesDraft: readonly HookRule[],
  session: Pick<HookRuleEditSession, "originalId" | "index">,
): number {
  const byId = hookRulesDraft.findIndex(rule => rule.id === session.originalId);
  if (byId >= 0) return byId;
  return session.index >= 0 && session.index < hookRulesDraft.length ? session.index : -1;
}

export function applyEditedHookRuleToDraft(
  hookRulesDraft: readonly HookRule[],
  session: Pick<HookRuleEditSession, "originalId" | "index">,
  updatedRule: HookRule,
): { targetIndex: number; nextHookRules: HookRule[] } {
  const targetIndex = resolveHookEditTargetIndex(hookRulesDraft, session);
  if (targetIndex < 0) {
    return { targetIndex: hookRulesDraft.length, nextHookRules: [...hookRulesDraft, updatedRule] };
  }
  return {
    targetIndex,
    nextHookRules: hookRulesDraft.map((rule, index) => (index === targetIndex ? updatedRule : rule)),
  };
}
