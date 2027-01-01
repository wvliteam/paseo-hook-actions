# Paseo Hook Actions

<img src="assets/icon.png" alt="Paseo Hook Actions" width="96" height="96" />

Automate ordered hook-triggered actions for Paseo agents, starting with out-of-the-box error recovery for Codex turn limits.

By default, only one rule is enabled: when a Codex turn fails with `session_turn_limit_exceeded`, the plugin sends `/compact` in the original session, waits for the compaction event, and submits one continuation prompt. It never forks a session, replays tools, approves permissions, or loops if the limit recurs.

All other automation is opt-in: timeline notes, webhook notifications, custom session metadata updates, automatic tool-permission responses, follow-up prompt chains, and workspace-scoped session startup configuration (system instructions, session environment variables, built-in agent tools `session_context` / `hook_metadata_get` / `hook_metadata_set` / `hook_notify` / `hook_status`, and MCP servers).

> A completed compaction event does not prove that a third-party provider has reset its turn counter. If the continuation still reaches the limit, the plugin stops and reports the incident.

Worktree rules can change the destination, branch or slug before creation, then require a file or directory before workspace registration. Either hook can reject creation. Terminal and command rules can reject a launch, set environment variables or supply a launcher (`wrap`). Command rules cover worktree setup, teardown and port scripts only. Interactive agent startup rules also accept `wrap` for providers with `launchWrap` support. Use an absolute executable path on the daemon and enter each argument separately. A wrapped terminal loses Paseo shell integration, including script completion reporting.

Workspace rules can set a title and metadata before creation, then notify a webhook after creation or archive. Archive checks can warn about running agents, pending requests or unfinished recovery. Preview runs the same read-only checks. Force archive skips warnings. Workspace notifications use `workspaceId` in place of `agentId` and count hourly limits per rule and workspace.

Agent creation rules scoped to a workspace can save the model, mode, thinking option, metadata, environment variables and MCP servers on a new agent. These settings survive plugin removal. Use an open rule for temporary environment variables or MCP access, especially when a target resolves credentials. After creation, rules can add notes, notify a webhook or update metadata.

Message rules allow or refuse a prompt before dispatch or queueing based on its text and source. Attachments and background status are unavailable. If an optional decision hook fails or times out, Paseo ignores its decision. Paseo treats a required hook error as a denial. A skipped permission rule or failed earlier action can return no decision without raising a hook error.

## Install

Requires Paseo daemon `>=0.23.2` with plugins enabled.

### From the Paseo plugin directory (recommended)

```sh
paseo plugin add wvliteam/hook-actions
```

### From a local checkout (development)

```sh
git clone https://github.com/wvliteam/paseo-hook-actions.git
cd paseo-hook-actions
npm ci
paseo plugin install /absolute/path/to/paseo-hook-actions
```

