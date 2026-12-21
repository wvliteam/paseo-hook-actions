import { collectionChanges, sharesPriority, type ChangeKind } from "./rule-management";
import { serializeDirtySnapshot } from "./config-snapshot";
import { recoveryCatalog, viewRecovery, type RecoverySettings } from "../shared/contracts";
import type { ActionTemplate } from "../shared/action-templates";
import { missingActionTargetId, type ActionList, type HookRule, type Target } from "../shared/hook-actions";
import type { RecoveryRule } from "../shared/rules";
import { editableShortcutSettings, validateRuleSettings } from "./shortcut-settings";
import { storedTargetSignature } from "./webhook-test-guard";

export type ConflictGroup = "rules" | "hookRules" | "actionLists" | "targets";

export type ConflictOverwriteItem = {
  group: ConflictGroup;
  id: string;
  kind: ChangeKind;
  targetKind?: Target["kind"];
};

export type ConflictOverwritePlan = {
  items: ConflictOverwriteItem[];
  validationError: string | null;
  validationDetails?: readonly ConflictValidationIssue[];
  checkedValues: RecoverySettings | null;
  checkedWire: Record<string, unknown> | null;
  protectedOrder: Array<{ group: "rules" | "hookRules"; entries: Array<{ id: string; retained: boolean }> }>;
  preservedRemote: {
    enabled: boolean;
  };
};

function targetIdentity(target: Target): string {
  return `${target.kind}:${target.id}`;
}

function diffTargets(remote: readonly Target[], pending: readonly Target[]): ConflictOverwriteItem[] {
  const items: ConflictOverwriteItem[] = [];
  const remoteMap = new Map(remote.map(entry => [targetIdentity(entry), entry] as const));
  const pendingMap = new Map(pending.map(entry => [targetIdentity(entry), entry] as const));

  for (const entry of pending) {
    const key = targetIdentity(entry);
    const previous = remoteMap.get(key);
    if (!previous) items.push({ group: "targets", id: entry.id, kind: "added", targetKind: entry.kind });
    else if (storedTargetSignature(previous) !== storedTargetSignature(entry)) {
      items.push({ group: "targets", id: entry.id, kind: "changed", targetKind: entry.kind });
    }
  }
  for (const entry of remote) {
    if (!pendingMap.has(targetIdentity(entry))) {
      items.push({ group: "targets", id: entry.id, kind: "removed", targetKind: entry.kind });
    }
  }
  return items;
}

type Wire = Record<string, unknown>;
type WireEntry = Wire & { id: string };
const orderedGroups = ["rules", "hookRules"] as const;
const checkedGroups = [...orderedGroups, "actionLists"] as const;

function isEntry(value: unknown): value is WireEntry {
  return typeof value === "object" && value !== null && "id" in value && typeof value.id === "string" && value.id.length > 0;
}

function entries(wire: Wire, group: string): WireEntry[] | null {
  const rows = wire[group];
  return Array.isArray(rows) && rows.every(isEntry) && new Set(rows.map(row => row.id)).size === rows.length ? rows : null;
}

type ConflictValidationIssue = { context?: string; message: string };

function validationIssues(payload: Wire, issues: readonly { path: PropertyKey[]; message: string }[]): ConflictValidationIssue[] {
  return issues.map(({ path, message }) => {
    const [collection, index] = path;
    const rows = typeof collection === "string" ? payload[collection] : undefined;
    const row = Array.isArray(rows) && typeof index === "number" ? rows[index] : undefined;
    return { context: isEntry(row) ? row.id : path.map(String).join("."), message };
  });
}

function issueLabel({ context, message }: ConflictValidationIssue): string {
  return context ? context + " · " + message : message;
}

export function formatConflictValidationError(plan: ConflictOverwritePlan, translate: (message: string) => string): string {
  return plan.validationDetails
    ? plan.validationDetails.map(issue => issueLabel({ ...issue, message: translate(issue.message) })).join("\n")
    : translate(plan.validationError ?? "");
}

function diffCatalogWires(beforeWire: Wire, afterWire: Wire): ConflictOverwriteItem[] | null {
  const beforeView = viewRecovery(beforeWire);
  const afterView = viewRecovery(afterWire);
  if (beforeView.frozen || afterView.frozen) return null;
  const items: ConflictOverwriteItem[] = [];
  for (const group of checkedGroups) {
    const before = entries(beforeWire, group);
    const after = entries(afterWire, group);
    if (!before || !after) return null;
    items.push(...collectionChanges(group, before, after));
  }
  items.push(...diffTargets(beforeView.values.targets, afterView.values.targets));
  return items;
}

