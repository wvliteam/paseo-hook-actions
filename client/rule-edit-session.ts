import type { RecoverySettings } from "../shared/contracts";
import { resolveFailure, type ActionList } from "../shared/hook-actions";
import { editableActions, type RecoveryRule } from "../shared/rules";

export type DraftBaseSnapshot = {
  values: RecoverySettings;
  revision: string;
};

export type RuleEditSession = {
  originalId: string;
  index: number;
  rule: RecoveryRule;
  sourceListId?: string;
  openedFromView: boolean;
  openedBase: DraftBaseSnapshot;
};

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
}): RuleEditSession | null {
  const rule = params.rules[params.index];
  if (!rule) return null;
  const resolved = resolveFailure(rule, [...params.actionLists]);
  const openedBase: DraftBaseSnapshot = params.isEditing && params.draftBase
    ? params.draftBase
    : { values: params.latestValues, revision: params.latestRevision };
  return {
    originalId: rule.id,
    index: params.index,
    sourceListId: rule.actionListId,
    rule: { ...resolved, actions: editableActions(resolved.actions) },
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
