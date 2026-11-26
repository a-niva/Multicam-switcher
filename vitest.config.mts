import { defineConfig } from 'vitest/config'

// Tests live next to the code they cover (src/**/*.test.ts) or under test/.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node'
  }
})
