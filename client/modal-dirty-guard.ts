import { createContext, useCallback, useEffect, useRef, useState } from "react";
import type { HookEvent } from "../shared/event-catalog";
import { stepIdentity } from "../shared/rules";

export type PendingRuleInputs = {
  values: ReadonlyMap<string, string>;
  set(id: string, value: string | undefined): void;
  remap(mapKey: (id: string) => string | null): void;
};
export type PendingFieldScope = readonly (string | number)[];
export const pendingFieldId = (scope: PendingFieldScope) => "event-field:" + JSON.stringify(scope);

export const pendingInputCopy = {
  provider: "请先点击“添加引擎”或清空自定义引擎输入。",
  field: "请先点击“使用此字段”或重新选择字段。",
  metadataKey: "请先点击“添加元数据键”或清空未添加的键名。",
};

function belongsToScope(id: string, scope: PendingFieldScope) {
  const full = pendingFieldId(scope);
  const prefix = full.slice(0, -1) + ",";
  return id === full || id.startsWith(prefix);
}

export function clearPendingFields(pending: PendingRuleInputs | null, scope: PendingFieldScope) {
  pending?.remap(id => belongsToScope(id, scope) ? null : id);
}

export function hasPendingFields(pending: PendingRuleInputs, scope: PendingFieldScope) {
  for (const id of pending.values.keys()) {
    if (belongsToScope(id, scope)) return true;
  }
  return false;
}

export function pendingActionIssue(pending: PendingRuleInputs, timing: HookEvent | "failed", actions: readonly { stepId?: string }[]) {
  for (const [index, action] of actions.entries()) {
    const stepId = stepIdentity(action, index);
    if (hasPendingFields(pending, ["step", timing, stepId])) {
      return pendingInputCopy.field;
    }
    const metadataKey = pending.values.get(pendingFieldId(["metadata-key", timing, stepId]));
    if (metadataKey?.trim()) {
      return pendingInputCopy.metadataKey;
    }
  }
  return "";
}

export function pendingRuleIssue(pending: PendingRuleInputs, timing: HookEvent | "failed", actions: readonly { stepId?: string }[]) {
  if (hasPendingFields(pending, ["provider", timing])) {
    return pendingInputCopy.provider;
  }
  if (hasPendingFields(pending, ["condition", timing])) {
    return pendingInputCopy.field;
  }
  return pendingActionIssue(pending, timing, actions);
}

/** Conditions use ordered UI slots, not persisted IDs. Remap survivors atomically on removal. */
export function removePendingCondition(
  pending: PendingRuleInputs | null, timing: string, group: number, index: number, removingGroup: boolean,
) {
  const full = pendingFieldId(["condition", timing]);
  const prefix = full.slice(0, -1) + ",";
  pending?.remap(id => {
    if (!id.startsWith(prefix)) return id;
    const [g, i] = JSON.parse("[" + id.slice(prefix.length)) as [number, number];
    if (g === group && i === index) return null;
    if (removingGroup && g > group) return pendingFieldId(["condition", timing, g - 1, i]);
    if (!removingGroup && g === group && i > index) return pendingFieldId(["condition", timing, g, i - 1]);
    return id;
  });
}
export const PendingRuleInputContext = createContext<PendingRuleInputs | null>(null);

/**
 * Tracks whether a modal form differs from its initial open snapshot and intercepts
 * close requests with an in-place confirmation step while preserving dirty inputs.
 */
export function useDirtyModalGuard({
  open,
  snapshot = null,
  initialSnapshot,
  dirty,
  saving = false,
  onDiscard,
}: {
  open: boolean;
  snapshot?: string | null;
  // Parent-owned sessions can outlive the mounted modal. In that case never
  // let the first visible render redefine an already opened session's baseline.
  initialSnapshot?: string | null;
  dirty?: boolean;
  saving?: boolean;
  onDiscard(): void;
}) {
  const initialRef = useRef<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Keep unfinished inputs on the modal session, not on a timing-specific
  // editor that can be unmounted when the user visits another timing.
  const [pending, setPending] = useState<ReadonlyMap<string, string>>(() => new Map());
  const setPendingInput = useCallback((id: string, value: string | undefined) => {
    setPending(current => {
      if (current.get(id) === value) return current;
      const next = new Map(current);
      if (value === undefined) next.delete(id);
      else next.set(id, value);
      return next;
    });
  }, []);

  const remapPendingInputs = useCallback((mapKey: (id: string) => string | null) => {
    setPending(current => {
      let changed = false;
      const next = new Map<string, string>();
      for (const [id, value] of current) {
        const replacement = mapKey(id);
        if (replacement !== id) changed = true;
        if (replacement !== null) next.set(replacement, value);
      }
      return changed ? next : current;
    });
  }, []);
  const clearPending = () => setPending(current => current.size ? new Map() : current);

  if (!open) {
    initialRef.current = null;
  } else if (initialRef.current === null && snapshot !== null) {
    initialRef.current = snapshot;
  }

  const baseline = initialSnapshot === undefined ? initialRef.current : initialSnapshot;
  const isDirty = open && (pending.size > 0 || (dirty ?? (baseline !== null && snapshot !== null && snapshot !== baseline)));
  const showConfirm = open && isDirty && confirmDiscard;

  useEffect(() => {
    if (!open || !isDirty) setConfirmDiscard(false);
    if (!open) setPending(current => current.size ? new Map() : current);
  }, [open, isDirty]);

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    onDiscard();
  };

  const keepEditing = () => {
    setConfirmDiscard(false);
  };

  const confirmDiscardClose = () => {
    if (saving) return;
    setConfirmDiscard(false);
    setPending(current => current.size ? new Map() : current);
    onDiscard();
  };

  return {
    isDirty,
    showConfirm,
    requestClose,
    keepEditing,
    confirmDiscardClose,
    clearPending,
    pendingInputs: { values: pending, set: setPendingInput, remap: remapPendingInputs },
  };
}
