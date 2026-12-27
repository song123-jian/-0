import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fontStacks } from './electron/appearance-theme.mjs';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const rendererCjsModules = [
  'architecture-routing', 'chat-continuation', 'chat-task-intent', 'file-context',
  'conversation-goals', 'conversation-turns', 'delivery-policy', 'network-policy',
  'chat-attachment-errors', 'chat-attachment-intent', 'chat-attachment-order', 'chat-video-format',
  'model-capabilities', 'failover-policy', 'model-execution-policy', 'model-modes', 'model-directory', 'quick-collaboration', 'role-collaboration', 'steering-plan', 'task-file-summary', 'context-budget', 'verification-report',
];
const rendererCjsAliases = rendererCjsModules.flatMap(name => [
  {
    find: new RegExp(`^(?:\\.\\./){1,3}electron/${name}\\.cjs$`),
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
    name: 'scodex-default-typography',
    transformIndexHtml: () => [{
      tag: 'style',
      attrs: { id: 'scodex-default-typography' },
      children: `:root { --default-ui-font-family: ${fontStacks.ui}; --default-code-font-family: ${fontStacks.code}; }`,
      injectTo: 'head',
    }],
  }, {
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
    commonjsOptions: { include: [/node_modules/, new RegExp(`/electron/(?:${rendererCjsModules.join('|')})\\.cjs$`)] },
    sourcemap: false,
    target: 'chrome130',
  },
});
