# Paseo Hook Actions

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

- **Settings → Plugins → Codex 轮次上限自动恢复 → 自动恢复**: enable or disable recovery and adjust timeouts and the recovery rate limit.
- Agent panel **轮次上限恢复**: inspect the current incident, manually retry a confirmed limit error, or cancel pending automatic work.
- Agent slash commands: /turn-limit-status, /turn-limit-retry, /turn-limit-cancel.

The default rule handles provider ID codex; custom rules support other provider IDs and error conditions. The plugin excludes background agents, and never auto-approves permissions. It stores a minimal journal with mode-0600 files in the daemon's plugin-data/paseo-turn-limit-recovery/ directory; it stores the matched rule snapshot, including its configured prompt, but no chat contents or credentials. If delivery is uncertain, it stops and asks you to inspect the original session rather than risk duplicate work.

Rules are edited as JSON under the plugin settings screen. Match by provider, error code and/or message fragment; choose compact followed by continuation, or continuation alone. Existing v1 settings migrate automatically. See [rule configuration and examples](RULES.md).

## Documents

- [Detailed design (Chinese)](DESIGN.md)
- [Implementation notes (Chinese)](IMPLEMENTATION.md)

## Validation

Run `npm run typecheck`, `npm test`, `npm run build:preview`, and `npm run test:smoke`. The smoke test requires the `paseo` CLI, starts an isolated daemon and fake Codex app-server, and makes no provider network requests.
