import assert from "node:assert/strict";
import test from "node:test";
import { appendTargetDraft, createTargetDraft, patchTargetDraft, removeTargetDraft, targetDraftSnapshot } from "../client/target-editor-state";
import type { Target } from "../shared/hook-actions";

const target = (id: string): Target => ({ kind: "webhook", id, url: "https://example.invalid/hook", body: null });

test("adding and deleting a temporary JSON target restores a clean snapshot and never recycles a row key", () => {
  const initial = createTargetDraft([target("saved")]);
  let draft = appendTargetDraft(initial, target(""));
  draft = patchTargetDraft(draft, 1, { body: NaN }, { field: "body", text: "{ unfinished" });
  assert.notEqual(targetDraftSnapshot(draft), targetDraftSnapshot(initial));
  draft = removeTargetDraft(draft, 1);
  assert.equal(targetDraftSnapshot(draft), targetDraftSnapshot(initial));
  draft = appendTargetDraft(draft, target(""));
  assert.equal(draft.rows[1].key, 2);
  assert.deepEqual(draft.rows[1].rawFields, {});
});

test("raw JSON follows its row through removal, reordering and editable target ID changes", () => {
  const initial = createTargetDraft([target("removed"), target("kept")]);
  let draft = patchTargetDraft(initial, 0, { body: NaN }, { field: "body", text: "{ first" });
  draft = patchTargetDraft(draft, 1, { body: null }, { field: "body", text: " null " });
  draft = { ...draft, rows: [...draft.rows].reverse() };
  draft = patchTargetDraft(draft, 1, { id: "renamed" });
  draft = removeTargetDraft(draft, 0);
  assert.deepEqual(draft.rows.map(row => [row.key, row.target.id, row.rawFields.body]), [[1, "renamed", " null "]]);
  const clean = createTargetDraft([target("renamed")]);
  assert.notEqual(targetDraftSnapshot(draft), targetDraftSnapshot(clean));
  draft = patchTargetDraft(draft, 1, { body: null }, { field: "body", text: null });
  assert.equal(targetDraftSnapshot(draft), targetDraftSnapshot(clean));
});

test("changing to transport or format without the JSON field clears only that row's hidden raw inputs", () => {
  let draft = createTargetDraft([target("first"), target("second")]);
  draft = patchTargetDraft(draft, 0, { body: null }, { field: "body", text: " null " });
  draft = patchTargetDraft(draft, 1, { body: null }, { field: "body", text: "\nnull" });
  draft = patchTargetDraft(draft, 0, { bodyFormat: "text", body: "null" });
  assert.equal(draft.rows[0].rawFields.body, undefined);
  assert.equal(draft.rows[1].rawFields.body, "\nnull");
});
