import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      name: 'externalize-node-sqlite',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'node:sqlite' || id === 'sqlite') {
          return { id: 'node:sqlite', external: true };
        }
        return null;
      },
    },
  ],
  ssr: {
    external: ['node:sqlite', 'sqlite'],
  },
  test: {
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    server: {
      deps: {
        external: ['node:sqlite', 'sqlite'],
      },
    },
  },
});
