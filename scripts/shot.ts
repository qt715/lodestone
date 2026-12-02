/**
 * Screenshot the app in headless Chromium for visual checks without a desktop browser.
 * usage: bun scripts/shot.ts <url> <out.png> [width] [height]
 * e.g.   bun scripts/shot.ts 'http://localhost:5601/?demo#/performance' /tmp/perf.png
 * Uses the demo keyboard (?demo); WebHID itself is not available headless.
 */
import { chromium } from 'playwright';

const [url, out, width = '1440', height = '1000'] = process.argv.slice(2);
if (!url || !out) throw new Error('usage: bun scripts/shot.ts <url> <out.png> [width] [height]');
const browser = await chromium.launch();
// COLOR_SCHEME=dark|light emulates the OS setting (the default theme follows it).
const colorScheme = process.env.COLOR_SCHEME === 'dark' ? 'dark' : process.env.COLOR_SCHEME === 'light' ? 'light' : undefined;
const page = await browser.newPage({ viewport: { width: Number(width), height: Number(height) }, colorScheme });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(url);
await page.waitForTimeout(1500);
await page.screenshot({ path: out, fullPage: true });
await browser.close();
if (errors.length) console.error('page errors:\n' + errors.join('\n'));
console.log(out);
