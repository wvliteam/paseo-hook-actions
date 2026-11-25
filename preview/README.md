# H5 settings preview

Run `npm run preview:h5` from the repository root and open http://127.0.0.1:4173.
Use `npm run build:preview` to build the standalone page into `preview/dist/`.

The preview imports the actual `RecoverySettingsScreen`, `RuleBuilder`, validation schemas, and expression formatter. Vite aliases React Native to React Native Web, the host settings hook to a browser-only store, and host UI controls to HTML equivalents. Native host menus and spacing can differ from these adapters.

The initial data includes three example rules. Saves affect only the `paseo-recovery-h5-preview-v1` localStorage key. No daemon connections or recovery actions run. “重置演示” restores the example data. The toolbar switches between light and dark colors; resizing the browser sets the plugin's compact layout.

Preview modules and DOM types are excluded from the plugin TypeScript configuration and from the plugin package's published files.
