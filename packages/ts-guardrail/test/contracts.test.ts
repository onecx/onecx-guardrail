import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeSource } from '../src/analyze';
import { loadDefaults } from '../src/config';
import { CallbackContracts } from '../src/contracts';
import { Metric } from '../src/types';
import { commitAll, createRepo, git, runCli, valueOf, write } from './helpers';

const library = `
export declare function external(callback: (a: number, b: boolean, c: string, d: number) => unknown): void;
export declare function overloaded(value: string): void;
export declare function overloaded(callback: (a: number, b: boolean, c: string, d: number) => unknown): void;
export declare function generic<T>(value: T, callback: (a: T, b: boolean, c: string, d: number) => unknown): void;
export declare function identity<T>(callback: T): T;
export declare function untyped(callback: any): void;
export declare function optional(callback: (a: number, b?: boolean) => unknown): void;
export declare function numeric(callback: (a: number) => unknown): void;
export declare function options(value: { callback: (a: number, b: boolean, c: string, d: number) => unknown }): void;
export declare class External {
  constructor(callback: (a: number, b: boolean, c: string, d: number) => unknown);
}
export declare function variadic<S extends unknown[], R>(
  ...args: [...{ [K in keyof S]: () => S[K] }, (...values: S) => R]
): () => R;
export declare function createSelector<A, B, C, D, R>(
  a: () => A, b: () => B, c: () => C, d: () => D,
  projector: (a: A, b: B, c: C, d: D) => R
): () => R;
`;

function fixture(source: string, other = ''): { repo: string; metrics: Metric[] } {
  const repo = createRepo();
  write(repo, 'node_modules/external/index.d.ts', library);
  write(repo, 'src/a.ts', source);
  if (other) write(repo, 'src/other.ts', other);
  const contracts = new CallbackContracts(repo, ['src/a.ts', ...(other ? ['src/other.ts'] : [])]);
  return { repo, metrics: analyzeSource({ file: 'src/a.ts', text: source, config: loadDefaults(), contracts }) };
}

test('external aliases, overloads and generic callback contracts exempt imposed parameters only', () => {
  const { metrics } = fixture(`
import { external as use, overloaded, generic } from 'external';
use((a: number, b: boolean, c: string, d: number) => a);
overloaded((a: number, b: boolean, c: string, d: number) => a);
generic(1, (a, b: boolean, c, d) => a);
use((a: number, b: boolean, c: string, d: number, extra: boolean) => extra);
`);
  for (const name of ['use', 'overloaded', 'generic']) {
    assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', name), 0);
    assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', name), 0);
  }
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'use#2'), 1);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'use#2'), 1);
});

test('NgRx-style selector projectors retain length and complexity checks', () => {
  const { metrics } = fixture(`
import { createSelector as selector } from 'external';
selector(() => 1, () => true, () => '', () => 2,
  (a, b: boolean, c, d) => {
    if (b) { return a + d; }
    return c.length;
  });
`);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'selector#5'), 0);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'selector#5'), 0);
  assert.equal(valueOf(metrics, 'CYCLOMATIC_COMPLEXITY', 'selector#5'), 2);
  assert.ok((valueOf(metrics, 'FUNCTION_TOO_LONG', 'selector#5') ?? 0) > 0);
});

test('named and nested callbacks and variadic projector contracts are resolved', () => {
  const { metrics } = fixture(`
import { external, options, External, variadic } from 'external';
function callback(a: number, b: boolean, c: string, d: number) { return a; }
const alias = callback;
external(alias);
options({ callback: (a: number, b: boolean, c: string, d: number) => a });
new External((a: number, b: boolean, c: string, d: number) => a);
variadic(() => 1, () => true, () => '', () => 2, (a, b: boolean, c, d) => a);
`);
  for (const name of ['callback', 'callback#2', '<anonymous>', 'variadic#5']) {
    assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', name), 0, name);
    assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', name), 0, name);
  }
});

test('external object callback methods and shorthand references use their contextual contracts', () => {
  const { metrics } = fixture(`
import { options } from 'external';
function callback(a: number, b: boolean, c: string, d: number) { return a; }
options({ callback });
options({ callback(a: number, b: boolean, c: string, d: number) { return a; } });
`);
  for (const name of ['callback', 'callback#2']) {
    assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', name), 0);
    assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', name), 0);
  }
});

test('a generic API does not impose a signature inferred from the local callback', () => {
  const { metrics } = fixture(`
import { identity } from 'external';
identity((a: number, b: boolean, c: string, d: number) => a);
`);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'identity'), 4);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'identity'), 1);
});

test('only required parameters are excluded from checks', () => {
  const { metrics } = fixture(`
import { optional } from 'external';
optional((a: number, b?: boolean) => a);
`);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'optional'), 1);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'optional'), 1);
});

test('a boolean annotation is not exempt when the external parameter is not boolean', () => {
  const { metrics } = fixture(`
import { numeric } from 'external';
numeric((a: boolean) => a);
`);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'numeric'), 1);
});

test('tsconfig path aliases and local re-exports resolve to the external contract', () => {
  const source = `
import { use } from '@local/barrel';
use((a: number, b: boolean, c: string, d: number) => a);
`;
  const { repo } = fixture(source);
  write(repo, 'tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@local/*': ['src/*'] } } }));
  write(repo, 'src/barrel.ts', `export { external as use } from 'external';\n`);
  const contracts = new CallbackContracts(repo, ['src/a.ts', 'src/barrel.ts']);
  const metrics = analyzeSource({ file: 'src/a.ts', text: source, config: loadDefaults(), contracts });
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'use'), 0);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'use'), 0);
});

