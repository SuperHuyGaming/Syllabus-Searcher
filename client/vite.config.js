import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In production CloudFront sends /api/* to Lambda, so the client always calls
// same-origin /api. Locally Vite forwards those calls to the API dev server.
export default defineConfig({
  plugins: [react()],
  server: {
    // API_PROXY points the dev server at another API, e.g. the live site for a look at real data.
    proxy: { '/api': { target: process.env.API_PROXY || 'http://localhost:3001', changeOrigin: true } },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/setupTests.js'],
    testTimeout: 15000,
    // e2e/ holds Playwright tests, which run in a real browser instead.
    include: ['src/**/*.test.{js,jsx}'],
  },
});
