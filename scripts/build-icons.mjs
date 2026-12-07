import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
await build({
  absWorkingDir: root,
  entryPoints: ['icons/controls.mjs'],
  outfile: 'icons/lucide.js',
  bundle: true,
  format: 'iife',
  globalName: 'frameIcons',
  minify: true,
  banner: { js: '/*! Lucide Icons. See LUCIDE-LICENSE.txt. */' },
});
await copyFile(path.join(root, 'node_modules/lucide/LICENSE'), path.join(root, 'icons/LUCIDE-LICENSE.txt'));
