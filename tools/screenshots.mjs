#!/usr/bin/env node
// Takes the screenshots that the README shows, from the built game (dist/zaxxatone.html) in
// headless Chromium, and writes them to docs/img:
//
//   npm run build && npm run screenshots
//
// Run it again when the look of the game changes. The flights are steered through the handle
// the page sets up for a browser under automation (window.__zx, see docs/development.md), and
// they run in real time, so allow a minute or two. The "player" is a little out of tune on
// purpose: the trail, the engines and the results sheet then have something to show.
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Playwright is not installed, so the screenshots cannot be taken.');
  process.exit(2);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const built = path.join(root, 'dist/zaxxatone.html');
const out = path.join(root, 'docs/img');
if (!fs.existsSync(built)) {
  console.error('dist/zaxxatone.html is missing: run `npm run build` first.');
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });

const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 720 };
// How far from each note the player is, in cents, note after note. Mostly inside the
// standard tolerance (45 cents), now and then at its edge or past it.
const CENTS = [-8, 10, -14, 6, 30, -6, 0, -58, 12, -10, 4, 18, -34, 8, -4, 52, -12, 6];

const problems = [];

async function open(browser, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: viewport.width < 600 });
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`page: ${e.message}`));
  await page.goto(pathToFileURL(built).href);
  await page.waitForFunction(() => window.__zx && window.__zx.songs.length > 0);
  return page;
}

// JPEG at twice the screen's resolution: sharp on a dense display at about a seventh of the
// weight of the same picture as a PNG, which matters for files that are kept in git.
async function shot(page, name) {
  const file = path.join(out, `${name}.jpg`);
  await page.screenshot({ path: file, type: 'jpeg', quality: 85 });
  console.log(`${path.relative(root, file)}  ${Math.round(fs.statSync(file).size / 1024)} KB`);
}

async function start(page, mode, song) {
  await page.click(`#modes button[data-mode="${mode}"]`);
  await page.click(`button.song[data-id="${song}"]`);
  await page.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 30000 });
}

// A player for Touch mode: follows the note that is due, some cents out, and reaches each
// new note by a short slide, as a finger on a ribbon does.
function play(page) {
  return page.evaluate((cents) => {
    const game = window.__zx.game;
    let at = null;
    let last = performance.now();
    const step = () => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (game.song && (game.state === 'countin' || game.state === 'playing')) {
        const i = Math.max(0, game.targetIdx || 0);
        const want = game.song.notes[i].midi + cents[i % cents.length] / 100;
        at = at === null ? want : at + (want - at) * (1 - Math.exp(-dt / 0.04));
        game.setTouch(true, at);
      }
      requestAnimationFrame(step);
    };
    step();
  }, CENTS);
}

// Waits until the flight has reached note `index` and the ship has settled on it.
async function reach(page, index) {
  await page.waitForFunction((i) => window.__zx.game.targetIdx >= i, index, { timeout: 120000 });
  await page.waitForTimeout(450);
}

// ZAXXATONE_CHROMIUM names a browser to use instead of the one Playwright installs for itself.
const browser = await chromium.launch({ executablePath: process.env.ZAXXATONE_CHROMIUM || undefined, args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  // 1. the song list, as the game opens on a phone
  const phone = await open(browser, PHONE);
  await shot(phone, 'songs');

  // 2. a flight on the phone in Touch mode, and 3. its results sheet
  await phone.click('#modes button[data-mode="touch"]');
  await play(phone);
  await phone.click('button.song[data-id="joy-to-the-world"]');
  await phone.waitForFunction(() => window.__zx.game.state === 'playing', null, { timeout: 30000 });
  await reach(phone, 10);
  await shot(phone, 'flight-phone');
  await phone.waitForFunction(() => window.__zx.game.state === 'done', null, { timeout: 180000 });
  await phone.waitForSelector('#results:not([hidden])', { timeout: 10000 });
  await phone.waitForTimeout(600);
  await shot(phone, 'results');
  await phone.context().close();

  // 4. a flight on a laptop: Demo mode, where the ship flies the tune itself
  const laptop = await open(browser, LAPTOP);
  await start(laptop, 'listen', 'angels-we-have-heard');
  await reach(laptop, 22);
  await shot(laptop, 'flight-laptop');
  await laptop.context().close();
} finally {
  await browser.close();
}

if (problems.length) {
  console.error(`The page reported problems while the screenshots were taken:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
