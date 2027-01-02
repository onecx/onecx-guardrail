import * as ts from 'typescript';
import { fanOut } from './fanout';
import { CallbackContracts } from './contracts';
import { parse } from './function-refs';
import { collectFunctions, FoundFunction, functionName } from './functions';
import { fanOutLimit, isTestFile } from './files';
import { LintedFunction, LintResult, lintSource } from './lint';
import { FunctionMetrics, measureFunction } from './metrics';
import { ModuleReader, NO_MODULES } from './modules';
import { ContractScope, SignatureContext, SignatureValues, signatureValues } from './signature';
import { isSuiteCallback } from './suites';
import { typeOnlyCandidates } from './typeonly';
import { GuardrailConfig, Metric, RuleCode } from './types';

export interface AnalyzeInput {
  file: string;
  text: string;
  config: GuardrailConfig;
  /** Reads sibling modules so that re-export-only modules can be looked through; none by default. */
  readModule?: ModuleReader;
  contracts?: CallbackContracts;
  /** 'all' by default. */
  contractScope?: ContractScope;
}

interface FunctionContext extends SignatureContext {
  linted: LintResult;
  config: GuardrailConfig;
  isTest: boolean;
}

function metric(rule: RuleCode, target: { file: string; symbol: string }, measure: { value: number; limit: number }): Metric {
  return { rule, file: target.file, symbol: target.symbol, value: measure.value, limit: measure.limit };
}

function fanOutMetric(sf: ts.SourceFile, input: { file: string; limit: number; read: ModuleReader }): Metric {
  const result = metric('FAN_OUT_TOO_HIGH', { file: input.file, symbol: '-' }, { value: fanOut(sf, input.read, input.file), limit: input.limit });
  const typeOnly = typeOnlyCandidates(sf);
  if (typeOnly.length === 0) return result;
  return { ...result, hint: `Used only as types; change to \`import type\` so they are not counted: ${typeOnly.map((s) => `'${s}'`).join(', ')}` };
}

function valuesOf(found: FoundFunction, ctx: FunctionContext, signature: SignatureValues): Array<[RuleCode, number, number]> {
  const t = ctx.config.thresholds;
  const m: FunctionMetrics = measureFunction(found.node, functionName(found.node));
  const linted = ctx.linted.byFunction.get(found) as LintedFunction;
  return [
    ['FUNCTION_TOO_LONG', linted.lines, ctx.isTest ? t.maxTestFunctionLines : t.maxFunctionLines],
    ['CYCLOMATIC_COMPLEXITY', m.cyclomatic, t.maxCyclomatic],
    ['COGNITIVE_COMPLEXITY', linted.cognitive, t.maxCognitive],
    ['NESTING_TOO_DEEP', linted.depth, t.maxNesting],
    ['SWITCH_TOO_MANY_CASES', m.switchCases, t.maxSwitchCases],
    ['TOO_MANY_PARAMETERS', signature.parameters, t.maxParameters],
    ['BOOLEAN_FLAG_PARAMETER', signature.booleanFlags, 0],
  ];
}

function functionMetrics(found: FoundFunction, ctx: FunctionContext): Metric[] {
  const target = { file: ctx.file, symbol: found.symbol };
  const signature = signatureValues(found, ctx);
  // A test suite is a container: its length is that of its tests, which are measured on their own.
  const container = ctx.isTest && isSuiteCallback(found.node);
  const result = valuesOf(found, ctx, signature)
    .filter(([rule]) => !(container && rule === 'FUNCTION_TOO_LONG'))
    .map(([rule, value, limit]) => metric(rule, target, { value, limit }));
  if (signature.unresolved) {
    result.push({ ...metric('CALLBACK_CONTRACT_UNRESOLVED', target, { value: 1, limit: 0 }),
      hint: 'Resolve the callback API and its parameter types; signature checks remain enabled.' });
  }
  return result;
}

export function analyzeSource(input: AnalyzeInput): Metric[] {
  const sf = parse(input.file, input.text);
  const functions = collectFunctions(sf);
  const linted = lintSource({ file: input.file, text: input.text, sf, functions });
  const t = input.config.thresholds;
  const target = { file: input.file, symbol: '-' };
  const result = [
    metric('FILE_TOO_LONG', target, { value: linted.fileLines, limit: t.maxFileLines }),
    fanOutMetric(sf, { file: input.file, limit: fanOutLimit(input.file, input.config), read: input.readModule ?? NO_MODULES }),
  ];
  const isTest = isTestFile(input.file, input.config);
  const ctx: FunctionContext = {
    file: input.file, linted, config: input.config, isTest, thresholds: t,
    contracts: input.contracts, contractScope: input.contractScope ?? 'all',
  };
  for (const found of functions) result.push(...functionMetrics(found, ctx));
  return result;
}
