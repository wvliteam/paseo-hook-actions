export type RuleDragDisableOptions = {
  ruleCount: number;
  hasFilters: boolean;
  blocked?: boolean;
};

/**
 * Disables pointer drag reordering when fewer than two rules exist, filters hide items,
 * or another modal/inline editing state blocks list reordering.
 */
export function isRuleDragDisabled({ ruleCount, hasFilters, blocked = false }: RuleDragDisableOptions): boolean {
  return blocked || hasFilters || ruleCount < 2;
}

export function moveRuleToIndex<T extends { id: string }>(rules: T[], id: string, target: number): T[] {
  const source = rules.findIndex(rule => rule.id === id);
  if (source < 0 || !Number.isInteger(target) || target < 0 || target >= rules.length || source === target) return rules;
  const next = [...rules];
  const [rule] = next.splice(source, 1);
  next.splice(target, 0, rule);
  return next;
}

export type RuleFrame = { id: string; y: number; height: number };

export function ruleDropTarget(frames: RuleFrame[], id: string, offset: number) {
  const source = frames.find(frame => frame.id === id);
  if (!source || frames.length < 2) return { id, offset: 0, after: false };
  const first = frames[0];
  const last = frames[frames.length - 1];
  const sourceCenter = source.y + source.height / 2;
  const boundedOffset = Math.max(first.y + first.height / 2 - sourceCenter, Math.min(offset, last.y + last.height / 2 - sourceCenter));
  const center = sourceCenter + boundedOffset;
  const target = frames.reduce((closest, frame) =>
    Math.abs(frame.y + frame.height / 2 - center) < Math.abs(closest.y + closest.height / 2 - center) ? frame : closest, source);
  return { id: target.id, offset: boundedOffset, after: target.y > source.y };
}
