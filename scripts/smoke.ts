/**
 * Browser smoke test of the built web app (`bun run build` first): opens every page of both demo
 * keyboards in headless Chromium and fails on page errors, console errors or a page that doesn't render.
 * usage: bun scripts/smoke.ts
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const port = 4790 + Math.floor(Math.random() * 100);
const server = spawn('bunx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: ['ignore', 'pipe', 'inherit'] });
const ready = Promise.withResolvers<void>();
server.stdout.on('data', (chunk: Buffer) => chunk.toString().includes(`${port}`) && ready.resolve());
server.on('exit', (code) => ready.reject(new Error(`vite preview exited with ${code}`)));
await ready.promise;

const cases: [demo: string, pages: string[]][] = [
  ['demo', ['performance', 'advanced', 'live', 'calibration', 'keymap', 'macros', 'lighting', 'settings', 'appearance']],
  ['demo=via', ['keymap', 'macros', 'lighting', 'settings']],
  ['demo=nj98', ['performance', 'advanced', 'live', 'calibration', 'keymap', 'macros', 'lighting', 'display', 'settings']],
];

const browser = await chromium.launch();
const failures: string[] = [];
try {
  const connect = await browser.newPage();
  await connect.goto(`http://localhost:${port}/`);
  if (!(await connect.getByRole('button', { name: 'Try the demo keyboard' }).isVisible()))
    failures.push('connect screen: demo button missing');
  await connect.close();

  for (const [demo, pages] of cases) {
    for (const page of pages) {
      const tab = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      const errors: string[] = [];
      tab.on('pageerror', (e) => errors.push(e.message));
      tab.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await tab.goto(`http://localhost:${port}/?${demo}#/${page}`);
      const heading = tab.locator('main .panel > header h1');
      await heading.waitFor({ timeout: 5000 }).catch(() => errors.push('no page heading rendered'));
      // Give pollers and lazy reads a moment to surface async errors.
      await tab.waitForTimeout(800);
      const label = `${demo} #/${page}`;
      if (errors.length) failures.push(`${label}: ${errors.join('; ')}`);
      else console.log(`ok   ${label}: ${await heading.textContent()}`);
      await tab.close();
    }
  }
} finally {
  await browser.close();
  server.kill();
}
if (failures.length) {
  console.error(`FAIL\n${failures.join('\n')}`);
  process.exit(1);
}
