import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const page = 'docs/index.html';
const git = (args, input) => execFileSync('git', args, { encoding: 'utf8', input, maxBuffer: 16 * 1024 * 1024 });

function readVersion(ref, allowLegacy = false) {
  const html = git(['show', ref + ':' + page]);
  const lines = html.split('\n');
  const markers = lines.filter(line => /<meta\b[^>]*\bname=["']app-version["']/i.test(line));
  if (!markers.length && allowLegacy) return null;
  const match = markers[0]?.match(/^<meta name="app-version" content="((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))">$/);
  if (markers.length !== 1 || !match) throw new Error(page + ' 须包含唯一的 app-version，格式为主版本.次版本.修订号。');
  return { version: match[1], line: markers[0], number: lines.indexOf(markers[0]) + 1 };
}

function prepareCommit() {
  if (!git(['diff', '--cached', '--name-only', '--no-renames'])) return;
  const staged = readVersion('');
  const previous = git(['rev-parse', '--revs-only', 'HEAD']).trim();
  const base = previous && readVersion(previous, true);
  if (!base) return; // 首次引入版本号时保留页面中的初始值。
  const [major, minor, patch] = base.version.split('.');
  const next = [major, minor, BigInt(patch) + 1n].join('.');
  if (staged.version === next) return; // 上次提交中止，暂存区已更新。
  if (staged.version !== base.version) throw new Error('暂存的页面版本不符合预期，请核对 v' + base.version + ' 与 v' + next + '。');

  // 按路径提交时 Git 创建额外索引，改写它会让正式索引残留旧版本。
  const index = resolve(git(['rev-parse', '--absolute-git-dir']).trim(), 'index');
  if (process.env.GIT_INDEX_FILE && ![index, index + '.lock'].includes(resolve(process.env.GIT_INDEX_FILE))) {
    throw new Error('请先按路径 git add，再用不带路径的 git commit，以便同步页面版本。');
  }
  if (git(['diff', '--name-only', '--', page])) throw new Error(page + ' 有未暂存改动，请先核对页面，未更改版本。');
  // 只修改版本行，工作区与暂存区不一致时 git apply --index 也会拒绝写入。
  git(['apply', '--index', '--unidiff-zero', '-'], [
    '--- a/' + page, '+++ b/' + page, '@@ -' + staged.number + ' +' + staged.number + ' @@',
    '-' + staged.line, '+' + staged.line.replace(staged.version, next), ''
  ].join('\n'));
  console.log('家庭财务 v' + next);
}

function checkPush() {
  // Git 已选定要发送的提交。按实际推送的对象校验，避免读到工作区的新改动。
  for (const line of readFileSync(0, 'utf8').trim().split('\n')) {
    if (!line) continue;
    const [, local, ref, remote] = line.split(' ');
    if (!ref.startsWith('refs/heads/') || /^0+$/.test(local) || local === remote) continue;
    const current = readVersion(local);
    const base = /^0+$/.test(remote) ? null : readVersion(remote, true);
    if (base && current.version.localeCompare(base.version, 'en', { numeric: true }) <= 0) {
      throw new Error(ref + ' 待推送版本 v' + current.version + ' 必须高于远端 v' + base.version + '。');
    }
    console.log(ref + ' · 家庭财务 v' + current.version);
  }
}

try {
  if (process.argv[2] === 'pre-commit') prepareCommit();
  else if (process.argv[2] === 'pre-push') checkPush();
  else throw new Error('请指定 pre-commit 或 pre-push。');
} catch (error) {
  console.error('应用版本检查失败。' + error.message);
  process.exitCode = 1;
}
