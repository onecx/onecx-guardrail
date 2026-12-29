import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { analyzeSource } from './analyze';
import { Baseline, baselineMetricsFor } from './baseline';
import { cycleKey } from './cycles';
import { CallbackContracts } from './contracts';
import { isInspectable, isLanguageFile } from './files';
import { functionRefs } from './function-refs';
import { extractHead, listChangedFiles, listUntracked } from './git';
import { clonesOf, cyclesOf } from './graph';
import { directoryReader } from './modules';
import { metricMap } from './ratchet';
import { GuardrailConfig } from './types';

export type MetricValues = Map<string, number>;
export type ContractSymbols = ReadonlyMap<string, ReadonlySet<string>>;

/** The previous state that the ratchet compares against (HEAD, baseline, or nothing). */
export interface BeforeSource {
  /**
   * Metric values of files, without those that are new. Callback contracts are only resolved for the
   * given symbols of a file; the caller must not compare signature values of other functions.
   */
  metricsFor(contractSymbols: ContractSymbols): Map<string, MetricValues>;
  /** Whether the previous state has exactly this file. */
  isUnchanged(file: string): boolean;
  /** Whether nothing at all differs from the previous state. */
  isIdentical(): boolean;
  cycleKeys(): Promise<Set<string>>;
  cloneKeys(): Promise<Set<string>>;
  close(): void;
}

/** Strict mode and repositories without HEAD: nothing existed before, all limits are hard. */
export class HardBefore implements BeforeSource {
  metricsFor(): Map<string, MetricValues> {
    return new Map();
  }
  isUnchanged(): boolean {
    return false;
  }
  isIdentical(): boolean {
    return false;
  }
  async cycleKeys(): Promise<Set<string>> {
    return new Set();
  }
  async cloneKeys(): Promise<Set<string>> {
    return new Set();
  }
  close(): void {}
}

export class BaselineBefore implements BeforeSource {
  constructor(private readonly baseline: Baseline) {}

  metricsFor(contractSymbols: ContractSymbols): Map<string, MetricValues> {
    const values = new Map<string, MetricValues>();
    for (const file of contractSymbols.keys()) {
      const known = baselineMetricsFor(this.baseline, file);
      if (known) values.set(file, known);
    }
    return values;
  }
  isUnchanged(): boolean {
    return false;
  }
  isIdentical(): boolean {
    return false;
  }
  async cycleKeys(): Promise<Set<string>> {
    return new Set(this.baseline.cycles);
  }
  async cloneKeys(): Promise<Set<string>> {
    return new Set(this.baseline.clones);
  }
  close(): void {}
}

export interface HeadContext {
  root: string;
  config: GuardrailConfig;
  /** Contracts of the working tree, whose installed dependencies are used for HEAD too. */
  contracts: CallbackContracts;
}

/** HEAD extracted into an isolated os.tmpdir() directory, removed by close(). */
export class HeadBefore implements BeforeSource {
  /** The temporary directory itself; close() removes it. */
  private dir: string | undefined;
  /** The directory inside it that corresponds to ctx.root, with the repository layout kept. */
  private extracted: string | undefined;
  private contracts: CallbackContracts | undefined;
  private changed: Set<string> | undefined;

  constructor(private readonly ctx: HeadContext) {}

  private directory(): string {
    if (!this.dir) {
      this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecx-guardrail-'));
      this.extracted = extractHead(this.ctx.root, this.dir);
    }
    return this.extracted!;
  }

  private files(): string[] {
    const dir = this.directory();
    return fs
      .readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .map((entry) => entry.split(path.sep).join('/'))
      .filter((file) => isInspectable(file, this.ctx.config) && fs.statSync(path.join(dir, file)).isFile());
  }

  private changes(): Set<string> {
    this.changed ??= new Set([...listChangedFiles(this.ctx.root), ...listUntracked(this.ctx.root)]);
    return this.changed;
  }

  isUnchanged(file: string): boolean {
    return !this.changes().has(file);
  }

  isIdentical(): boolean {
    return this.changes().size === 0;
  }

  private callbackContracts(): CallbackContracts {
    if (!this.contracts) {
      const files = fs.readdirSync(this.directory(), { recursive: true, encoding: 'utf8' })
        .map((entry) => entry.split(path.sep).join('/')).filter(isLanguageFile);
      this.contracts = new CallbackContracts(this.directory(), files, this.ctx.contracts.dependencies);
    }
    return this.contracts;
  }

  metricsFor(contractSymbols: ContractSymbols): Map<string, MetricValues> {
    const values = new Map<string, MetricValues>();
    if (contractSymbols.size === 0) return values;
    const readModule = directoryReader(this.directory());
    const contracts = this.callbackContracts();
    contracts.resolve(functionRefs(contractSymbols.keys(), readModule, ({ symbol }, file) => contractSymbols.get(file)?.has(symbol) ?? false));
    for (const [file, contractScope] of contractSymbols) {
      const text = readModule(file);
      if (text === undefined) continue;
      values.set(file, metricMap(analyzeSource({ file, text, config: this.ctx.config, readModule, contracts, contractScope })));
    }
    return values;
  }

  async cycleKeys(): Promise<Set<string>> {
    const cycles = await cyclesOf({ root: this.directory(), files: this.files(), config: this.ctx.config });
    return new Set(cycles.map(cycleKey));
  }

  async cloneKeys(): Promise<Set<string>> {
    const clones = await clonesOf({ root: this.directory(), files: this.files(), config: this.ctx.config });
    return new Set(clones.map((clone) => clone.key));
  }

  close(): void {
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
    this.dir = undefined;
  }
}

/** A pure move keeps its history: values of the old path count as the "before" of the new path. */
export class RenameAwareBefore implements BeforeSource {
  constructor(
    private readonly inner: BeforeSource,
    private readonly renames: Map<string, string>,
  ) {}

  isUnchanged(file: string): boolean {
    return this.inner.isUnchanged(file);
  }

  isIdentical(): boolean {
    return this.inner.isIdentical();
  }

  metricsFor(contractSymbols: ContractSymbols): Map<string, MetricValues> {
    const oldNames = new Map([...contractSymbols].map(([file, symbols]) => [this.renames.get(file) ?? file, symbols]));
    const previous = this.inner.metricsFor(oldNames);
    const values = new Map<string, MetricValues>();
    for (const file of contractSymbols.keys()) {
      const old = this.renames.get(file) ?? file;
      const metrics = previous.get(old);
      if (metrics) values.set(file, new Map([...metrics].map(([key, value]) => [key.replace(`|${old}|`, `|${file}|`), value])));
    }
    return values;
  }

  async cycleKeys(): Promise<Set<string>> {
    const keys = await this.inner.cycleKeys();
    const moved = new Map([...this.renames].map(([next, old]) => [old, next]));
    const renamed = [...keys].map((key) =>
      key
        .split('|')
        .map((member) => moved.get(member) ?? member)
        .sort()
        .join('|'),
    );
    return new Set([...keys, ...renamed]);
  }

  cloneKeys(): Promise<Set<string>> {
    return this.inner.cloneKeys();
  }

  close(): void {
    this.inner.close();
  }
}
