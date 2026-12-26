#!/usr/bin/env node
const { main } = require('../packages/ts-guardrail/dist/src/cli.js');

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
