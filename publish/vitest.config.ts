import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        globals: true,
        environment: 'node',
        include: ['test/**/*.test.ts'],
        // Tests that run dist/convert.js must test this source: build it before any test starts
        globalSetup: ['./test/buildBeforeTests.ts'],
    },
});
