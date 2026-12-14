import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 使用一次性工作库和本机裸库，隔离用户的 Git 配置、暂存区和远端。
mkdirSync('.tmp', { recursive: true });
const dir = mkdtempSync(resolve('.tmp/version-git-'));
const remote = resolve(dir, 'remote.git');
const git = (...args) => execFileSync('git', args, {
  cwd: dir, encoding: 'utf8', stdio: 'pipe',
  env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' }
});
const page = 'docs/index.html';
const write = (file, text) => writeFileSync(resolve(dir, file), text);
const work = () => readFileSync(resolve(dir, page), 'utf8');
const commit = message => git('commit', '-m', message);
const push = () => git('push', remote, 'main');
const assertPage = expected => {
  assert.equal(work(), expected);
  assert.equal(git('show', ':' + page), expected);
  assert.equal(git('show', 'HEAD:' + page), expected);
};

try {
  for (const folder of ['docs', 'scripts', '.githooks']) mkdirSync(resolve(dir, folder));
  for (const file of ['scripts/app-version.mjs', '.githooks/pre-commit', '.githooks/pre-push']) {
    copyFileSync(file, resolve(dir, file));
  }
  git('init', '-b', 'main');
  git('init', '--bare', '-b', 'main', remote);
  git('config', 'user.name', 'Version Test');
  git('config', 'user.email', 'version@example.invalid');
  write(page, '<title>Legacy</title>\n');
  git('add', '--', page);
  commit('旧版');
  push();
  git('config', 'core.hooksPath', '.githooks');

  const initial = '<head>\n<meta name="app-version" content="1.0.0">\n</head>\n';
  write(page, initial);
  git('add', '--', page);
  commit('首次标识');
  assertPage(initial);
  push();
  const changed = initial + '<main>changed</main>\n';
  write(page, changed);
  git('add', '--', page);
  write(page, changed + 'unstaged');
  assert.throws(() => commit('部分暂存'), /未暂存/);
  assert.equal(work(), changed + 'unstaged');
  assert.equal(git('show', ':' + page), changed);
  write(page, changed);
  assert.throws(() => commit(''));
  const next = changed.replace('1.0.0', '1.0.1');
  assert.equal(work(), next);
  commit('重试');
  assertPage(next);
  push();
  push();
  assertPage(next);

  write('notes.md', 'first');
  git('add', '--', 'notes.md');
  commit('仅改文档');
  const second = next.replace('1.0.1', '1.0.2');
  assertPage(second);
  push();
  assert.equal(git('--git-dir=' + remote, 'show', 'main:' + page), second);
  write('notes.md', 'second');
  assert.throws(() => git('commit', '-m', '按路径提交', '--', 'notes.md'), /不带路径/);
  assertPage(second);
  for (const invalid of ['<head></head>', second + second, second.replace('1.0.2', '1.x.2')]) {
    write(page, invalid);
    git('add', '--', page);
    assert.throws(() => commit('无效版本'), /唯一的 app-version/);
    assert.equal(work(), invalid);
  }
  // 模拟从未启用钩子的其他副本取得的同版本提交，校验实际提交而非工作区。
  write(page, second + 'unversioned change');
  git('add', '--', page);
  git('-c', 'core.hooksPath=.git/hooks', 'commit', '-m', '版本未变');
  write(page, second.replace('1.0.2', '1.0.3'));
  assert.throws(push, /必须高于远端/);
  assert.equal(git('--git-dir=' + remote, 'show', 'main:' + page), second);
  console.log('版本检查通过，已验证首版、自动递增、提交与推送重试、部分暂存保护、异常版本和推送拦截。');
} finally {
  rmSync(dir, { recursive: true });
}
