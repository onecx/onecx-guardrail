import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyze, commitAll, createRepo, runCli, write } from './helpers';

/** `count` statement lines. */
const lines = (count: number): string => Array.from({ length: count }, (_, i) => `  const v${i} = ${i};`).join('\n');

const suite = (head: string, body = lines(60)): string => `${head} () => {\n${body}\n});\n`;

/** Symbols that are over the function length limit. */
function tooLong(text: string, file = 'src/a.spec.ts'): string[] {
  return analyze(text, undefined, file)
    .filter((m) => m.rule === 'FUNCTION_TOO_LONG' && m.value > m.limit)
    .map((m) => m.symbol);
}

test('suite callbacks in test files have no function length limit', () => {
  for (const head of [
    "describe('s',",
    "fdescribe('s',",
    "xdescribe('s',",
    "suite('s',",
    "describe.only('s',",
    "describe.skip('s',",
    "describe.concurrent.skip('s',",
    "describe.sequential('s',",
    "describe.shuffle('s',",
    "suite.only('s',",
    "describe.each([1, 2])('s %s',",
    "describe.only.each([1])('s %s',",
    "describe.for([1])('s %s',",
    'describe.each`\n  a | b\n  ${1} | ${2}\n`(\'s\',',
    "describe.skipIf(true)('s',",
    "describe.runIf(true)('s',",
    'describe(Service.name,',
  ]) {
    assert.deepEqual(tooLong(suite(head)), [], head);
  }
  assert.deepEqual(tooLong(`describe('s', function () {\n${lines(60)}\n});\n`), []);
  assert.deepEqual(tooLong(`describe('s', { timeout: 1 }, () => {\n${lines(60)}\n});\n`), []);
});

test('tests, hooks and helpers inside a suite are still measured', () => {
  const body = [
    `it('a', () => {\n${lines(60)}\n});`,
    `test('b', () => {\n${lines(60)}\n});`,
    `beforeEach(() => {\n${lines(60)}\n});`,
    `function helper(): void {\n${lines(60)}\n}`,
  ].join('\n');
  assert.deepEqual(tooLong(suite("describe('s',", body)), [
    'describe("s").it("a")',
    'describe("s").test("b")',
    'describe("s").beforeEach',
    'describe("s").helper',
  ]);
});

test('calls that only resemble a suite are still measured', () => {
  for (const head of ["it('s',", "bench.describe('s',", "suite.add('s',", "it.each([1])('s',"]) {
    assert.equal(tooLong(suite(head)).length, 1, head);
  }
  const predicate = `describe.skipIf(() => {\n${lines(60)}\n  return true;\n})('s', () => {});\n`;
  assert.equal(tooLong(predicate).length, 1);
  assert.deepEqual(tooLong(`export function describe(): void {\n${lines(60)}\n}\n`), ['describe']);
});

test('a suite callback in a production file is still measured', () => {
  assert.deepEqual(tooLong(suite("describe('s',"), 'src/a.ts'), ['describe("s")']);
});

test('other metrics of a suite callback are unchanged', () => {
  const body = Array.from({ length: 11 }, (_, i) => `  if (flags[${i}]) { it('a', () => {}); }`).join('\n');
  const metrics = analyze(suite("describe('s',", body), undefined, 'src/a.spec.ts');
  assert.equal(metrics.find((m) => m.rule === 'CYCLOMATIC_COMPLEXITY' && m.symbol === 'describe("s")')?.value, 12);
});

test('a growing suite passes the ratchet, a growing test in it does not', () => {
  const repo = createRepo();
  const file = (suiteLines: number, testLines: number): string =>
    suite("describe('s',", `${lines(suiteLines)}\nit('a', () => {\n${lines(testLines)}\n});`);
  write(repo, 'src/a.spec.ts', file(60, 55));
  commitAll(repo);
  write(repo, 'src/a.spec.ts', file(70, 55));
  assert.equal(runCli(repo, []).status, 0);
  write(repo, 'src/a.spec.ts', file(70, 56));
  const run = runCli(repo, []);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /describe\("s"\)\.it\("a"\)\n {3}- Metric: 57 -> 58/);
  assert.equal(run.stderr.match(/VIOLATION: FUNCTION_TOO_LONG/g)?.length, 1);
});
