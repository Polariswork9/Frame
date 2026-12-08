import { cp, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import './build-icons.mjs';

const root = await realpath(path.resolve(import.meta.dirname, '..'));
const buildRoot = path.join(root, 'out');
await mkdir(buildRoot, { recursive: true });
if (await realpath(buildRoot) !== buildRoot) throw new Error('The generated output folder must be inside Frame.');
const destination = path.join(buildRoot, 'ui');
const previous = await lstat(destination).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
if (previous) {
  if (!previous.isDirectory() || previous.isSymbolicLink() || await realpath(destination) !== destination) {
    throw new Error('The generated UI folder is not an ordinary directory inside Frame.');
  }
  await rm(destination, { recursive: true });
}
await mkdir(destination, { recursive: true });
for (const file of ['index.css', 'theme.css', 'supply-ui.css', 'renderer.js', 'color-picker.js', 'shortcuts.js', 'selection-export.js', 'board-search.js', 'search-media.js', 'reference-tools.js', 'board-organization.js', 'motion-review.js', 'board-health.js', 'website-card.js', 'rust-bridge.js', 'images/frame.png', 'images/motion-reference.webp', 'icons/lucide.js', 'icons/LUCIDE-LICENSE.txt']) {
  const target = path.join(destination, file);
  await mkdir(path.dirname(target), { recursive: true });
  await cp(file, target);
}
for (const dependency of ['nouislider/dist/nouislider.js', 'nouislider/dist/nouislider.css', '@fontsource-variable/dm-sans','@fontsource/courier-prime']) {
  const target = path.join(destination, 'node_modules', dependency);
  await mkdir(path.dirname(target), { recursive: true });
  await cp(path.join('node_modules', dependency), target, { recursive: true });
}
await build({ entryPoints: ['multimedia.js'], bundle: true, format: 'esm', minify: true, outfile: path.join(destination, 'multimedia.js') });
await build({ entryPoints: ['video-compression.js'], bundle: true, format: 'esm', minify: true, outfile: path.join(destination, 'video-compression.js') });
await build({ entryPoints: ['motion-frames.js'], bundle: true, format: 'esm', minify: true, outfile: path.join(destination, 'motion-frames.js') });
await cp('node_modules/mediabunny/LICENSE', path.join(destination, 'MEDIABUNNY-LICENSE.txt'));
const html = await readFile('index.html', 'utf8');
await writeFile(path.join(destination, 'index.html'), html
  .replace(/img-src /, 'img-src asset: http://asset.localhost https://asset.localhost ')
  .replace(/media-src /, 'media-src asset: http://asset.localhost https://asset.localhost ')
  .replace(/frame-src /, 'connect-src \'self\' asset: ipc: http://ipc.localhost https://ipc.localhost http://asset.localhost https://asset.localhost https: http:; frame-src ')
  .replace('  <script src="renderer.js" defer></script>', '  <script src="rust-bridge.js" defer></script>\n  <script src="renderer.js" defer></script>')
  .replace('id="title-drag"', 'id="title-drag" data-tauri-drag-region'));
