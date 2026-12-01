import * as ts from 'typescript';
import { specifierText } from './modules';

type Usage = 'type' | 'value';

function isDecorated(node: ts.Node | undefined): boolean {
  return !!node && ts.canHaveDecorators(node) && (ts.getDecorators(node) ?? []).length > 0;
}

/** Decorated members (and constructors of decorated classes) emit their types as runtime metadata. */
function emitsMetadata(typeNode: ts.Node): boolean {
  for (let node: ts.Node | undefined = typeNode; node && !ts.isBlock(node); node = node.parent) {
    if (ts.isParameter(node)) return isDecorated(node) || isDecorated(node.parent) || (ts.isConstructorDeclaration(node.parent) && isDecorated(node.parent.parent));
    if (ts.isPropertyDeclaration(node) || ts.isMethodDeclaration(node) || ts.isAccessor(node)) return isDecorated(node);
  }
  return false;
}

function isClassExtends(node: ts.Node): boolean {
  const clause = node.parent;
  return ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(clause) && clause.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(clause.parent);
}

/** `f<T>` outside a heritage clause is an instantiation expression, i.e. a value. */
function isValueWithTypeArguments(node: ts.Node): boolean {
  return ts.isExpressionWithTypeArguments(node) && (!ts.isHeritageClause(node.parent) || isClassExtends(node));
}

function usageOf(id: ts.Identifier): Usage {
  for (let node: ts.Node = id.parent; !ts.isSourceFile(node); node = node.parent) {
    if (isValueWithTypeArguments(node)) return 'value';
    if (ts.isTypeNode(node)) return emitsMetadata(node) ? 'value' : 'type';
  }
  return 'value';
}

/** Identifiers that name a member or declaration rather than referencing an imported binding. */
function isMemberName(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isExportSpecifier(parent)) return false;
  if (ts.isQualifiedName(parent)) return parent.right === id;
  return (parent as ts.Node & { name?: ts.Node }).name === id;
}

function collectUsages(sf: ts.SourceFile): Map<string, Set<Usage>> {
  const usages = new Map<string, Set<Usage>>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node) && !isMemberName(node)) {
      usages.set(node.text, (usages.get(node.text) ?? new Set<Usage>()).add(usageOf(node)));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return usages;
}

function localNames(node: ts.ImportDeclaration): string[] | undefined {
  const clause = node.importClause;
  const bindings = clause?.namedBindings;
  if (!clause || clause.isTypeOnly || (bindings && ts.isNamespaceImport(bindings))) return undefined;
  const named = bindings ? bindings.elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text) : [];
  if (clause.name && bindings) return undefined;
  return clause.name ? [clause.name.text] : named.length > 0 ? named : undefined;
}

/**
 * Specifiers of imports whose bindings are used only in type positions, so the whole import can
 * become `import type` and drop out of the fan-out.
 */
export function typeOnlyCandidates(sf: ts.SourceFile): string[] {
  const usages = collectUsages(sf);
  const onlyTypes = (name: string): boolean => {
    const used = usages.get(name);
    return !!used && used.size === 1 && used.has('type');
  };
  return sf.statements.filter(ts.isImportDeclaration).flatMap((node) => {
    const names = localNames(node);
    const specifier = specifierText(node.moduleSpecifier);
    return names && specifier !== undefined && names.every(onlyTypes) ? [specifier] : [];
  });
}
