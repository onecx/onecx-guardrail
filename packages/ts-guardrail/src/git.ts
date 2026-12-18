import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function git(root: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 512,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function splitZ(output: string): string[] {
  return output.split('\0').filter((entry) => entry.length > 0);
}

export function repoRoot(cwd: string): string {
  return git(cwd, ['rev-parse', '--show-toplevel']).trim();
}

export function hasHead(root: string): boolean {
  try {
    git(root, ['rev-parse', '--verify', '-q', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

/** Tracked plus untracked (not ignored) files below root, relative to root. */
export function listAllFiles(root: string): string[] {
  return splitZ(git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']));
}

export function listUntracked(root: string): string[] {
  return splitZ(git(root, ['ls-files', '-z', '--others', '--exclude-standard']));
}

export function listStagedFiles(root: string): string[] {
  return splitZ(git(root, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z', '--relative']));
}

/** Renamed files of the staged changes (or of the working tree against HEAD): new path to old path. */
export function listRenames(root: string, mode: { staged: boolean }): Map<string, string> {
  const base = ['diff', '--name-status', '-M', '-z', '--relative'];
  const range = mode.staged ? ['--cached'] : [hasHead(root) ? 'HEAD' : EMPTY_TREE];
  const fields = splitZ(git(root, [...base, ...range]));
  const renames = new Map<string, string>();
  for (let index = 0; index < fields.length; index++) {
    const status = fields[index];
    if (status.startsWith('R') || status.startsWith('C')) {
      if (status.startsWith('R')) renames.set(fields[index + 2], fields[index + 1]);
      index += 2;
    } else {
      index += 1;
    }
  }
  return renames;
}

/** Unified diff with zero context: staged changes, or the working tree against HEAD. */
export function diffAdded(root: string, mode: { staged: boolean }): string {
  const base = ['diff', '--no-color', '--no-ext-diff', '-U0', '--relative'];
  if (mode.staged) return git(root, [...base, '--cached']);
  return git(root, [...base, hasHead(root) ? 'HEAD' : EMPTY_TREE]);
}

/** Extracts the HEAD tree below root into an existing directory. */
export function extractHead(root: string, destination: string): void {
  // `--show-prefix` is repo-relative, but `git archive` resolves a `HEAD:<path>` tree-ish against
  // its own working directory. Running it from `root` while below the top level asks for
  // `<root>/<root-relative-prefix>`, which does not exist: archive writes an empty tarball and still
  // exits 0, so every baseline lookup silently misses and legacy code is reported as new. Archive
  // from the top level instead.
  //
  // The subtree is extracted under a path that mirrors the repo layout, not flattened: a tsconfig in
  // the subtree usually reaches outside it (`extends: "../../tsconfig.base.json"`), and flattening
  // would make that resolve above the extraction directory and fail to load.
  const top = repoRoot(root);
  const rel = path.relative(top, path.resolve(root)).split(path.sep).join('/').replace(/\/$/, '');
  const tar = `${destination}.tar`;
  try {
    execFileSync('git', ['-c', 'core.quotepath=off', 'archive', '--format=tar', '-o', tar, 'HEAD', ...(rel ? [rel] : [])], {
      cwd: top,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    // Extract flat, so names match the root-relative paths the workspace reports.
    const strip = rel ? [`--strip-components=${rel.split('/').length}`] : [];
    execFileSync('tar', ['-xf', tar, '-C', destination, ...strip]);
  } finally {
    fs.rmSync(tar, { force: true });
  }
}
