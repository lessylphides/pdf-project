// Bundles the pinned kordoc release (tools/kordoc/package.json) for the
// browser into public/vendor/kordoc/kordoc.js, loaded on demand when a Hangul
// form is filled.
//
// kordoc targets Node 20+. The browser build replaces the few Node APIs it
// reaches for in-memory documents (zlib, crypto hashes, Buffer, createRequire
// for cfb, JSZip's node stream) with the shims in ./shims. The build fails
// loudly when kordoc's internals change in a way these shims do not cover:
//  - an import of a Node module that has no shim,
//  - a missing export in a shim (esbuild reports it),
//  - the JSZip node-stream call site moved or disappeared.
// The weekly kordoc-update workflow relies on that to stop bad upgrades.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const shim = (f) => join(here, 'shims', f);
const pinned = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).dependencies.kordoc;

// Install the pinned release (without its optional native add-ons) when missing or outdated.
const installed = () => {
  try { return JSON.parse(readFileSync(join(here, 'node_modules', 'kordoc', 'package.json'), 'utf8')).version; } catch { return null; }
};
if (installed() !== pinned) {
  console.log(`kordoc ${pinned}: installing build dependencies…`);
  execFileSync('npm', ['ci', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: here, stdio: 'inherit', shell: process.platform === 'win32' });
  if (installed() !== pinned) throw new Error(`kordoc ${pinned} did not install (found ${installed()})`);
}

const { build } = createRequire(join(root, 'package.json'))('esbuild');

const NODE_SHIMS = {
  zlib: 'zlib.js', crypto: 'crypto.js', util: 'util.js',
  fs: 'empty.js', 'fs/promises': 'empty.js', path: 'empty.js', os: 'empty.js', child_process: 'empty.js',
  url: 'empty.js', module: 'empty.js', stream: 'empty.js', 'stream/promises': 'empty.js',
};
const BUILTINS = new Set(createRequire(import.meta.url)('node:module').builtinModules);
// Optional add-ons for OCR, PDF and the MCP server/CLI: never reached when filling forms.
const OPTIONAL = /^(pdfjs-dist|onnxruntime-node|sharp|@hyzyla\/pdfium|@huggingface\/tokenizers|@modelcontextprotocol\/|commander|puppeteer-core)(\/|$)/;
const ZIP_STREAM = 'file.nodeStream("nodebuffer")';
let zipStreamSites = 0;

const out = join(root, 'public', 'vendor', 'kordoc', 'kordoc.js');
mkdirSync(dirname(out), { recursive: true });
const result = await build({
  entryPoints: [join(here, 'entry.mjs')],
  bundle: true, format: 'esm', platform: 'browser', target: 'es2020', minify: true,
  outfile: out, metafile: true, logLevel: 'warning', legalComments: 'eof',
  nodePaths: [join(here, 'node_modules')],
  inject: [shim('buffer-global.js'), shim('process.js')],
  plugins: [{
    name: 'kordoc-browser',
    setup(b) {
      b.onResolve({ filter: /^[^./]/ }, (a) => {
        const name = a.path.replace(/^node:/, '');
        if (NODE_SHIMS[name]) return { path: shim(NODE_SHIMS[name]) };
        if (a.path.startsWith('node:') || (BUILTINS.has(name) && name !== 'buffer')) {
          return { errors: [{ text: `kordoc imports Node module "${a.path}" (from ${a.importer.split('node_modules/').pop()}), which has no browser shim. Add one to tools/kordoc/shims.` }] };
        }
        if (OPTIONAL.test(a.path)) return { path: a.path, namespace: 'optional' };
        return undefined;
      });
      b.onLoad({ filter: /.*/, namespace: 'optional' }, (a) => ({ contents: `throw new Error(${JSON.stringify(a.path + ' is not available in the browser')});`, loader: 'js' }));
      b.onLoad({ filter: /[\\/]kordoc[\\/]dist[\\/].*\.js$/ }, (a) => {
        let src = readFileSync(a.path, 'utf8');
        if (src.includes('nodeStream(')) {
          const n = src.split(ZIP_STREAM).length - 1;
          if (n !== src.split('nodeStream(').length - 1) {
            return { errors: [{ text: `kordoc calls JSZip nodeStream() in a new way in ${a.path.split('node_modules/').pop()}; update tools/kordoc/build.mjs.` }] };
          }
          zipStreamSites += n;
          src = `import { zipEntryStream as __zipEntryStream } from ${JSON.stringify(shim('zipstream.js'))};\n` + src.replaceAll(ZIP_STREAM, '__zipEntryStream(file)');
        }
        return { contents: src, loader: 'js', resolveDir: dirname(a.path) };
      });
    },
  }],
});
if (zipStreamSites === 0) throw new Error('kordoc no longer calls JSZip nodeStream("nodebuffer"); check whether the zipstream shim is still needed and update tools/kordoc/build.mjs.');
const bytes = Object.values(result.metafile.outputs)[0].bytes;
if (process.env.KORDOC_REPORT) {
  // Largest inputs, for reviewing an upgrade that changes the bundle size.
  const top = Object.entries(Object.values(result.metafile.outputs)[0].inputs)
    .map(([f, i]) => [f.split('node_modules/').pop(), i.bytesInOutput]).sort((a, b) => b[1] - a[1]).slice(0, 12);
  writeFileSync(process.env.KORDOC_REPORT, JSON.stringify({ version: pinned, bytes, top }, null, 2));
}
writeFileSync(join(dirname(out), 'VERSION'), pinned + '\n');
// kordoc is MIT licensed: ship its license and notices next to the bundle.
for (const f of ['LICENSE', 'NOTICE', 'THIRD_PARTY']) {
  try { cpSync(join(here, 'node_modules', 'kordoc', f), join(dirname(out), f), { recursive: true }); } catch { /* not in this release */ }
}
console.log(`kordoc ${pinned} bundled for the browser: ${(bytes / 1024 / 1024).toFixed(2)} MB`);
