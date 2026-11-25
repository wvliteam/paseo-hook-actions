import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: local("."),
  resolve: {
    alias: [
      { find: /^react-native$/, replacement: "react-native-web" },
      { find: /^@getpaseo\/plugin\/client\/ui$/, replacement: local("./host-ui.tsx") },
      { find: /^@getpaseo\/plugin\/client$/, replacement: local("./settings-store.tsx") },
    ],
  },
  server: { host: "127.0.0.1", port: 4173, strictPort: true },
  build: { outDir: local("./dist"), emptyOutDir: true },
});
