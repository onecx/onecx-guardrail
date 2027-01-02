# Changelog

## 0.0.9

### Changed

- Test files have their own fan-out limit, `thresholds.maxTestFanOut` (default 30), because they use the classes they test and the test framework. `maxFanOut` (15) now applies to production files only: a config that changed it (raised or lowered) and wants the same limit in tests must set `maxTestFanOut` too.

## 0.0.8

### Changed

- Java: runs without `--staged` are several times faster, runs with `--staged` or `--strict` up to about twice as fast.
  - Only files that differ from `HEAD` are analyzed, several at a time. Without `--strict` or a baseline, a tree without changes always passes, and a file that cannot be parsed is only mentioned when it changed. Files marked `skip-worktree` or `assume-unchanged` count as unchanged.
  - Files of `HEAD` are read with one git process instead of one per file, and only those that can decide a result.
  - The JVM starts faster, with the C1 compiler only and the serial collector.
- Java: the fields of `--format json` always have the same order.

### Fixed

- TypeScript: a callback passed to a workspace package that is linked into `node_modules` was reported although it did not change. The package counted as external in `HEAD`, which could also hide a violation. With `--root` through a symbolic link, such packages counted as external in the working tree too.
- TypeScript: `TOO_MANY_PARAMETERS` counts the parameters of the function itself. Parameters of a function type or an overload inside of it could replace the count, so too many parameters were missed or reported wrongly. `this: void` is not a parameter, but one too few was counted next to it. Some values in an existing baseline can be too low now; write it again if an unchanged function is reported.
- Java: `--root` with a subdirectory of the repository failed with `git show HEAD:<file> failed`, or compared with a file of the same path outside of it. With `--staged` it did not check new files.

## 0.0.7

### Changed

- TypeScript: runs are several times faster, with and without `--staged`.
  - A tree without changes against `HEAD` is not analyzed at all, it always passes. Files marked `skip-worktree` or `assume-unchanged` count as unchanged.
  - Files that are the same as in `HEAD` are only analyzed when other files can change their result (fan-out, callback contracts).
  - The type checker only looks at the usages of functions that exceed a signature limit, and projects with equal compiler options share one program.
  - Cycles and clones are checked in parallel to the metrics.
  - Compiled dependencies are cached in `dist/compile-cache` of the installed package, if it is writable.
- TypeScript: usages in source files that neither git nor a `tsconfig.json` lists no longer decide a callback contract. Neither do `this` and `new.target` passed inside of a function.
- TypeScript: an invalid `tsconfig.json` that only exists in `HEAD` is an error only when the comparison with `HEAD` needs it.

### Removed

- README: the `npx github:onecx/onecx-guardrail#v<version>` route. It fails with `Cannot find module`, because the install leaves out the built code. Use the npm package.

### Fixed

- Out-of-memory crash in a checkout with `node_modules` and several `tsconfig.json` files. All projects stayed in memory, once for the working tree and once for `HEAD`. Now each project is released before the next one is loaded.
- TypeScript: callback contracts of external packages were not found in `HEAD`, unless the repository was as many directories deep as the temp directory. The previous value of a function was too high then, so a violation could be missed.

## 0.0.6

### Fixed

- `bin/onecx-guardrail.js`, run from a built clone, exited 0 without checking anything.
- The GitHub release contained the root package instead of the `@onecx/guardrail` tarball.

## 0.0.5

### Fixed

- TypeScript: `FUNCTION_TOO_LONG` is no longer reported for test suite callbacks (`describe` and similar) in test files. A suite is a container, so its length included all its tests. Tests, hooks and helpers are still measured.

## 0.0.2

### Fixed

- Test helpers in test folders (builders, fixtures, fakes, e2e `support.ts`) counted as production code unless their name ended in `Test`/`Tests`/`IT`/`.spec.ts`/`.test.ts`. They got the production `maxFunctionLines`, and their imports counted in the package cycle check, so a helper in `src/test` could close a cycle that production code does not have.
- TypeScript: test files no longer take part in the cycle check, matching Java.
- Java: list options in `.guardrailrc.json` (`testFilePatterns`, `exclude`, `include`, `suppressionPatterns`) now replace the defaults, as documented and as in TypeScript. Before, they were appended to the defaults. Thresholds still merge key-wise.

### Changed

- New default `testFilePatterns` for both runtimes: `**/src/test/**` (Maven/Gradle, in every module), `**/__tests__/**`, `**/e2e/**` and JS/TS files under `**/test/**`, in addition to the name patterns. An explicit `testFilePatterns` in `.guardrailrc.json` replaces them.

## 0.0.1

- First release.
