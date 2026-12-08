import { spawnSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';

const args = process.argv.slice(2);
const launcher = args.includes('--launch');
if (process.platform !== 'win32') throw new Error('The portable build script targets Windows.');
const root = path.resolve(import.meta.dirname, '..');
const framePackage = JSON.parse(await readFile(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const env = { ...process.env };
const localToolchain = path.join(env.LOCALAPPDATA || '', 'FrameBuild');
const localCargo = path.join(localToolchain, 'cargo', 'bin', 'cargo.exe');
const cargo = existsSync(localCargo) ? localCargo : 'cargo';
if (cargo === localCargo) {
  env.CARGO_HOME ||= path.join(localToolchain, 'cargo');
  env.RUSTUP_HOME ||= path.join(localToolchain, 'rustup');
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'Path';
  env[pathKey] = [path.dirname(localCargo), env[pathKey]].filter(Boolean).join(path.delimiter);
}
const run = (command, commandArgs) => {
  const result = spawnSync(command, commandArgs, { cwd: root, env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status) process.exit(result.status);
};
run(process.execPath, ['scripts/build-ui.mjs']);
run(cargo, ['build', '--release', '--manifest-path', 'src-tauri/Cargo.toml']);
const target = path.join(root, 'out', 'frame-' + framePackage.version);
await mkdir(target, { recursive: true });
const exe = path.join(target, 'Frame.exe');
await copyFile(path.join(root, 'src-tauri', 'target', 'release', 'frame.exe'), exe);
if (launcher) {
  const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
} else {
  const zip = path.join(target, 'Frame-win32-x64-' + framePackage.version + '.zip');
  const license = await readFile(path.join(root, 'node_modules', 'mediabunny', 'LICENSE'));
  const { version } = JSON.parse(await readFile(path.join(root, 'node_modules', 'mediabunny', 'package.json'), 'utf8'));
  const notice = new TextEncoder().encode(`Frame includes Mediabunny ${version} under the Mozilla Public License 2.0.\r\nSource: https://www.npmjs.com/package/mediabunny/v/${version}\r\n`);
  const archive = zipSync({
    'Frame.exe': await readFile(exe),
    'licenses/MEDIABUNNY-LICENSE.txt': license,
    'licenses/THIRD-PARTY.txt': notice,
  }, { level: 6 });
  const manifest = {
    version: framePackage.version,
    bytes: archive.length,
    sha256: createHash('sha256').update(archive).digest('hex'),
  };
  await Promise.all([
    writeFile(zip, archive),
    writeFile(path.join(target, 'Frame-update.json'), JSON.stringify(manifest) + '\n'),
  ]);
  console.log(zip);

  if (args.includes('--setup')) {
    const licenses = path.join(root, 'out', 'setup-licenses');
    await mkdir(licenses, { recursive: true });
    await Promise.all([
      writeFile(path.join(licenses, 'MEDIABUNNY-LICENSE.txt'), license),
      writeFile(path.join(licenses, 'THIRD-PARTY.txt'), notice),
    ]);
    const cli = path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
    run(process.execPath, [cli, 'bundle', '--bundles', 'nsis', '--ci', '--no-binary-patching',
      '--config', 'src-tauri/tauri.setup.conf.json']);
    const setup = path.join(target, 'FrameSetup.exe');
    await copyFile(path.join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis',
      `Frame_${framePackage.version}_x64-setup.exe`), setup);
    console.log(setup);
  }
}
