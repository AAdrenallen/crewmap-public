// PC preview of the avatar/ride kits exactly as the app draws them: bundles apps/mobile/src/avatar3d (kit, looks,
// finishes, baker) with small expo stubs, runs it in headless Chrome and writes contact sheets.
//   node tools/blender/webpreview/preview.mjs <spec.json> <outDir> [--density 3] [--root <tree>] [--models <dir>]
// `--root` is a tree holding apps/mobile/src/avatar3d + apps/mobile/assets/models (e.g. `git archive` of an older
// commit, for before/after sheets); `--models` swaps only the GLBs + manifest. Spec format: page.ts `Spec`.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = resolve(here, '../../..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? def : args.splice(i, 2)[1];
};
const density = opt('density', '3');
const root = resolve(opt('root', repo));
const kit = join(root, 'apps/mobile/assets/models/kit');
const models = resolve(opt('models', existsSync(kit) ? kit : join(root, 'apps/mobile/assets/models')));
const [specFile, outDir] = args;
if (!specFile || !outDir) throw new Error('usage: preview.mjs <spec.json> <outDir> [--density n] [--root dir] [--models dir]');
mkdirSync(outDir, { recursive: true });

const stub = (f) => join(here, 'stubs', f);
const bundle = await build({
  entryPoints: [join(here, 'page.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'chrome120',
  define: { __DEV__: 'false' },
  nodePaths: [join(repo, 'node_modules'), join(repo, 'apps/mobile/node_modules')],
  alias: { 'react-native': stub('rn.ts'), 'expo-gl': stub('gl.ts'), 'expo-file-system': stub('fs.ts'), 'expo-asset': stub('asset.ts') },
  plugins: [
    {
      name: 'kit',
      setup(b) {
        const file = (n) => join(root, 'apps/mobile/src/avatar3d', `${n}.ts`);
        b.onResolve({ filter: /^@avatar3d\// }, (a) => ({ path: file(a.path.slice(10)) }));
        // the part index of the previewed folder, not the app's
        b.onResolve({ filter: /parts\.gen$/ }, () => ({ path: 'parts', namespace: 'parts' }));
        b.onLoad({ filter: /.*/, namespace: 'parts' }, () => ({
          contents: `export const PARTS = {${readdirSync(models).filter((f) => f.endsWith('.glb')).map((f) => `${JSON.stringify(f.slice(0, -4))}: () => ${JSON.stringify(`/models/${f}`)}`).join(',')}}`,
          loader: 'js',
        }));
        b.onResolve({ filter: /assets\/models\/.*\.glb$/ }, (a) => ({ path: a.path.split('/').pop(), namespace: 'glb' }));
        b.onLoad({ filter: /.*/, namespace: 'glb' }, (a) => ({ contents: `module.exports = "/models/${a.path}"`, loader: 'js' }));
        b.onResolve({ filter: /assets\/models\/(kit\/)?manifest\.json$/ }, () => ({ path: join(models, 'manifest.json') }));
        b.onResolve({ filter: /^@crewmap\/shared\/avatar$/ }, () => ({ path: join(repo, 'packages/shared/src/avatar.ts') }));
      },
    },
  ],
});
const js = bundle.outputFiles[0].text;

let chrome;
let failed = false;
const profile = mkdtempSync(join(tmpdir(), 'crewmap-preview-'));
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (url.pathname === '/') return res.setHeader('content-type', 'text/html'), res.end('<!doctype html><script src="/page.js"></script>');
    if (url.pathname === '/page.js') return res.setHeader('content-type', 'text/javascript; charset=utf-8'), res.end(js);
    if (url.pathname === '/spec.json') return res.end(readFileSync(specFile));
    if (url.pathname.startsWith('/models/')) return res.end(readFileSync(join(models, url.pathname.slice(8))));
    if (url.pathname === '/out') {
      const f = join(outDir, `${url.searchParams.get('name').replace(/[^\w.-]/g, '_')}.png`);
      writeFileSync(f, Buffer.concat(chunks));
      console.log(f);
      return res.end();
    }
    if (url.pathname === '/log') return console.error(`page: ${Buffer.concat(chunks)}`), res.end();
    if (url.pathname === '/done') {
      const msg = Buffer.concat(chunks).toString();
      if (msg !== 'ok') (failed = true), console.error(msg);
      res.end();
      chrome.kill();
      return;
    }
    res.statusCode = 404;
    res.end();
  });
});
server.listen(0, '127.0.0.1', () => {
  const exe = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  chrome = spawn(exe, ['--headless=new', '--no-first-run', '--disable-extensions', '--ignore-gpu-blocklist', '--force-device-scale-factor=1', `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/?density=${density}`], { stdio: 'ignore' });
  const limit = setTimeout(() => {
    console.error('preview: timed out');
    failed = true;
    chrome.kill();
  }, 280_000);
  chrome.on('exit', () => {
    clearTimeout(limit);
    server.close();
    setTimeout(() => {
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        // Chrome may still hold a lock; the OS temp cleaner removes it.
      }
      process.exit(failed ? 1 : 0);
    }, 500);
  });
});