/** Independent of the local draft: compare the saved baseline with the reviewed remote revision. */
export function summarizeRemoteChanges(baselineWire: Wire | undefined, remoteWire: Wire): ConflictOverwriteItem[] | null {
  if (!baselineWire) return null;
  const baseline = recoveryCatalog.schema.safeParse(baselineWire);
  const remote = recoveryCatalog.schema.safeParse(remoteWire);
  return baseline.success && remote.success ? diffCatalogWires(baseline.data, remote.data) : null;
}

/**
 * Place every protected entry between its surviving old neighbors if possible.
 * The catalog default keeps their absolute slots; inserting/removing another
 * rule can move a protected entry across an existing match even without a
 * direct reorder. Reject an edit that cannot keep all old priority relations.
 */
function keepProtectedPriority(
  group: "rules" | "hookRules",
  remote: readonly WireEntry[],
  pending: readonly WireEntry[],
  protectedIds: ReadonlySet<string>,
): { rows: WireEntry[]; problem?: never } | { problem: string; rows?: never } {
  if (!protectedIds.size) return { rows: [...pending] };
  const active = pending.filter(row => !protectedIds.has(row.id));
  const previousPositions = new Map(remote.map((entry, index) => [entry.id, index]));
  const retained = pending.filter(row => protectedIds.has(row.id));
  const placements: { row: WireEntry; earliestSlot: number; latestSlot: number; preferredSlot: number }[] = [];
  let activeBefore = 0;
  for (const [position, original] of remote.entries()) {
    if (!protectedIds.has(original.id)) {
      activeBefore++;
      continue;
    }
    const saved = retained.find(row => row.id === original.id);
    if (!saved || serializeDirtySnapshot(saved) !== serializeDirtySnapshot(original)) {
      return { problem: original.id };
    }
    let earliestSlot = 0;
    let latestSlot = active.length;
    for (const [index, neighbor] of active.entries()) {
      const previous = previousPositions.get(neighbor.id);
      if (previous === undefined) continue;
      if (!sharesPriority(group, original, remote[previous])) continue;
      if (!sharesPriority(group, original, neighbor)) continue;
      if (previous < position) earliestSlot = index + 1;
      else latestSlot = Math.min(latestSlot, index);
    }
    placements.push({ row: saved, earliestSlot, latestSlot, preferredSlot: activeBefore });
  }

  // Propagate minimum slots forward so a later retained rule cannot pass a competing one.
  for (const [index, placement] of placements.entries()) {
    for (const earlier of placements.slice(0, index)) {
      if (sharesPriority(group, earlier.row, placement.row)) {
        placement.earliestSlot = Math.max(placement.earliestSlot, earlier.earliestSlot);
      }
    }
    if (placement.earliestSlot > placement.latestSlot) return { problem: placement.row.id };
  }
  const slots = new Map<number, WireEntry[]>();
  // Assign from the end. Each chosen slot limits how late its competitors can be placed.
  while (placements.length) {
    const placement = placements.pop()!;
    const slot = Math.max(placement.earliestSlot, Math.min(placement.preferredSlot, placement.latestSlot));
    const sameSlot = slots.get(slot) ?? [];
    sameSlot.unshift(placement.row);
    slots.set(slot, sameSlot);
    for (const earlier of placements) {
      if (sharesPriority(group, earlier.row, placement.row)) earlier.latestSlot = Math.min(earlier.latestSlot, slot);
    }
  }
  const rows: WireEntry[] = [];
  for (const [i, row] of active.entries()) rows.push(...(slots.get(i) ?? []), row);
  rows.push(...(slots.get(active.length) ?? []));
  return { rows };
}

/**
 * Computes the actual overwrite impact (`remoteAtR1 -> pendingWrite`) for a revision conflict
 * without mutating the draft baseline or undo history. Scalar switch and execution-guard fields
 * always come from the full remote document. Staged targets are appended to the remote targets,
 * reusing identical definitions already saved there.
 */
