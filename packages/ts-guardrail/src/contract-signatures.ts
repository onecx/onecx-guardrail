import * as ts from 'typescript';

export type Invocation = ts.CallExpression | ts.NewExpression;
export type Usage = { call: Invocation; argument: ts.Expression; contextual?: ts.Type } | 'direct';

export interface Contract {
  required: number;
  booleanParameters: ReadonlySet<number>;
  unresolved: boolean;
}

interface Parameters {
  count: number;
  booleans: Set<number>;
}

type Resolution = { kind: 'local' } | { kind: 'unresolved' } | { kind: 'external'; parameters: Parameters };

function booleanType(type: ts.Type): boolean {
  const parts = type.isUnion() ? type.types : [type];
  return parts.some((part) => (part.flags & ts.TypeFlags.BooleanLike) !== 0) &&
    parts.every((part) => (part.flags & (ts.TypeFlags.BooleanLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null)) !== 0);
}

function unresolvedType(type: ts.Type): boolean {
  return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable)) !== 0;
}

function optional(parameter: ts.Symbol): boolean {
  const declaration = parameter.valueDeclaration;
  return Boolean((parameter.flags & ts.SymbolFlags.Optional) ||
    (declaration && ts.isParameter(declaration) && (declaration.questionToken || declaration.initializer)));
}

function intersect(current: Set<number> | undefined, next: Set<number>): Set<number> {
  return current ? new Set([...current].filter((index) => next.has(index))) : next;
}

class SignatureParameters {
  constructor(private readonly checker: ts.TypeChecker) {}

  private tupleTypes(type: ts.Type): ts.Type[] {
    if (!this.checker.isTupleType(type)) return [];
    const tuple = type as ts.TypeReference;
    const flags = (tuple.target as ts.TupleType).elementFlags;
    const optionalIndex = flags.findIndex((flag) => !(flag & ts.ElementFlags.Required));
    const elements = this.checker.getTypeArguments(tuple);
    return optionalIndex < 0 ? [...elements] : elements.slice(0, optionalIndex);
  }

  private types(parameter: ts.Symbol, argument: ts.Expression): ts.Type[] | undefined {
    const type = this.checker.getTypeOfSymbolAtLocation(parameter, argument);
    if (unresolvedType(type)) return undefined;
    const declaration = parameter.valueDeclaration;
    if (declaration && ts.isParameter(declaration) && declaration.dotDotDotToken) return this.tupleTypes(type);
    return [type];
  }

  measure(signature: ts.Signature, argument: ts.Expression): Parameters | undefined {
    const types: ts.Type[] = [];
    for (const parameter of signature.getParameters()) {
      if (optional(parameter)) break;
      const next = this.types(parameter, argument);
      if (!next || next.some(unresolvedType)) return undefined;
      types.push(...next);
    }
    return { count: types.length, booleans: new Set(types.flatMap((type, index) => booleanType(type) ? [index] : [])) };
  }
}

export class ContractResolver {
  private readonly checker: ts.TypeChecker;
  private readonly parameters: SignatureParameters;

  constructor(private readonly program: ts.Program) {
    this.checker = program.getTypeChecker();
    this.parameters = new SignatureParameters(this.checker);
  }

  private external(declaration: ts.SignatureDeclaration): boolean {
    const sf = declaration.getSourceFile();
    return this.program.isSourceFileFromExternalLibrary(sf) || this.program.isSourceFileDefaultLibrary(sf);
  }

  private inspect(usage: Exclude<Usage, 'direct'>): Resolution {
    const declaration = this.checker.getResolvedSignature(usage.call)?.getDeclaration();
    if (!declaration) return { kind: 'unresolved' };
    if (!this.external(declaration)) return { kind: 'local' };
    const contextual = usage.contextual ?? this.checker.getContextualType(usage.argument);
    const signatures = contextual?.getCallSignatures() ?? [];
    if (signatures.length !== 1) return { kind: 'unresolved' };
    const callback = signatures[0].getDeclaration();
    if (!callback) return { kind: 'unresolved' };
    if (!this.external(callback)) return { kind: 'local' };
    const parameters = this.parameters.measure(signatures[0], usage.argument);
    return parameters ? { kind: 'external', parameters } : { kind: 'unresolved' };
  }

  resolve(usages: readonly Usage[]): Contract {
    if (usages.length === 0 || usages.includes('direct')) {
      return { required: 0, booleanParameters: new Set(), unresolved: false };
    }
    let required = Infinity;
    let booleans: Set<number> | undefined;
    let unresolved = false;
    for (const usage of usages) {
      if (usage === 'direct') continue;
      const result = this.inspect(usage);
      if (result.kind === 'unresolved') unresolved = true;
      else if (result.kind === 'local') required = 0;
      else {
        required = Math.min(required, result.parameters.count);
        booleans = intersect(booleans, result.parameters.booleans);
      }
    }
    return { required: unresolved || required === Infinity ? 0 : required, booleanParameters: booleans ?? new Set(), unresolved };
  }
}
