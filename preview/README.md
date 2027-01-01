# H5 settings preview

Use Node.js 24, the version used by CI. Run `npm ci` from the repository root, then run `npm run preview:h5` and open http://127.0.0.1:4173.
Use `npm run build:preview` to build the standalone page into `preview/dist/`.

The preview imports the actual `RecoverySettingsScreen`, `RuleBuilder`, validation schemas, and expression formatter. Vite aliases React Native to React Native Web, the host settings hook to a browser-only store, and host UI controls to HTML equivalents. Native host menus and spacing can differ from these adapters.

The initial data includes three example rules. The preview uses separate localStorage keys for settings (`paseo-recovery-h5-preview-v1`), reusable actions (`paseo-action-templates-h5-preview-v1`) and named rule versions (`paseo-rule-versions-h5-preview-v1`). The setup check and observation RPCs are simulated. No daemon connections or recovery actions run. “重置演示” / “Reset demo” restores the example settings and clears preview versions. The toolbar switches between light and dark colors and between Simplified Chinese and English. Use `?lang=en` to open the English preview. Resizing the browser sets the plugin's compact layout.

The target editor's Webhook test is simulated in this preview. A successful preview result does not prove that the daemon can reach a real target. Browser regressions can inject a preview-only RPC handler to exercise pending requests and late responses; that handler is accessed only by the preview adapter.

Preview modules and DOM types are excluded from the plugin TypeScript configuration and from the plugin package's published files.

## Focused browser regressions

The browser runner uses the repository's pinned `@playwright/cli` version; no global CLI or personal skill path is required. After `npm ci`, install its browser if it is missing:

```sh
npx --no-install playwright-cli install-browser
```

For a single command that starts a private preview process and closes it on exit, use `npm run test:browser:ci`. You can pass suite names after `--` and override the port with `PREVIEW_PORT`.

Alternatively, start the preview in one terminal, then run the browser suite from the repository root in another:

```sh
npm run preview:h5
```

```sh
npm run test:browser
npm run test:browser -- --list
npm run test:browser -- history-paging i18n-transient
```

The default URL is `http://127.0.0.1:4173`. To use another port, start the preview with that port and give the runner its address:

```sh
npm run preview:h5 -- --port 4179
```

```sh
BROWSER_TEST_URL=http://127.0.0.1:4179 npm run test:browser
```

Run `npm run test:browser -- --list` for the current suite names and counts.

| Suite | Cases | Coverage |
| --- | ---: | --- |
| `review-findings-regression` | 7 | Filtered priority selection, reserved copied IDs, advanced settings merges and conflicts |
| `webhook-body-signature` | 6 | Omitted/null/invalid JSON bodies and late test responses |
| `settings-i18n` | 3 | English settings, one guard editor, chain drafts preserved across language changes |
| `settings-contract` | 3 | Target dependency checks and preservation of fields when switching a new rule's event |
| `recovery-status` | 10 | Ordering of status updates, live Hook activity, history refresh, agent switches, and inspect, cancel and release controls |
| `review-save-safety` | 5 | Export warning, save failures, retained drafts and target-save controls |
| `history-paging` | 7 | More than 200 records, language switching, server filters, reload, partial-page recovery, step timings, selectable record details, filtering by rule, cross-page statistics and diagnostic exports |
| `conditions-webhook` | 2 | New condition operators, seven HTTP methods and body formats |
| `action-lists` | 5 | Create, bind, revise, unbind and protect shared action chains |
| `draft-targets` | 5 | Stage webhook and MCP targets, register a missing target from a rule, check shared-chain dependencies, undo, discard and retry |
| `i18n-source` | 7 | User/provider text and built-in labels distinguished by source |
| `i18n-errors` | 9 | Remote errors, historical strings, local validation, setup loading and daemon health messages |
| `i18n-types` | 3 | Action badges, open type menus and descriptions during language changes |
| `i18n-transient` | 7 | Validation, Webhook diagnostics and recovery errors during language changes |
| `i18n-boundaries` | 5 | Revision conflicts, save errors, explicit labels and recovery action branches |
| `unified-rules-and-tabs` | 25 | Tabs and filters, creation and revision conflicts, concurrent target additions, draft changes, import validation, replacement and undo |
| `rule-management` | 12 | Full-capacity searches, filtered batch operations, narrow-screen rule IDs and touch targets, export and file import, renamed IDs, dependency mapping, searchable notes, English labels, revision conflicts, timing changes, concurrent edits and live action filters |
| `rule-versions` | 2 | Named snapshots, persistence across reloads, differences, restore to draft, connection isolation and confirmed deletion |
| `rule-explanations` | 5 | Draft warnings, priority conflicts, invalid references, condition failures, independent reminders and English preview labels |
| `lifecycle-rules` | 3 | Workspace-scoped session configuration, post-creation notes, and single message decisions with English and Chinese previews |
| `workspace-rules` | 4 | Workspace rules, field and template previews, scope changes, archive warnings, import validation and Webhook body help |
| `rule-observation` | 3 | Session-scoped observation, stop during a pending read, transient-read retry, event grouping, and single or batch comparison with automatic rules off |
| `settings-setup` | 3 | Effective settings and visible connection, synthetic example, first-rule highlight, and a saved rule that remains disabled |

The runner creates its own browser session, runs suites sequentially because they share a page, and closes only that session in `finally`. It checks CLI errors, result format, expected case counts and every case status; a failed assertion or incomplete result makes the command exit nonzero. Each run writes raw command logs, `results.json` and `junit.xml` to `test-results/browser/`, replacing the previous run's files for the selected suites. Archive that directory before rerunning if evidence must be retained. Avoid concurrent runs in the same checkout because they share the report directory.

The scripts are Playwright CLI `async page => { ... }` expressions. The language and history suites use the tracked `tests/browser/fixtures/status-host.jsx` and `i18n-errors-host.jsx` adapters to control RPC results; their module URL is derived from the running Vite preview, so no personal path or fixed port is needed. Settings suites seed browser storage and restore it in `finally`; the session belongs to the runner.

These checks are separate from `npm test`. They exercise H5 settings/status interactions and simulated RPCs. They do not establish real Webhook delivery, daemon behavior or native-host rendering.