test('solution-style tsconfig with an empty files list still checks inspected files', () => {
  const source = `
import { external } from 'external';
external((a: number, b: boolean, c: string, d: number) => a);
`;
  const { repo } = fixture(source);
  write(repo, 'tsconfig.json', JSON.stringify({ files: [] }));
  const contracts = new CallbackContracts(repo, ['src/a.ts']);
  const metrics = analyzeSource({ file: 'src/a.ts', text: source, config: loadDefaults(), contracts });
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'external'), 0);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'external'), 0);
});

test('local APIs and functions also called directly, including through aliases in another file, remain checked', () => {
  const { metrics } = fixture(`
import { external } from 'external';
function local(cb: (a: number, b: boolean, c: string, d: number) => unknown) {}
local((a: number, b: boolean, c: string, d: number) => a);
export function callback(a: number, b: boolean, c: string, d: number) { return a; }
const alias = callback;
external(alias);
`, `import { callback as invoke } from './a';\ninvoke(1, true, '', 2);\n`);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'local'), 4);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'local#2'), 4);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'local#2'), 1);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'callback'), 4);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'callback'), 1);
});

test('functions invoked through call or bound aliases are still checked', () => {
  const { metrics } = fixture(`
import { external } from 'external';
function callback(a: number, b: boolean, c: string, d: number) { return a; }
external(callback);
callback.call(undefined, 1, true, '', 2);
function boundCallback(a: number, b: boolean, c: string, d: number) { return a; }
external(boundCallback);
const bound = boundCallback.bind(undefined);
bound(1, true, '', 2);
`);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'callback'), 4);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'callback'), 1);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'boundCallback'), 4);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'boundCallback'), 1);
});

test('direct calls using a different project tsconfig are still checked', () => {
  const source = `
import { external } from 'external';
export function callback(a: number, b: boolean, c: string, d: number) { return a; }
external(callback);
`;
  const { repo } = fixture(source);
  write(repo, 'src/consumer/tsconfig.json', JSON.stringify({
    compilerOptions: { baseUrl: '../..', paths: { '@app/*': ['src/*'] } },
  }));
  write(repo, 'src/consumer/use.ts', `import { callback } from '@app/a';\ncallback(1, true, '', 2);\n`);
  const contracts = new CallbackContracts(repo, ['src/a.ts', 'src/consumer/use.ts']);
  const metrics = analyzeSource({ file: 'src/a.ts', text: source, config: loadDefaults(), contracts });
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'callback'), 4);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'callback'), 1);
});

test('external callback uses in a different project tsconfig are recognized', () => {
  const source = `export function callback(a: number, b: boolean, c: string, d: number) { return a; }\n`;
  const { repo } = fixture(source);
  write(repo, 'src/consumer/tsconfig.json', JSON.stringify({
    compilerOptions: { baseUrl: '../..', paths: { '@app/*': ['src/*'] } },
  }));
  write(repo, 'src/consumer/use.ts', `
import { callback } from '@app/a';
import { external } from 'external';
external(callback);
`);
  const contracts = new CallbackContracts(repo, ['src/a.ts', 'src/consumer/use.ts']);
  const metrics = analyzeSource({ file: 'src/a.ts', text: source, config: loadDefaults(), contracts });
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'callback'), 0);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'callback'), 0);
});

test('unresolved contracts are reported without suppressing signature violations', () => {
  const { repo, metrics } = fixture(`
import { missing } from 'missing-library';
missing((a: number, b: boolean, c: string, d: number) => a);
`);
  assert.equal(valueOf(metrics, 'CALLBACK_CONTRACT_UNRESOLVED', 'missing'), 1);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'missing'), 4);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'missing'), 1);
  const run = runCli(repo, ['--strict', '--format', 'json']);
  assert.equal(run.status, 1);
  const output = JSON.parse(run.stdout) as { violations: Array<{ rule: string; target: string; after: number; limit: number }> };
  assert.ok(output.violations.some((violation) => violation.rule === 'CALLBACK_CONTRACT_UNRESOLVED' &&
    violation.target === 'src/a.ts :: missing' && violation.after === 1 && violation.limit === 0));
});

test('untyped external callback slots are explicitly unresolved', () => {
  const { metrics } = fixture(`
import { untyped } from 'external';
untyped((a: number, b: boolean, c: string, d: number) => a);
`);
  assert.equal(valueOf(metrics, 'CALLBACK_CONTRACT_UNRESOLVED', 'untyped'), 1);
  assert.equal(valueOf(metrics, 'TOO_MANY_PARAMETERS', 'untyped'), 4);
  assert.equal(valueOf(metrics, 'BOOLEAN_FLAG_PARAMETER', 'untyped'), 1);
});

test('HEAD ratchet resolves external contracts using installed dependencies', () => {
  const source = `
import { external } from 'external';
export function callback(a: number, b: boolean, c: string, d: number) { return a; }
external(callback);
`;
  const { repo } = fixture(source);
  write(repo, '.gitignore', 'node_modules/\n');
  write(repo, 'node_modules/external/base.json', JSON.stringify({ compilerOptions: { strict: true } }));
  write(repo, 'tsconfig.json', JSON.stringify({ extends: 'external/base.json' }));
  commitAll(repo);
  assert.equal(git(repo, 'ls-files', 'node_modules'), '');
  write(repo, 'src/a.ts', `${source}\ncallback(1, true, '', 2);\n`);
  const run = runCli(repo, []);
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /TOO_MANY_PARAMETERS/);
  assert.match(run.stderr, /BOOLEAN_FLAG_PARAMETER/);
});
