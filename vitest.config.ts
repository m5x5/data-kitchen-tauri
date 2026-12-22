import { defineConfig } from 'vitest/config'
// 30 s: the Turtle round-trip tests need 5 to 10 s when the Mac is busy.
export default defineConfig({ test: { include: ['tests/**/*.test.{ts,tsx}'], environment: 'node', testTimeout: 30_000 } })
