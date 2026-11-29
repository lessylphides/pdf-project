// Node-only modules (files, processes, OS) are not reachable for in-memory documents.
const no = (name) => () => { throw new Error(`${name} is not available in the browser`); };
export const readFileSync = no('fs'), readFile = no('fs'), writeFile = no('fs'), stat = no('fs'), existsSync = () => false, mkdirSync = no('fs'), writeFileSync = no('fs'), createReadStream = no('fs'), readdirSync = no('fs'), rm = no('fs'), mkdir = no('fs'), mkdtemp = no('fs'), readdir = no('fs'), access = no('fs'), unlink = no('fs'), statSync = no('fs'), createWriteStream = no('fs'), copyFile = no('fs'), rename = no('fs');
import CFB from 'cfb';
const MODULES = { cfb: CFB };
// kordoc loads cfb through createRequire; hand it the bundled copy.
export const createRequire = () => (m) => { if (MODULES[m]) return MODULES[m]; throw new Error(`require(${m}) is not available in the browser`); };
export const fileURLToPath = (u) => String(u), pathToFileURL = (p) => new URL(`file://${p}`);
export const homedir = () => '/', platform = () => 'browser', hostname = () => 'browser', tmpdir = () => '/tmp';
export const execFile = no('child_process'), execFileSync = no('child_process'), fork = no('child_process'), spawn = no('child_process');
export class Readable { static from() { throw new Error('stream is not available'); } }
export const pipeline = no('stream');
export const basename = (p, ext) => { const b = String(p).split(/[\\/]/).pop(); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; };
export const extname = (p) => { const m = /\.[^.\\/]*$/.exec(String(p)); return m ? m[0] : ''; };
export const dirname = (p) => String(p).replace(/[\\/][^\\/]*$/, '') || '.';
export const join = (...a) => a.join('/').replace(/\/+/g, '/'), resolve = join, sep = '/', relative = (a, b) => b;
export const posix = { basename, extname, dirname, join, resolve, sep, relative };
export const win32 = { ...posix, sep: '\\' };

// Remaining Node APIs kordoc imports; none are reached for in-memory documents.
export const closeSync = no('closeSync');
export const constants = no('constants');
export const delimiter = no('delimiter');
export const isAbsolute = no('isAbsolute');
export const lstatSync = no('lstatSync');
export const mkdtempSync = no('mkdtempSync');
export const open = no('open');
export const openSync = no('openSync');
export const readSync = no('readSync');
export const readlinkSync = no('readlinkSync');
export const realpath = no('realpath');
export const realpathSync = no('realpathSync');
export const rmSync = no('rmSync');
export const watch = no('watch');
export default { readFileSync, existsSync, createRequire, fileURLToPath, pathToFileURL, homedir, platform, basename, extname, dirname, join, resolve, sep };
