import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BANNED, commitAll, createRepo, git, longFunction, runCli, write } from './helpers';

const HANDLER = 'export function handler(a: number, b: number, c: string, d: number) { return a; }\n';

function externalRepo(directory = ''): string {
  const repo = createRepo(directory);
  write(repo, '.gitignore', 'node_modules/\n');
  write(repo, 'node_modules/external/index.d.ts',
    'export declare function external(callback: (a: number, b: number, c: string, d: number) => unknown): void;\n');
  write(repo, 'tsconfig.json', '{}');
  return repo;
}

test('a clean tree with legacy debt passes, and --strict still reports the debt', () => {
  const repo = createRepo();
  write(repo, 'legacy.ts', longFunction('legacy', 200));
  commitAll(repo);
  assert.match(runCli(repo, []).stdout, /PASSED\] 1 file/);
  assert.match(runCli(repo, ['--strict']).stderr, /FUNCTION_TOO_LONG/);
});

test('an unchanged function is reported when a changed file calls it directly', () => {
  const repo = externalRepo();
  write(repo, 'a.ts', HANDLER);
  write(repo, 'b.ts', `import { external } from 'external';\nimport { handler } from './a';\nexternal(handler);\n`);
  commitAll(repo);
  assert.equal(runCli(repo, []).status, 0);

  write(repo, 'c.ts', `import { handler } from './a';\nhandler(1, 2, '', 3);\n`);
  const run = runCli(repo, []);
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /TOO_MANY_PARAMETERS[\s\S]*a\.ts :: handler/);
});

test('an unchanged file is reported when a changed barrel raises its fan-out', () => {
  const repo = createRepo();
  const names = Array.from({ length: 30 }, (_, i) => `v${i}`);
  for (const name of names) write(repo, `${name}.ts`, `export const ${name} = 1;\n`);
  write(repo, 'barrel.ts', `${names.map((name) => `const ${name} = 1;`).join('\n')}\nexport { ${names.join(', ')} };\n`);
  write(repo, 'user.ts', `import { ${names.join(', ')} } from './barrel';\nexport const all = [${names.join(', ')}];\n`);
  commitAll(repo);

  write(repo, 'barrel.ts', names.map((name) => `export * from './${name}';`).join('\n'));
  const run = runCli(repo, []);
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /user\.ts/);
});

test('an unchanged test file is reported when a changed barrel raises its fan-out over the test limit', () => {
  const repo = createRepo();
  write(repo, '.guardrailrc.json', '{ "version": 1, "thresholds": { "maxTestFanOut": 1 } }');
  write(repo, 'a.ts', 'export const a = 1;\n');
  write(repo, 'b.ts', 'export const b = 1;\n');
  write(repo, 'barrel.ts', 'const a = 1;\nconst b = 1;\nexport { a, b };\n');
  write(repo, 'user.spec.ts', `import { a, b } from './barrel';\nexport const all = [a, b];\n`);
  commitAll(repo);

  write(repo, 'barrel.ts', `export * from './a';\nexport * from './b';\n`);
  const run = runCli(repo, []);
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /FAN_OUT_TOO_HIGH[\s\S]*user\.spec\.ts/);
});

test('an untracked file is checked in a tree without other changes', () => {
  const repo = createRepo();
  write(repo, 'new.ts', longFunction('added', 200));
  assert.equal(runCli(repo, []).status, 1);
});

test('a staged change is checked when the working tree is back to HEAD', () => {
  const repo = createRepo();
  write(repo, 'a.ts', 'export const x = 1;\n');
  commitAll(repo);
  write(repo, 'a.ts', `// ${BANNED.eslint}\nexport const x = 1;\n`);
  git(repo, 'add', '-A');
  write(repo, 'a.ts', 'export const x = 1;\n');
  assert.match(runCli(repo, ['--staged']).stderr, /FORBIDDEN_SUPPRESSION/);
});

test('HEAD uses the installed dependencies wherever the repository is', () => {
  const repo = externalRepo('deep/er/repo');
  write(repo, 'a.ts', HANDLER);
  write(repo, 'b.ts', `import { external } from 'external';\nimport { handler } from './a';\nexternal(handler);\n`);
  commitAll(repo);
  write(repo, 'c.ts', `import { handler } from './a';\nhandler(1, 2, '', 3);\n`);
  assert.match(runCli(repo, []).stderr, /handler[\s\S]*0 -> 4/);
});

test('only the function that got worse is reported among functions of the same name', () => {
  const repo = createRepo();
  const wide = '(a: number, b: number, c: number, d: number) => a';
  const source = (second: string): string => `const api = (value: unknown) => value;\napi(${wide});\napi(${second});\n`;
  write(repo, 'a.ts', source('() => 1'));
  commitAll(repo);
  write(repo, 'a.ts', source(wide));
  const { stderr } = runCli(repo, []);
  assert.match(stderr, /api#3/);
  assert.equal(stderr.match(/VIOLATION:/g)?.length, 1);
});
