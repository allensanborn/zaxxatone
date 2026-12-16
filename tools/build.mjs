// Build the game into dist/:
//   dist/zaxxatone.html        the whole game in one file (art inside it): open it, or host it anywhere
//   dist/site/index.html       the same page with the sprite sheet beside it, for a web host
//   dist/site/atlas.png
//   dist/site/zaxxatone.html   a copy of the one-file game, for visitors who want to save it
//
// Each page carries a Content-Security-Policy that names its own script and style by their
// hashes and allows nothing else: no other script or style runs, and the page may not fetch,
// post a form or open a connection anywhere. The game is built to do none of that, and the
// policy has the browser hold it (and anything injected into it) to that. What a policy
// cannot do is stop a page from being sent to another address; see
// docs/privacy-and-security.md.
//
//   node tools/build.mjs --embed   also builds dist/embed/: the site page WITHOUT a policy of
//                                  its own, for a viewer that adds scripts of its own to the
//                                  page and applies its own policy (a Claude artifact, say).
//                                  The page's policy would refuse the viewer's scripts.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, copyFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => path.join(root, ...p);
const stop = (why) => {
  console.error(`build: ${why}`);
  process.exit(1);
};

const pkg = JSON.parse(await readFile(at('package.json'), 'utf8'));

// Which commit this is built from, for the page to say in its diagnostics and flight report
// (so that a report says which game it came from). Empty where there is no way to tell.
function builtFrom() {
  let id = process.env.GITHUB_SHA || '';
  if (!id) {
    try {
      id = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      id = '';
    }
  }
  return /^[0-9a-f]{40}$/.test(id) ? id.slice(0, 7) : '';
}
const commit = builtFrom();

const result = await build({
  entryPoints: [at('src/main.js')],
  bundle: true,
  define: { ZX_VERSION: JSON.stringify(commit ? `${pkg.version} (${commit})` : pkg.version) },
  format: 'iife',
  // Safari 15 and later (September 2021). esbuild 0.28 refuses to build this code for Safari 14
  // ("transforming destructuring ... is not supported yet"); with esbuild 0.25 the two targets
  // give the same file, byte for byte.
  target: ['es2020', 'safari15'],
  minify: true,
  legalComments: 'none',
  write: false,
  loader: { '.json': 'json' },
  logLevel: 'warning',
});

const isomerVersion = JSON.parse(await readFile(at('node_modules/isomer/package.json'), 'utf8')).version;
const ownLicense = (await readFile(at('LICENSE'), 'utf8')).trim();
const isomerLicense = (await readFile(at('node_modules/isomer/LICENSE'), 'utf8')).trim();
// Both texts go inside one script comment: neither may end it.
for (const [name, text] of [
  ['LICENSE', ownLicense],
  ['node_modules/isomer/LICENSE', isomerLicense],
]) {
  if (text.includes('*/')) stop(`${name} contains "*/", which would end the comment it is placed in`);
}
const banner = `/*
Zaxxatone ${pkg.version}. Built from source by tools/build.mjs.

${ownLicense}

Scenery sprites: "Space Kit" by Kenney (kenney.nl), Creative Commons Zero (CC0).
Includes Isomer ${isomerVersion} (https://github.com/jdan/isomer):

${isomerLicense}
*/`;
// The same goes for everything else in it (the two version numbers): the comment ends where it should.
if (banner.indexOf('*/') !== banner.length - 2) stop('something in the banner comment contains "*/", which would end it early');
// Inside a script element only "</script" and "<!--" mean anything to the HTML parser.
const inScript = (text) => text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const js = inScript(banner + '\n' + result.outputFiles[0].text);

const css = await readFile(at('src/styles.css'), 'utf8');
const template = await readFile(at('src/index.template.html'), 'utf8');
const atlas = await readFile(at('assets/atlas.png'));

// The places in the template that the build fills in. Each must be there exactly once, and
// nothing that is put into the page may itself contain one.
const SLOT = { csp: '<!--__CSP__-->', css: '/*__CSS__*/', atlas: '__ATLAS__', js: '/*__JS__*/' };
const count = (text, part) => text.split(part).length - 1;
for (const slot of Object.values(SLOT)) {
  if (count(template, slot) !== 1) stop(`src/index.template.html must contain ${slot} exactly once`);
  if (css.includes(slot)) stop(`src/styles.css contains ${slot}`);
  if (js.includes(slot)) stop(`the bundled script contains ${slot}`);
}
if (/<\/style/i.test(css)) stop('src/styles.css contains "</style", which would end the style element it is placed in');

const sha256 = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
const inside = (html, tag) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);

// atlasUrl: where the page finds its sprite sheet. imgSrc: what the policy lets images come
// from, or null for a page with no policy of its own (--embed).
function page(atlasUrl, imgSrc) {
  const fill = {
    [SLOT.csp]: SLOT.csp, // filled last, once the script and style are in place to be hashed
    [SLOT.css]: css,
    [SLOT.atlas]: inScript(JSON.stringify(atlasUrl)),
    [SLOT.js]: js,
  };
  // One pass over the template, so nothing put in is ever searched for a slot.
  const body = template.replace(/<!--__CSP__-->|\/\*__CSS__\*\/|__ATLAS__|\/\*__JS__\*\//g, (slot) => fill[slot]);
  const scripts = inside(body, 'script');
  const styles = inside(body, 'style');
  if (scripts.length !== 2 || styles.length !== 1) stop(`expected 2 script elements and 1 style element in the page, found ${scripts.length} and ${styles.length}`);
  // A browser reads a carriage return in a page as a line feed, so it would hash a script or
  // style with one in it differently from the way it is hashed here, and refuse to run it.
  if (body.includes('\r')) stop('the page contains a carriage return (a file with Windows line endings?): the hashes in its policy would not match what a browser computes');
  if (count(body, SLOT.csp) !== 1) stop('the policy slot was not left exactly once');
  if (imgSrc === null) return body.replace(SLOT.csp, () => '');
  const policy = [
    "default-src 'none'",
    `script-src ${scripts.map(sha256).join(' ')}`,
    `style-src ${styles.map(sha256).join(' ')}`,
    `img-src ${imgSrc}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  return body.replace(SLOT.csp, () => `<meta http-equiv="Content-Security-Policy" content="${policy}">`);
}

await rm(at('dist'), { recursive: true, force: true });
await mkdir(at('dist/site'), { recursive: true });
const single = page('data:image/png;base64,' + atlas.toString('base64'), 'data:');
await writeFile(at('dist/zaxxatone.html'), single);
await writeFile(at('dist/site/zaxxatone.html'), single);
await writeFile(at('dist/site/index.html'), page('atlas.png', "'self' data:"));
await copyFile(at('assets/atlas.png'), at('dist/site/atlas.png'));
if (process.argv.includes('--embed')) {
  await mkdir(at('dist/embed'), { recursive: true });
  await writeFile(at('dist/embed/index.html'), page('atlas.png', null));
  await copyFile(at('assets/atlas.png'), at('dist/embed/atlas.png'));
}

const kb = (n) => (n / 1024).toFixed(0) + ' KB';
console.log(`script ${kb(js.length)}, one-file game ${kb(single.length)}, sprite sheet ${kb(atlas.length)}`);
