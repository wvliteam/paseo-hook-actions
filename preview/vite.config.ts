import { fileURLToPath } from "node:url";
import { createLogger, defineConfig } from "vite";

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const logger = createLogger();
const warn = logger.warn;
logger.warn = (message, options) => {
  // The H5 preview is a browser client, not an RSC build; these dependency
  // directives are expected and have no meaning in this bundle. Keep other
  // Rolldown warnings visible.
  if (message.includes("[MODULE_LEVEL_DIRECTIVE]") && message.includes("may not be preserved")) return;
  warn(message, options);
};

export default defineConfig({
  root: local("."),
  customLogger: logger,
  resolve: {
    alias: [
      { find: /^react-native$/, replacement: "react-native-web" },
      { find: /^@getpaseo\/plugin\/client\/ui$/, replacement: local("./host-ui.tsx") },
      { find: /^@getpaseo\/plugin\/client$/, replacement: local("./settings-store.tsx") },
    ],
  },
  server: { host: "127.0.0.1", port: 4173, strictPort: true },
  build: {
    outDir: local("./dist"),
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "ui-messages", test: /shared[\\/](i18n-catalog|setup-messages|preview-messages)\.ts$/ },
            { name: "react-vendor", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
            { name: "react-native-web", test: /node_modules[\\/]react-native-web[\\/]/, priority: 25 },
            { name: "tanstack-query", test: /node_modules[\\/]@tanstack[\\/]react-query[\\/]/, priority: 20 },
            { name: "vendor", test: /node_modules[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
});
