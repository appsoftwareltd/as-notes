import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        globals: true,
        environment: 'node',
        include: ['src/test/**/*.test.ts'],
        // A property test runs thousands of cases and the safe's tests derive real keys: up to
        // two seconds each on a developer's machine, and several times that on a shared CI
        // runner. Vitest's five seconds read that as a hang. A test that does hang still fails.
        testTimeout: 30_000,
    },
});
