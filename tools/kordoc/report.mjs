// Appends the build and test results of a kordoc upgrade to the pull request
// summary written by check.mjs (used by the kordoc-update workflow).
//
//   node tools/kordoc/report.mjs summary.md before.json after.json selftest.log e2e.log build=ok selftest=ok e2e=fail
import { existsSync, readFileSync, appendFileSync } from 'node:fs';

const [summary, beforePath, afterPath, selftestLog, e2eLog, ...results] = process.argv.slice(2);
const status = Object.fromEntries(results.map((r) => r.split('=')));
const read = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const tail = (p, n = 40) => (existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').slice(-n).join('\n') : '(기록 없음)');
const mb = (b) => `${(b / 1024 / 1024).toFixed(2)} MB`;
const mark = (s) => (s === 'ok' ? '✅ 통과' : s === 'skipped' ? '⏭ 건너뜀' : '❌ 실패');

const before = read(beforePath), after = read(afterPath);
const lines = ['', '### 자동 검사 결과', '',
  `| 단계 | 결과 |`, `|---|---|`,
  `| 브라우저용 빌드 (shim 점검 포함) | ${mark(status.build)} |`,
  `| kordoc 자체 점검 (양식 채우기·저장·다시 읽기) | ${mark(status.selftest)} |`,
  `| 앱 전체 e2e 테스트 (휴대폰 화면) | ${mark(status.e2e)} |`, ''];
if (before && after) {
  const diff = after.bytes - before.bytes;
  lines.push(`- 번들 크기: ${mb(before.bytes)} → **${mb(after.bytes)}** (${diff >= 0 ? '+' : ''}${mb(diff)})${Math.abs(diff) > 300 * 1024 ? ' ⚠️ 크게 바뀜 — 처음 한글 칸을 채울 때 내려받는 양이 달라집니다' : ''}`);
  lines.push('- 큰 구성 요소: ' + after.top.slice(0, 5).map(([f, b]) => `\`${f}\` ${mb(b)}`).join(', '));
}
const known = tail(selftestLog, 200).split('\n').filter((l) => l.includes('ℹ'));
if (known.length) lines.push('', '알려진 제한 점검:', ...known.map((l) => `- ${l.replace(/^\s*ℹ\s*/, '')}`));
if (status.build !== 'ok' || status.selftest !== 'ok' || status.e2e !== 'ok') {
  lines.push('', '> **병합하지 마세요.** 실패한 단계를 고친 뒤(대개 `tools/kordoc/shims` 보완) 다시 실행해야 합니다.', '');
  if (status.selftest !== 'ok') lines.push('<details><summary>자체 점검 기록</summary>', '', '```', tail(selftestLog), '```', '</details>');
  if (status.e2e !== 'ok') lines.push('<details><summary>e2e 기록 (끝부분)</summary>', '', '```', tail(e2eLog), '```', '</details>');
} else {
  lines.push('', '검토 후 병합하면 GitHub Pages에 자동 배포됩니다. 병합 전 실제 한글 양식으로 한 번 채워 보기를 권합니다.');
}
appendFileSync(summary, lines.join('\n') + '\n');
