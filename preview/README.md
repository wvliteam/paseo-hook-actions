# H5 settings preview

Run `npm run preview:h5` from the repository root and open http://127.0.0.1:4173.
Use `npm run build:preview` to build the standalone page into `preview/dist/`.

The preview imports the actual `RecoverySettingsScreen`, `RuleBuilder`, validation schemas, and expression formatter. Vite aliases React Native to React Native Web, the host settings hook to a browser-only store, and host UI controls to HTML equivalents. Native host menus and spacing can differ from these adapters.

The initial data includes three example rules. Rule and settings saves use the `paseo-recovery-h5-preview-v1` localStorage key; reusable actions use `paseo-action-templates-h5-preview-v1`. No daemon connections or recovery actions run. “重置演示” restores the example settings. The toolbar switches between light and dark colors; resizing the browser sets the plugin's compact layout.

The target editor's Webhook test is simulated in this preview. A successful preview result does not prove that the daemon can reach a real target. Browser regressions can inject a preview-only RPC handler to exercise pending requests and late responses; that handler is accessed only by the preview adapter.

Preview modules and DOM types are excluded from the plugin TypeScript configuration and from the plugin package's published files.

## Focused browser regressions

With the preview running and Playwright CLI available, open an isolated browser session and run the repository scripts from the root:

```sh
playwright-cli -s=hook-actions-regression open http://127.0.0.1:4173
playwright-cli -s=hook-actions-regression run-code --filename=tests/browser/review-findings-regression.js
playwright-cli -s=hook-actions-regression run-code --filename=tests/browser/webhook-body-signature.js
playwright-cli -s=hook-actions-regression close
```

`review-findings-regression.js` has seven cases covering full-list priority selection under filters, copied IDs reserved by higher-version entries, and advanced settings merges and conflicts. It waits for reconciled input values or the disabled save button before asserting, with a 5-second timeout, and restores both original storage keys in `finally`, including when an assertion or wait fails.

`webhook-body-signature.js` has six cases covering omitted versus JSON-null bodies, invalid JSON drafts and late test responses through the actual target editor. The scripts are separate from `npm test`; they validate the H5 settings flow, not real daemon delivery or native-host rendering.
