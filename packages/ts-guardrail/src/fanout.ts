import * as ts from 'typescript';
import { isPassThrough, isRelative, loadModule, LocalModule, ModuleReader, relativeBase, specifierText } from './modules';

interface Scope {
  read: ModuleReader;
  seen: ReadonlySet<string>;
}

interface Request {
  from: string;
  specifier: string;
  /** Imported export names; undefined = the whole module (namespace, side effect, require). */
  names?: string[];
}

function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const named = clause.namedBindings;
  if (clause.name || !named || !ts.isNamedImports(named)) return false;
  return named.elements.length > 0 && named.elements.every((element) => element.isTypeOnly);
}

function importedNames(node: ts.ImportDeclaration): string[] | undefined {
  const clause = node.importClause;
  const bindings = clause?.namedBindings;
  if (!clause || (bindings && ts.isNamespaceImport(bindings))) return undefined;
  const named = bindings ? bindings.elements.filter((element) => !element.isTypeOnly) : [];
  const names = named.map((element) => (element.propertyName ?? element.name).text);
  const all = clause.name ? ['default', ...names] : names;
  return all.length > 0 ? all : undefined;
}

function requestOf(statement: ts.Statement, from: string): Request | undefined {
  if (ts.isImportDeclaration(statement) && !isTypeOnlyImport(statement)) {
    const specifier = specifierText(statement.moduleSpecifier);
    return specifier === undefined ? undefined : { from, specifier, names: importedNames(statement) };
  }
  if (ts.isImportEqualsDeclaration(statement) && !statement.isTypeOnly) {
    const ref = statement.moduleReference;
    const specifier = ts.isExternalModuleReference(ref) ? specifierText(ref.expression) : undefined;
    return specifier === undefined ? undefined : { from, specifier };
  }
  return undefined;
}

function exportsOf(mod: LocalModule): ts.ExportDeclaration[] {
  return mod.sf.statements.filter(ts.isExportDeclaration);
}

function hasExportModifier(statement: ts.Statement): boolean {
  return ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

function declaredNames(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : []));
  }
  const name = (statement as ts.Statement & { name?: ts.Node }).name;
  return name && ts.isIdentifier(name) ? [name.text] : [];
}

function declaresExport(sf: ts.SourceFile, name: string): boolean {
  return sf.statements.some((statement) => {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      return !statement.moduleSpecifier && !!clause && ts.isNamedExports(clause) && clause.elements.some((e) => e.name.text === name);
    }
    return hasExportModifier(statement) && declaredNames(statement).includes(name);
  });
}

function starProvides(request: Request, name: string, scope: Scope): boolean {
  const mod = loadModule(request.from, request.specifier, scope.read);
  if (!mod || scope.seen.has(mod.file)) return false;
  if (!isPassThrough(mod.sf)) return declaresExport(mod.sf, name);
  const inner = { read: scope.read, seen: new Set([...scope.seen, mod.file]) };
  return exportsOf(mod).some((decl) => providesName(decl, { from: mod.file, name }, inner));
}

function providesName(decl: ts.ExportDeclaration, lookup: { from: string; name: string }, scope: Scope): boolean {
  const { from, name } = lookup;
  const clause = decl.exportClause;
  if (clause && ts.isNamedExports(clause)) return clause.elements.some((e) => e.name.text === name);
  if (clause) return clause.name.text === name;
  return name !== 'default' && starProvides({ from, specifier: specifierText(decl.moduleSpecifier) ?? '' }, name, scope);
}

interface Binding {
  names?: string[];
  typeOnly: boolean;
}

function namedBinding(bindings: ts.NamedImportBindings | undefined, local: string): Binding | undefined {
  if (!bindings) return undefined;
  if (ts.isNamespaceImport(bindings)) return bindings.name.text === local ? { typeOnly: false } : undefined;
  const element = bindings.elements.find((e) => e.name.text === local);
  return element ? { names: [(element.propertyName ?? element.name).text], typeOnly: element.isTypeOnly } : undefined;
}

function bindingOf(clause: ts.ImportClause | undefined, local: string): Binding | undefined {
  if (!clause) return undefined;
  const found = clause.name?.text === local ? { names: ['default'], typeOnly: false } : namedBinding(clause.namedBindings, local);
  return found && { ...found, typeOnly: found.typeOnly || clause.isTypeOnly };
}

/** Where a local `import` binding comes from; null when it is type-only, undefined when not imported. */
function importOf(sf: ts.SourceFile, local: string, from: string): Request | null | undefined {
  for (const node of sf.statements.filter(ts.isImportDeclaration)) {
    const binding = bindingOf(node.importClause, local);
    if (binding) return binding.typeOnly ? null : { from, specifier: specifierText(node.moduleSpecifier) ?? '', names: binding.names };
  }
  return undefined;
}

function namedElement(clause: ts.NamedExportBindings | undefined, name: string): ts.ExportSpecifier | undefined {
  return clause && ts.isNamedExports(clause) ? clause.elements.find((e) => e.name.text === name) : undefined;
}

/** Request that the barrel forwards `name` to, null when the export is type-only, undefined when unknown. */
function forward(decl: ts.ExportDeclaration, mod: LocalModule, name: string): Request | null | undefined {
  const element = namedElement(decl.exportClause, name);
  if (decl.isTypeOnly || element?.isTypeOnly) return null;
  const original = element ? (element.propertyName ?? element.name).text : name;
  if (!decl.moduleSpecifier) return importOf(mod.sf, original, mod.file);
  const names = element || !decl.exportClause ? [original] : undefined;
  return { from: mod.file, specifier: specifierText(decl.moduleSpecifier) ?? '', names };
}

function resolveName(mod: LocalModule, name: string, scope: Scope): string[] {
  const decl = exportsOf(mod).find((candidate) => providesName(candidate, { from: mod.file, name }, scope));
  const next = decl ? forward(decl, mod, name) : undefined;
  if (next === undefined) return [mod.file];
  return next ? targets(next, scope) : [];
}

function wholeModule(mod: LocalModule, scope: Scope): string[] {
  return exportsOf(mod)
    .filter((decl) => !decl.isTypeOnly)
    .flatMap((decl) => {
      const clause = decl.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        return clause.elements.filter((e) => !e.isTypeOnly).flatMap((e) => resolveName(mod, e.name.text, scope));
      }
      return targets({ from: mod.file, specifier: specifierText(decl.moduleSpecifier) ?? '' }, scope);
    });
}

/** Modules a request really depends on: pass-through modules are replaced by what they forward. */
function targets(request: Request, scope: Scope): string[] {
  const mod = loadModule(request.from, request.specifier, scope.read);
  if (!mod) return [isRelative(request.specifier) ? relativeBase(request.from, request.specifier) : request.specifier];
  if (!isPassThrough(mod.sf) || scope.seen.has(mod.file)) return [mod.file];
  const inner = { read: scope.read, seen: new Set([...scope.seen, mod.file]) };
  return request.names ? request.names.flatMap((name) => resolveName(mod, name, inner)) : wholeModule(mod, inner);
}

/**
 * Number of distinct modules a file depends on at runtime. Type-only imports do not count, and
 * local modules that only re-export (barrels) are looked through, so they cannot hide coupling.
 */
export function fanOut(sf: ts.SourceFile, read: ModuleReader, file = sf.fileName): number {
  const modules = new Set<string>();
  for (const statement of sf.statements) {
    const request = requestOf(statement, file);
    if (request) for (const target of targets(request, { read, seen: new Set() })) modules.add(target);
  }
  return modules.size;
}
