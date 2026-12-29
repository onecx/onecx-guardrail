import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { test } from 'node:test';
import { commitAll, createRepo, git, longFunction, runCli, write } from './helpers';

// `--root` narrows the walk, but HEAD still has to be resolved from the repository. Getting that
// wrong yields an empty extraction, so every baseline lookup misses and pre-existing code is
// reported as new. These cases pin the baseline to HEAD when `--root` points into a subdirectory.

interface Report {
  violations: Array<{ rule: string; target: string; before: number; after: number }>;
}

/** A callback contract whose callback takes four parameters, one of them a flag. */
const EXTERNAL = 'export declare function external(callback: (a: number, b: boolean, c: string, d: number) => unknown): void;\n';

/** The committed source: a callback that takes exactly what the contract imposes. */
const CONTRACT = 'import { external } from \'external\';\nexport function callback(a: number, b: boolean, c: string, d: number) { return a; }\nexternal(callback);\n';

/**
 * The case of the review, in a repository deeper than the temporary directory the HEAD extraction is made
 * in. HEAD has no `node_modules` of its own, so its dependency lookup joins the paths of the extraction
 * onto the working tree, which only reaches the installation while the depths are equal. `os.tmpdir()`
 * sits two levels below the root (`/tmp/<mkdtemp>`), so `deep/er/repo` clears it by one.
 */
function contractRepo(directory = 'deep/er/repo'): string {
  const repo = createRepo(directory);
  write(repo, 'node_modules/external/index.d.ts', EXTERNAL);
  write(repo, '.gitignore', 'node_modules/\n');
  write(repo, 'tsconfig.json', '{}');
  write(repo, 'src/a.ts', CONTRACT);
  commitAll(repo);
  // The committed callback is called with more arguments than the contract allows for.
  write(repo, 'src/a.ts', `${CONTRACT}\ncallback(1, true, '', 2);\n`);
  return repo;
}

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

test('a contract of HEAD is resolved from the dependencies of the working tree', () => {
  const repo = contractRepo();
  const report = JSON.parse(runCli(repo, ['--format', 'json']).stdout) as Report;
  // The installed types are not in HEAD; without them the contract stays unresolved and both violations
  // read as new instead of growing from the zero the contract imposes.
  assert.deepEqual(
    report.violations.map(({ rule, target, before, after }) => [rule, target, before, after]),
    [['BOOLEAN_FLAG_PARAMETER', 'src/a.ts :: callback', 0, 1], ['TOO_MANY_PARAMETERS', 'src/a.ts :: callback', 0, 4]],
  );
});

test('a contract of HEAD is resolved in a repository deeper than the temporary directory', () => {
  const repo = contractRepo();
  const report = JSON.parse(runCli(repo, ['--strict', '--format', 'json']).stdout) as Report;
  assert.deepEqual(report.violations.map((violation) => violation.rule), ['BOOLEAN_FLAG_PARAMETER', 'TOO_MANY_PARAMETERS']);
});

test('a root reached through a symbolic link is still scoped to the repository', () => {
  const repo = createRepo();
  const link = `${repo}-link`;
  fs.symlinkSync(repo, link, 'dir');
  write(repo, 'src/a.ts', longFunction('big', 30));
  commitAll(repo);

  // Without the repository layout the extraction cannot name the files it holds.
  const run = runCli(repo, ['--root', link]);
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stderr, /outside repository/);
  assert.equal(run.stdout, '[ONECX-GUARDRAIL PASSED] 1 file(s) checked.\n');
});

/**
 * A cycle of HEAD is read from the extracted tree, whose files carry the same names as the working
 * copy, so closing the cycle inside `--root` is not reported as new.
 */
test('a cycle of HEAD is not new when --root is a subdirectory', () => {
  const repo = createRepo();
  write(repo, 'packages/one/src/a.ts', "import { b } from './b';\nexport const a = () => b;\n");
  write(repo, 'packages/one/src/b.ts', "import { a } from './a';\nexport const b = () => a;\n");
  commitAll(repo);

  // The cycle is committed, so only a new one around it may fail.
  const clean = runCli(repo, ['--root', 'packages/one']);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /ONECX-GUARDRAIL PASSED/);

  write(repo, 'packages/one/src/c.ts', "import { d } from './d';\nexport const c = () => d;\n");
  write(repo, 'packages/one/src/d.ts', "import { c } from './c';\nexport const d = () => c;\n");
  const run = runCli(repo, ['--root', 'packages/one']);
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /CIRCULAR_DEPENDENCY[\s\S]*src\/c\.ts -> src\/d\.ts -> src\/c\.ts/);
});

test('a subdirectory with nothing in HEAD reports every file as new', () => {
  const repo = createRepo();
  write(repo, 'packages/one/src/a.ts', longFunction('big', 30));

  const run = runCli(repo, ['--root', 'packages/one']);
  assert.equal(run.status, 1, run.stderr);
  assert.doesNotMatch(run.stderr, /pathspec/);
  assert.match(run.stderr, /Target: src\/a\.ts :: big\n {3}- Metric: new -> 32/);
});
