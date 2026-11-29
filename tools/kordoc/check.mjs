// Checks npm for a newer kordoc release than the one pinned in
// tools/kordoc/package.json.
//
//   node tools/kordoc/check.mjs                      # report only
//   node tools/kordoc/check.mjs --bump --summary f   # pin the latest release, refresh
//                                                    # the lockfile, write a summary (Markdown) to f
//
// Prints `updated=true|false`, `from=` and `to=` lines (for GitHub Actions
// outputs). The weekly kordoc-update workflow then builds, tests and opens a
// pull request; nothing changes in the app until a person merges it.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgPath = join(here, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const from = pkg.dependencies.kordoc;
const args = process.argv.slice(2);
const summaryPath = args.includes('--summary') ? args[args.indexOf('--summary') + 1] : null;

const npm = (...a) => execFileSync('npm', a, { cwd: here, encoding: 'utf8', shell: process.platform === 'win32' });
const meta = JSON.parse(npm('view', 'kordoc', '--json', 'version', 'time', 'license', 'repository.url'));
const to = meta.version;
const cmp = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
const updated = cmp(to, from) > 0;
console.log(`updated=${updated}`);
console.log(`from=${from}`);
console.log(`to=${to}`);
if (!updated) process.exit(0);

// Versions released since the pinned one.
const released = Object.entries(meta.time)
  .filter(([v]) => /^\d+\.\d+\.\d+$/.test(v) && cmp(v, from) > 0 && cmp(v, to) <= 0)
  .sort((a, b) => cmp(a[0], b[0]));
const [repoOwner, repoName] = (String(meta['repository.url'] || '').match(/github\.com[/:]([^/]+)\/([^/.]+)/) || []).slice(1);

// Release notes from GitHub, when the project publishes them.
async function releaseNotes() {
  if (!repoOwner) return new Map();
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'kordoc-update-check' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const notes = new Map();
  try {
    for (let page = 1; page <= 3; page++) {
      const res = await fetch(`https://api.github.com/repos/${repoOwner}/${repoName}/releases?per_page=100&page=${page}`, { headers });
      if (!res.ok) break;
      const list = await res.json();
      for (const r of list) notes.set(String(r.tag_name).replace(/^v/, ''), (r.body || '').trim());
      if (list.length < 100) break;
    }
  } catch { /* offline or rate-limited: the summary links to the project instead */ }
  return notes;
}

if (args.includes('--bump')) {
  if (meta.license !== 'MIT') throw new Error(`kordoc ${to} is licensed "${meta.license}", not MIT: review before upgrading.`);
  pkg.dependencies.kordoc = to;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  npm('install', '--package-lock-only', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund');
}

if (summaryPath) {
  const notes = await releaseNotes();
  const lines = [
    `## kordoc ${from} → ${to}`,
    '',
    '한글 양식 채우기(한글 파일로 저장)에 쓰는 오픈소스 [kordoc](https://www.npmjs.com/package/kordoc)의 새 버전입니다.',
    '자동 점검이 고정 버전을 올리고 브라우저용으로 다시 빌드한 뒤 아래 검사를 돌렸습니다. **병합해야 앱에 반영됩니다.**',
    '',
    `- 라이선스: ${meta.license}`,
    repoOwner ? `- 변경 비교: https://github.com/${repoOwner}/${repoName}/compare/v${from}...v${to}` : null,
    '',
    `### 그동안 나온 버전 (${released.length}개)`,
    '',
  ].filter((l) => l !== null);
  for (const [v, when] of released.slice(-40).reverse()) {
    const note = notes.get(v);
    lines.push(`- **${v}** (${when.slice(0, 10)})${note ? `: ${note.split('\n').filter(Boolean).slice(0, 6).join(' / ').slice(0, 400)}` : ''}`);
  }
  if (released.length > 40) lines.push(`- … 이전 ${released.length - 40}개 생략`);
  writeFileSync(summaryPath, lines.join('\n') + '\n');
}
