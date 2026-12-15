// Build the game into dist/:
//   dist/pitch-pilot.html      one self-contained file (art inlined); open it or host it anywhere
//   dist/artifact/index.html   the same page with the sprite sheet as a separate file
//   dist/artifact/atlas.png
import { build } from 'esbuild';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => path.join(root, ...p);

const result = await build({
  entryPoints: [at('src/main.js')],
  bundle: true,
  format: 'iife',
  target: ['es2020', 'safari14'],
  minify: true,
  legalComments: 'none',
  write: false,
  loader: { '.json': 'json' },
  logLevel: 'warning',
});
const isomerLicense = (await readFile(at('node_modules/isomer/LICENSE'), 'utf8')).trim();
const banner = `/*
Pitch Pilot. Source: experiments/pitch-pilot in the repository this file came from.
Scenery sprites: "Space Kit" by Kenney (kenney.nl), Creative Commons Zero (CC0).
Includes Isomer 0.2.6 (https://github.com/jdan/isomer):

${isomerLicense}
*/`;
let js = banner + '\n' + result.outputFiles[0].text;
js = js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

const css = await readFile(at('src/styles.css'), 'utf8');
const template = await readFile(at('src/index.template.html'), 'utf8');
const atlas = await readFile(at('assets/atlas.png'));

// The hosted preview takes over the viewer's own row of buttons (they would sit on top of
// the game), so it carries the viewer's Share button in its own header instead.
const SHARE = '<claude-share style="margin-left:auto"></claude-share>';
const page = (atlasUrl, viewer = '') =>
  template
    .replace('<!--__VIEWER__-->', () => viewer)
    .replace('/*__CSS__*/', () => css)
    .replace('__ATLAS__', () => atlasUrl)
    .replace('/*__JS__*/', () => js);

await mkdir(at('dist/artifact'), { recursive: true });
const single = page('data:image/png;base64,' + atlas.toString('base64'));
await writeFile(at('dist/pitch-pilot.html'), single);
await writeFile(at('dist/artifact/index.html'), page('atlas.png', SHARE));
await copyFile(at('assets/atlas.png'), at('dist/artifact/atlas.png'));

const kb = (n) => (n / 1024).toFixed(0) + ' KB';
console.log(`script ${kb(js.length)}, standalone ${kb(single.length)}, sprite sheet ${kb(atlas.length)}`);
