import { defineConfig } from 'vitest/config';

// Lean のモデルとの突き合わせ（npm run verify:lean）。普段の npm test には含めない
export default defineConfig({
  test: {
    include: ['verify/lean/**/*.test.ts'],
    environment: 'node',
  },
});