export function buildConflictOverwritePlan(params: {
  remoteWire: Wire;
  localDraft: {
    rules: RecoveryRule[];
    hookRules: HookRule[];
    actionLists: ActionList[];
  };
  stagedTargets?: Target[];
  templates: ActionTemplate[];
  targetDependenciesKnown: boolean;
}): ConflictOverwritePlan {
  const remote = recoveryCatalog.schema.safeParse(params.remoteWire);
  const preservedRemote = { enabled: remote.success && remote.data.enabled === true };
  const fail = (error: string | readonly ConflictValidationIssue[]): ConflictOverwritePlan => ({
    items: [], validationError: typeof error === "string" ? error : error.map(issueLabel).join("\n"),
    validationDetails: typeof error === "string" ? undefined : error,
    checkedValues: null, checkedWire: null, protectedOrder: [], preservedRemote,
  });
  if (!remote.success) return fail(validationIssues(params.remoteWire, remote.error.issues));
  const remoteView = viewRecovery(remote.data);
  if (remoteView.frozen) return fail("无法核对高版本保留条目，请在新版插件中检查后重试。");
  const unavailable = remoteView.unavailable;
  const unavailableRules = unavailable.filter(entry => entry.collection === "rules" || entry.collection === "hookRules");
  const reservedRuleIds = unavailableRules.map(entry => entry.key);
  const protectedActionListIds = unavailableRules.flatMap(({ original }) =>
    typeof original.actionListId === "string" ? [original.actionListId] : []);
  const remoteEditable = editableShortcutSettings(remoteView.values, params.templates);
  const targets = [...remoteEditable.targets];
  for (const stagedTarget of params.stagedTargets ?? []) {
    const existing = targets.find(target => target.id === stagedTarget.id);
    if (!existing) {
      targets.push(stagedTarget);
    } else if (storedTargetSignature(existing) !== storedTargetSignature(stagedTarget)) {
      return fail([{
        context: stagedTarget.id,
        message: "目标标识已被占用，远端目标与暂存目标的定义不同。若没有草稿引用，请直接修改暂存目标的标识；若有引用，请先在「动作与目标 → 通知与 MCP」中另建一个不同标识的暂存目标，把草稿规则或共享动作链改绑到新目标，再移除原暂存目标并重新核对差异。",
      }]);
    }
  }
  const pendingRaw: RecoverySettings = {
    ...remoteEditable,
    rules: params.localDraft.rules,
    hookRules: params.localDraft.hookRules,
    actionLists: params.localDraft.actionLists,
    targets,
  };
  const validation = validateRuleSettings(
    pendingRaw,
    params.templates,
    remoteView.values,
    reservedRuleIds,
    protectedActionListIds,
    params.targetDependenciesKnown && !unavailable.length,
  );
  if (!validation.values) return fail(validation.details ?? validation.error);

  // Rule validation checks chains used by rules. An unused legacy chain may
  // already be missing a target, but a new or edited chain must be valid.
  const referencedLists = new Set([...validation.values.rules, ...validation.values.hookRules].map(rule => rule.actionListId));
  for (const list of validation.values.actionLists) {
    if (referencedLists.has(list.id)) continue;
    const previous = remoteEditable.actionLists.find(entry => entry.id === list.id);
    if (previous) {
      const comparable = { ...list, definitionVersion: previous.definitionVersion };
      if (serializeDirtySnapshot(previous) === serializeDirtySnapshot(comparable)) continue;
    }
    const missing = list.actions.some(action => !action.shortcutId && missingActionTargetId(action, targets) !== undefined);
    if (missing) return fail([{ context: list.id, message: "请选择已登记的目标" }]);
  }

  const candidate = remoteView.serialize(validation.values);
  // Full-catalog validation sees collisions with opaque future IDs and all
  // preserved cross-document references. Editable projection validation alone
  // can't see these. Don't offer Confirm when the complete payload is invalid.
  const checked = recoveryCatalog.schema.safeParse(candidate);
  if (!checked.success) return fail(validationIssues(candidate, checked.error.issues));

  const planned = { ...checked.data };
  const protectedOrder: ConflictOverwritePlan["protectedOrder"] = [];
  for (const group of orderedGroups) {
    const before = entries(remote.data, group);
    const after = entries(planned, group);
    if (!before || !after) return fail("无法核对高版本保留条目，请在新版插件中检查后重试。");
    const protectedIds = new Set(unavailable.filter(entry => entry.collection === group).map(entry => entry.key));
    const anchored = keepProtectedPriority(group, before, after, protectedIds);
    if (!anchored.rows) return fail([{ context: anchored.problem, message: "无法保留高版本规则的原有优先关系，请调整草稿顺序后重试。" }]);
    planned[group] = anchored.rows;
    if (protectedIds.size) protectedOrder.push({
      group,
      entries: anchored.rows.map(row => ({ id: row.id, retained: protectedIds.has(row.id) })),
    });
  }
  const pending = recoveryCatalog.schema.safeParse(planned);
  if (!pending.success) return fail(validationIssues(planned, pending.error.issues));

  const items = diffCatalogWires(remote.data, pending.data);
  if (!items) return fail("无法核对高版本保留条目，请在新版插件中检查后重试。");

  return {
    items, validationError: null, checkedValues: validation.values, checkedWire: pending.data,
    protectedOrder, preservedRemote,
  };
}
