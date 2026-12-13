import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    isolate: false,
    projects: ['packages/*', 'apps/mobile', 'tools/replay', 'relay'],
  },
});