The lockfile uses the public npm registry, the same source as CI. See [the browser preview guide](https://github.com/wvliteam/paseo-hook-actions/blob/main/preview/README.md) for the standalone settings preview.

The repository and package are named `paseo-hook-actions`, and the registry listing ID is `wvliteam/hook-actions`. The runtime plugin ID remains `paseo-turn-limit-recovery` to preserve existing settings and recovery journals.

## Controls

- **Move rules between hosts.** Copy the dependency list alongside a v1 export. In the import preview, verify same-ID references or map them to compatible local targets and saved actions. When merging, you can also map shared chains omitted from the bundle. Resolve missing dependencies before importing into the draft.
- **Rule versions.** In **Import / Export**, save a named version of the current rule draft on this host. Review changes against a saved version and preview a restore through the **Replace** workflow. Versions include inline parameters and shared chains. They exclude connection settings, the action library, execution guards and the global switch. Restoring takes effect only after you import into the draft and save the rules.
- **Rule statistics.** Open the session history to summarize all retained records matching the applied filters, including unloaded pages. Execution counts exclude skipped and canceled records. The failure rate counts failures among confirmed completions and failures. Average step duration uses measured steps only.
  Sort by recency, failure count, or average step duration. Each failed record contributes to one failure category. Select **View records** to inspect a rule with the applied filters, or **View failures** to limit the results to failures for that rule.
  Search by part of a rule ID to narrow the statistics list locally. **Back to rule statistics** restores the previous filters, rule ID input, search and sort order. Applying or clearing filters ends that return path. A notice marks edits to the rule ID or time range that you have yet to apply.

For timeout reminders, keep the required **Greater than or equal** condition in each group. Adding **Equal** can cause a missed reminder if the timer runs even one millisecond late. If a reminder file or the settings needed to start dispatch are temporarily unreadable when the reminder is due, the plugin checks again after 30 seconds. It never automatically resends an action with an uncertain delivery result.

In **Preview matches**, search foreground sessions by title or ID. When comparing an observed sample against a draft, the preview flags parameter changes without displaying the values. In execution history, expand a record to copy its full rule ID and reason or filter by that rule while keeping the other applied filters.

The settings and status UI follows the host language, supporting Simplified Chinese and English; other languages fall back to English. Chinese control names below are reference labels and appear translated in an English UI.

- **Settings → Plugins → Paseo Hook Actions → 插件设置** lets you toggle **启用自动规则**. The three tabs cover rules, reusable actions and targets, and execution guards. Use **新增规则** for presets. **预览匹配** explains the first match, shadowed rules, failed conditions and invalid action references for the current sample. Timeout reminders are evaluated independently. The preview never runs actions. Drag the row grip or use tap or keyboard controls in edit mode to reorder rules, then select **保存规则** to apply.
- **First-time setup**: check the connection and the daemon's effective settings in the setup card. Choose one workspace and review the synthetic example and any priority warning. Adding the disabled completion-note draft finds and highlights it in the rules list; it runs only after you save, explicitly enable the rule, and enable automatic rules.
- **Check a draft before saving.** Look for duplicate conditions, rules covered by an earlier unconditional rule, and contradictory numeric bounds. The warnings are advisory. Reminder rules can fire independently even when their conditions are identical.
- **Why didn't it run?** Start a five-minute observation in the affected session’s **Rule execution status** before reproducing the issue. Expand an event to see the recorded decisions. In **Preview matches**, select the session and read its samples. You can compare a single failed or completed turn, permission request, or timeout evaluation, or choose **Compare all samples** to review up to 12 at once. Open a result to inspect which rules and steps would change. Missing evidence is marked indeterminate. If automatic rules are off, the comparison assumes they are on. It never changes settings, replays events, or runs actions. See the [observation guide](RULES.md#43-首次设置观察与草稿对比).
- **New webhook and MCP targets** can be added to a rule draft from the target manager or from a step with no available target. Canceling the step's rule editor leaves the target in the page draft. Save rules to persist both changes and make the target available to the action library. Saved targets are read-only during rule editing.
- **Concurrent changes** are preserved when adding a rule directly to the latest list. If a draft conflicts with a newer revision, review the differences before confirming the save, or discard the draft. A confirmed save can overwrite remote rules and shared action chains. It preserves existing remote notification and MCP targets and can add new targets from the draft. A matching target ID with a different definition blocks the save.
- **Rule management** in v0.1.9 supports searchable names and notes. Under **More filters**, combine explicit providers and workspaces with action types, including steps in shared chains. In edit mode, select individual rows or all visible results to enable, disable, delete or export them. Review the changed IDs and undo or redo up to 30 draft edits before saving.
- **Import / Export** transfers rules and shared chains via text or a local JSON file in supported browsers. **Export selected** includes only the chains those rules reference. Use **Merge** for these exports. Review missing dependencies and optionally rename conflicting IDs. Renamed rules start disabled. **Replace** requires a full v1 export with all three arrays and removes entries missing from the file. Empty arrays clear their corresponding groups. Standalone targets and the action library are not exported. Before saving imported rules, review each `wrap` executable and its arguments. The daemon runs that program on matching launches. Before sharing the JSON, check inline prompts, environment values, launcher arguments and saved-action parameter snapshots. See the [configuration guide](RULES.md#11-多端编辑和-json-导入).
- **Save boundaries**: you can pause automatic rules immediately while editing. Pausing keeps the draft without saving it, and saving the draft does not turn automatic rules back on. You can only re-enable them after leaving edit mode. Rule changes take effect when you select **保存规则**; a failed save keeps the draft for retry. The editor checks for external changes against the revision you opened.
- **Rule editing**: blank failure and event rules start disabled. Scene presets supply their own enabled state. Edit action parameters inline, or select **转为内联编辑** to make an independent copy of a saved action. Copying either kind of rule creates a disabled rule with a unique ID. Other event rules support search, event and enabled-state filters; tap or keyboard position selection still includes the full list while filtered, and dragging is disabled until filters are cleared.
- **Advanced execution guards (高级执行保护)**: configure recovery limits, concurrent compactions, continuation observation, settlement and follow-up prompt budgets. Each settings form keeps its own draft. Advanced guards merge external changes per field; **采用最新值** replaces only conflicting fields. See [the parameter reference](HOOKS-ACTIONS.zh-CN.md#11-高级执行保护) for units, ranges and defaults.
- **Target management**: standalone target management is unavailable while the action library cannot be read. Deleting a target or changing its ID or kind requires a complete dependency check. Update any references first, including saved actions and shared chains that no rule currently uses.
- **Webhook checks**: select **发送测试通知** in a target editor to send the current draft from the daemon before saving. This sends a real request. Editing the connection clears old results and prevents late responses from replacing the current result.
- **Agent panel (规则执行状态)**: inspect the current incident and, by default, the latest 20 executions. Use **加载更多记录** to fetch older pages or **重新读取原始记录** to bypass the display cache and restart from the first page. Search retained history by event, result, exact rule ID or local start time before pagination. Expand a record for measured step durations and failure categories. **导出诊断** exports a JSON summary of the loaded results with rule IDs and timings, excluding raw errors, prompts and connection details. You can also manually retry a confirmed limit error, release uncertain workflow locks, or cancel pending automatic work. SDK acceptance and manual release have separate labels from confirmed completion. You can also open it via the **查看规则执行状态** Command Center action when an agent is active.
- **Slash commands**:
  - `/hook-input <task>`: submit a task with a verifiable user-input receipt for success follow-up model prompts (pure feedback rules on completed turns work without this command).
  - `/turn-limit-status`, `/turn-limit-retry`, `/turn-limit-cancel`: inspect, retry, or cancel recovery actions.

## Safety and storage

- Background agents are skipped. Only the first enabled matching rule runs per event, except timeout escalations (`slowTurn` / `slowRequest`), where each due rule can fire once per turn or request in priority order.
- Permission auto-responses apply only to `tool` requests and re-validate the live request snapshot, options, workspace, and rule immediately before submission. Invalid or oversized request fields block automatic responses.
- Webhook tests and deliveries block local and private IP literals and common internal hostnames by default. Only webhook targets support **Allow access to local and private network addresses** (`allowPrivateNetwork: true`). Validation checks the URL without resolving DNS, so other hostnames can still resolve to private addresses. A username or password in the URL always blocks delivery. See [how to fix existing targets](RULES.md#旧-webhook-目标升级).
- Journals, workflow locks, and execution history are stored under `$PASEO_HOME/plugin-data/paseo-turn-limit-recovery/` (mode `0700` directories, mode `0600` files); `PASEO_HOME` defaults to `~/.paseo` when unset. Matched rule snapshots and selected request facts (commands, paths, URLs, option labels) are persisted; full chat history, raw permission input objects, and resolved connection credentials are not written to disk. After 30 days, maintenance removes settled request snapshots and pending snapshots whose sessions are confirmed missing. It keeps pending facts for closed or archived sessions and when the daemon cannot confirm session state.
- Uncertain deliveries are never retried automatically. Configurable execution guards default to a 10-minute compact timeout, 10-minute resume observation window, 1-second settlement window, 2 concurrent compactions, 3 recoveries per session per hour, and 3 follow-up model prompts per rule and session per hour.
- Detailed terminal records in each agent's hook and recovery history are periodically limited to the newest 100 records within 30 days. Pending or uncertain executions and hook records referenced by active model work or live receipts are protected. Execution identities remain in a separate deduplication ledger after hook logs are pruned; pruning display history does not enable event replay.

## Documents

- [Hooks, actions, and configurable parameters (Chinese)](HOOKS-ACTIONS.zh-CN.md)
- [Rule configuration, examples, and compatibility (Chinese)](RULES.md)
- [Architecture and recovery design (Chinese)](DESIGN.md)
- [Standalone H5 settings preview](https://github.com/wvliteam/paseo-hook-actions/blob/main/preview/README.md)

## Validation

```sh
npm run typecheck
npm test
npm run build:preview
# Start npm run preview:h5 in a separate terminal before the browser suite.
npm run test:browser
npm run test:install
npm run test:smoke
```

`test:install` verifies that a clean release checkout without `node_modules` builds and runs on an isolated Paseo daemon. `test:smoke` starts an isolated daemon and fake Codex app-server without external provider network requests. Both require the `paseo` CLI.

## Quality checks and releases

The [GitHub Actions workflow](https://github.com/wvliteam/paseo-hook-actions/blob/main/.github/workflows/quality.yml) checks pull requests and pushes to main. It runs both TypeScript configurations, automated tests, the H5 build and browser suite, installation from the actual archive, and an isolated daemon with a fake provider. Pull requests and ordinary pushes to main also run 100 history maintenance cycles. Reports and verified packages are retained for 14 days.

- **Browser checks** — run `npm run test:browser:ci` after installing the browser as described in [the preview guide](https://github.com/wvliteam/paseo-hook-actions/blob/main/preview/README.md). This starts and stops its own preview. Set `PREVIEW_PORT` if 4173 is in use.
- **Extended checks** — manual runs, the weekly Sunday 02:23 Asia/Shanghai schedule, and tag pushes run 2,000 cycles and record the history benchmark. Run `SOAK_CYCLES=2000 npm run test:soak` and `npm run bench:history` locally. Cycles simulate maintenance and restarts. Heap samples are diagnostic only.
- **Package rehearsal** — from a clean Git checkout run `npm run pack:release` followed by `npm run test:package`. The second command requires Paseo. CI uses Node 24 and checks both `@getpaseo/cli@0.23.2` and the minimum daemon version declared in the plugin manifest. The files are written under `output/releases/v<version>/`. Before tagging, update `version` in `package.json` and both `version` and `packages[""].version` in `package-lock.json`. Passing a tag to `npm run pack:release` checks that it matches the package version.
- **Publish** — after merging the version bump and checking main, push a matching stable `vMAJOR.MINOR.PATCH` tag at the tip of main. Only tag pushes can publish. After extended checks, the release job downloads the tested artifact, validates the checksum, creates a GitHub draft with generated notes, downloads both attachments and compares them before publishing. Manual and scheduled runs cannot publish. An existing release is never overwritten by the create step. If a run fails after draft creation, inspect the draft and verify both attachments against the workflow artifact before completing it. No npm publication is performed.
