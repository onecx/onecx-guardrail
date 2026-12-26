import * as ts from 'typescript';
import { FunctionNode } from './functions';

const SUITES = new Set(['describe', 'fdescribe', 'xdescribe', 'suite']);
/** Jest, Vitest and Mocha chains; an unknown member (e.g. `suite.add` of a benchmark) is not a suite call. */
const MODIFIERS = new Set(['only', 'skip', 'todo', 'each', 'for', 'concurrent', 'sequential', 'shuffle', 'skipIf', 'runIf']);

/** Follows `describe.skip.each(table)` or a tagged `describe.each` table back to its root identifier. */
function isSuiteCallee(callee: ts.Expression): boolean {
  if (ts.isIdentifier(callee)) return SUITES.has(callee.text);
  if (ts.isCallExpression(callee)) return isSuiteCallee(callee.expression);
  if (ts.isTaggedTemplateExpression(callee)) return isSuiteCallee(callee.tag);
  return ts.isPropertyAccessExpression(callee) && MODIFIERS.has(callee.name.text) && isSuiteCallee(callee.expression);
}

/** The callback follows the title; a first argument is a table or a `skipIf` condition. */
export function isSuiteCallback(node: FunctionNode): boolean {
  const call = node.parent;
  return ts.isCallExpression(call) && call.arguments.findIndex((argument) => argument === node) > 0 && isSuiteCallee(call.expression);
}
