# Paseo Hook Actions

<img src="assets/icon.png" alt="Paseo Hook Actions" width="96" height="96" />

A Paseo plugin for hook-triggered actions. Currently, it implements configurable error hooks and recovery actions; additional hook types are planned.

Paseo plugin with configurable error recovery rules. The default rule reacts to Codex's session_turn_limit_exceeded error. It sends /compact in the original agent session, observes the resulting timeline, then submits one continuation prompt. It stops instead of looping if the same limit recurs.

The plugin does not fork or create a new session. A completed compaction event does not prove that a third-party provider has reset its turn counter. The real provider's 100-turn reset behavior has not been verified; if the continuation still reaches the limit, the plugin stops and reports the incident.

## Install

Requires Paseo daemon 0.17.4+, with plugins enabled. After installing dependencies, run `paseo plugin install /absolute/path/to/paseo-hook-actions`.

The package and repository are named `paseo-hook-actions`. The runtime plugin ID remains `paseo-turn-limit-recovery` to preserve existing settings and recovery journals.

## Development

```sh
git clone https://github.com/wvliteam/paseo-hook-actions.git
cd paseo-hook-actions
npm ci
```

See [the browser preview guide](preview/README.md) for the standalone settings preview.

## Controls

- **Settings → Plugins → Paseo Hook Actions → 规则配置**: enable or disable automatic rules under **插件设置**, then configure matching conditions, action chains, and rule priority.
- Agent panel **规则执行状态**: inspect the current incident, manually retry a confirmed limit error, or cancel pending automatic work.
- Agent slash commands: /turn-limit-status, /turn-limit-retry, /turn-limit-cancel.

The default rule handles provider ID codex; custom rules support other provider IDs and error conditions. The plugin excludes background agents, and never auto-approves permissions. It stores a minimal journal with mode-0600 files in the daemon's plugin-data/paseo-turn-limit-recovery/ directory; it stores the matched rule snapshot, including its configured prompt, but no chat contents or credentials. If delivery is uncertain, it stops and asks you to inspect the original session rather than risk duplicate work.

Search and filter rules in the settings screen. Select **新增规则** (Add rule) to create a rule, or **编辑** (Edit) to modify, enable, disable, delete, or reorder existing rules. Changes take effect when you select **保存规则** (Save rules). **取消** (Cancel) on the list discards the draft.

In edit mode, drag the grip at the end of a row to change its priority. On phones, hold the grip briefly before dragging. The highlighted drop position shows where the rule will move. Tap or keyboard-activate the grip to choose a position in the complete list, including rules hidden by filters. Only the first enabled matching rule runs.

Execution timeouts and frequency limits are internal safeguards and have no controls on the settings screen. Their defaults remain a two-minute compact wait, a ten-minute prompt/continuation observation window, and three recovery attempts per session per hour. Previously saved values remain effective and are preserved when saving rules or toggling automatic rules.

Conditions match provider, error code, or error text using equality, inequality, case-insensitive contains, wildcard, or JavaScript regex. Conditions within a group use AND; groups use OR. Each rule can contain up to eight ordered actions: `command` currently supports only `/compact`, while `prompt` and `continue` send configurable plain text and wait for the corresponding turn to finish. `continue` starts with a suggested continuation prompt. Each compact step acquires its own concurrency slot and releases it after compaction and the settling window; later prompts do not hold that slot. Existing v1 settings and legacy rule formats remain supported. See [rule configuration and examples](RULES.md).

## Documents

- [Detailed design (Chinese)](DESIGN.md)
- [Implementation notes (Chinese)](IMPLEMENTATION.md)

## Validation

Run `npm run typecheck`, `npm test`, `npm run build:preview`, and `npm run test:smoke`. The smoke test requires the `paseo` CLI, starts an isolated daemon and fake Codex app-server, and makes no provider network requests.
