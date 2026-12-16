import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const rendererCjsModules = [
  'architecture-routing', 'chat-continuation', 'conversation-goals', 'conversation-turns',
  'model-capabilities', 'model-execution-policy', 'model-modes', 'model-directory',
];
const rendererCjsAliases = rendererCjsModules.flatMap(name => [
  {
    find: new RegExp(`^(?:\\.\\./){1,2}electron/${name}\\.cjs$`),
    replacement: `@scodex/${name}`,
  },
  {
    find: `@scodex/${name}`,
    replacement: path.resolve(projectRoot, 'electron', `${name}.cjs`),
  },
]);

export default defineConfig({
  base: './',
  plugins: [react(), {
    name: 'scodex-renderer-cjs-dev-aliases',
    apply: 'serve',
    config() {
      return {
        resolve: { alias: rendererCjsAliases },
        optimizeDeps: { include: rendererCjsModules.map(name => `@scodex/${name}`) },
      };
    },
  }],
  server: {
    strictPort: true,
    hmr: { overlay: true },
  },
  build: {
    commonjsOptions: { include: [/node_modules/, /electron\/(?:model-(?:capabilities|modes)|chat-continuation|conversation-goals)\.cjs$/] },
    sourcemap: false,
    target: 'chrome130',
  },
});
