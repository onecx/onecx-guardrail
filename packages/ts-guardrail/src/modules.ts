import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

/** Reads a repository-relative file; undefined when it does not exist or lies outside the root. */
export type ModuleReader = (file: string) => string | undefined;

export interface LocalModule {
  file: string;
  sf: ts.SourceFile;
}

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

export const NO_MODULES: ModuleReader = () => undefined;

const readers = new Map<string, ModuleReader>();

/** One reader per directory, so parsed modules are shared by all files of a run. */
export function directoryReader(root: string): ModuleReader {
  const known = readers.get(root);
  if (known) return known;
  const reader: ModuleReader = (file) => {
    if (file.startsWith('../') || path.posix.isAbsolute(file)) return undefined;
    const full = path.join(root, file);
    return fs.existsSync(full) && fs.statSync(full).isFile() ? fs.readFileSync(full, 'utf8') : undefined;
  };
  readers.set(root, reader);
  return reader;
}

export function isRelative(specifier: string): boolean {
  return specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../');
}

/** Repository-relative path a relative specifier points to, before extension resolution. */
export function relativeBase(from: string, specifier: string): string {
  return path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
}

function candidates(base: string): string[] {
  const stem = base.replace(/\.[cm]?js$/, '');
  return [base, ...EXTENSIONS.map((ext) => stem + ext), ...EXTENSIONS.map((ext) => `${base}/index${ext}`)];
}

const parsed = new WeakMap<ModuleReader, Map<string, LocalModule | undefined>>();

function parseFirst(base: string, read: ModuleReader): LocalModule | undefined {
  for (const file of candidates(base)) {
    const text = read(file);
    if (text !== undefined) return { file, sf: ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) };
  }
  return undefined;
}

/** Loads the local module behind a relative specifier, resolved like a bundler would; cached per reader. */
export function loadModule(from: string, specifier: string, read: ModuleReader): LocalModule | undefined {
  if (!isRelative(specifier)) return undefined;
  const base = relativeBase(from, specifier);
  const cache = parsed.get(read) ?? new Map<string, LocalModule | undefined>();
  parsed.set(read, cache);
  if (!cache.has(base)) cache.set(base, parseFirst(base, read));
  return cache.get(base);
}

export function specifierText(node: ts.Expression | undefined): string | undefined {
  return node && ts.isStringLiteral(node) ? node.text : undefined;
}

/**
 * A module made only of imports and exports (`export ... from`, or `import` + `export { ... }`):
 * it adds no code, only indirection.
 */
export function isPassThrough(sf: ts.SourceFile): boolean {
  const forwarding = sf.statements.every((s) => ts.isImportDeclaration(s) || ts.isExportDeclaration(s));
  return forwarding && sf.statements.some(ts.isExportDeclaration);
}
