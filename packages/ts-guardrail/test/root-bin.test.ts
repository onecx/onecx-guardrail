import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { test } from 'node:test';
import { createRepo, longFunction, write } from './helpers';

const ROOT_BIN = path.join(__dirname, '..', '..', '..', '..', 'bin', 'onecx-guardrail.js');

test('given a violation, when run through the repository root entry point, then the check fails', () => {
  const repo = createRepo();
  write(repo, 'src/long.ts', longFunction('tooLong', 30));
  const run = spawnSync(process.execPath, [ROOT_BIN, '--strict'], { cwd: repo, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /FUNCTION_TOO_LONG/);
});
