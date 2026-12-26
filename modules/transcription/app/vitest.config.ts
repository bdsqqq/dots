import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'desktop/core/**/*.test.ts'],
    // The core tests start real servers and ffmpeg; they share ports, process groups and timing.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
