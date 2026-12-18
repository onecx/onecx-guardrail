import * as path from 'node:path';
import * as ts from 'typescript';

export class ContractProgram {
  constructor(private readonly root: string, private readonly files: string[], private readonly dependenciesRoot: string) {}

  private remap(fileName: string): string {
    const relative = path.relative(this.root, fileName);
    if (this.root === this.dependenciesRoot) return fileName;
    // Outside the extraction root means the path leaves the extracted subtree (a `node_modules`
    // dependency, or a config reaching past the top of it, e.g. `extends: "../../tsconfig.base.json"`).
    // The flat extraction cannot host those, so resolve them against the working tree instead.
    const escapes = relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative);
    return escapes || relative.split(path.sep).includes('node_modules') ? path.join(this.dependenciesRoot, relative) : fileName;
  }

  private configHost(): ts.ParseConfigHost {
    return {
      ...ts.sys,
      readFile: (name) => ts.sys.readFile(this.remap(name)),
      fileExists: (name) => ts.sys.fileExists(this.remap(name)),
      directoryExists: (name) => ts.sys.directoryExists(this.remap(name)),
      realpath: (name) => ts.sys.realpath ? ts.sys.realpath(this.remap(name)) : this.remap(name),
    };
  }

  private settings(config: string | undefined): { options: ts.CompilerOptions; names: string[] } {
    const names = this.files.map((name) => path.join(this.root, name));
    if (!config) return { names, options: { target: ts.ScriptTarget.Latest, moduleResolution: ts.ModuleResolutionKind.Node10 } };
    const host = this.configHost();
    const read = ts.readConfigFile(config, host.readFile);
    if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(read.config, host, path.dirname(config), undefined, config);
    const error = parsed.errors.find((diagnostic) => diagnostic.code !== 18002 && diagnostic.code !== 18003);
    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    return { names: [...new Set([...parsed.fileNames, ...names])], options: parsed.options };
  }

  private compilerHost(options: ts.CompilerOptions): ts.CompilerHost {
    const host = ts.createCompilerHost(options);
    if (this.root === this.dependenciesRoot) return host;
    const readFile = host.readFile.bind(host);
    const fileExists = host.fileExists.bind(host);
    const directoryExists = host.directoryExists?.bind(host);
    const realpath = host.realpath?.bind(host);
    host.readFile = (name) => readFile(this.remap(name));
    host.fileExists = (name) => fileExists(this.remap(name));
    if (directoryExists) host.directoryExists = (name) => directoryExists(this.remap(name));
    if (realpath) host.realpath = (name) => realpath(this.remap(name));
    return host;
  }

  create(config: string | undefined): ts.Program {
    const { names, options } = this.settings(config);
    return ts.createProgram(names, options, this.compilerHost(options));
  }
}
