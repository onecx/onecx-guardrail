import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitAll, createRepo, git, longFunction, runCli, write } from './helpers';

// `--root` narrows the walk, but HEAD still has to be resolved from the repository. Getting that
// wrong yields an empty extraction, so every baseline lookup misses and pre-existing code is
// reported as new. These cases pin the baseline to HEAD when `--root` points into a subdirectory.

test('scoped to a subdirectory, committed code is not reported as new', () => {
  const repo = createRepo();
  write(repo, 'packages/one/src/a.ts', longFunction('big', 30));
  commitAll(repo);

  const run = runCli(repo, ['--root', 'packages/one']);
  assert.equal(run.stderr, '');
  assert.match(run.stdout, /ONECX-GUARDRAIL PASSED/);
});

test('scoped to a subdirectory, an unstaged legacy file stays exempt', () => {
  const repo = createRepo();
  write(repo, 'packages/one/src/a.ts', longFunction('big', 30));
  commitAll(repo);
  write(repo, 'packages/one/src/b.ts', longFunction('small', 10));
  git(repo, 'add', '-A');

  // `a.ts` is committed and untouched, so staging `b.ts` must not drag it back in.
  const run = runCli(repo, ['--root', 'packages/one', '--staged']);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ONECX-GUARDRAIL PASSED/);
  assert.doesNotMatch(run.stderr, /big/);
});

test('scoped to a subdirectory, growth of committed code is measured against HEAD', () => {
  const repo = createRepo();
  write(repo, 'packages/one/src/a.ts', longFunction('big', 30));
  commitAll(repo);
  write(repo, 'packages/one/src/a.ts', longFunction('big', 40));
  git(repo, 'add', '-A');

  const run = runCli(repo, ['--root', 'packages/one', '--staged']);
  assert.equal(run.status, 1);
  // 32 -> 42, not "new -> 42": the before value proves HEAD was read.
  assert.match(run.stderr, /Metric: 32 -> 42/);
});

test('a subdirectory whose tsconfig extends past it still resolves', () => {
  const repo = createRepo();
  write(repo, 'tsconfig.base.json', JSON.stringify({ compilerOptions: { target: 'ES2022' } }));
  write(repo, 'packages/one/tsconfig.json', JSON.stringify({ extends: '../../tsconfig.base.json', include: ['src'] }));
  write(repo, 'packages/one/src/a.ts', longFunction('big', 30));
  commitAll(repo);

  const run = runCli(repo, ['--root', 'packages/one']);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ONECX-GUARDRAIL PASSED/);
});