import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  use: { baseURL: 'http://127.0.0.1:4387/mywords/' },
  projects: [
    { name: 'chromium', use: { ...devices['Pixel 5'] } },
    { name: 'webkit', use: { ...devices['iPhone 13'] } },
  ],
  webServer: {
    command: 'node serve.mjs',
    url: 'http://127.0.0.1:4387/mywords/',
  },
});
