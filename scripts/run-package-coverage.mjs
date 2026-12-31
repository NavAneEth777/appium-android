#!/usr/bin/env node
// Runs a workspace package's unit tests under Node's built-in coverage collector,
// streaming human-readable spec output to stdout and writing LCOV data to coverage/lcov.info.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';

const coverageDir = join(process.cwd(), 'coverage');
const lcovPath = join(coverageDir, 'lcov.info');

await mkdir(coverageDir, {recursive: true});
await rm(lcovPath, {force: true});

const extraArgs = process.argv.slice(2);
const optionArgs = [];
const positionalArgs = [];
for (const arg of extraArgs) {
  if (arg.startsWith('-')) {
    optionArgs.push(arg);
  } else {
    positionalArgs.push(arg);
  }
}

const nodeArgs = [
  '--enable-source-maps',
  '--experimental-test-coverage',
  '--test-coverage-include=lib/**/*.ts',
  '--test-coverage-include=build/lib/**/*.js',
  '--test-reporter=spec',
  '--test-reporter-destination=stdout',
  '--test-reporter=lcov',
  `--test-reporter-destination=${lcovPath}`,
  ...optionArgs,
  '--test',
  ...positionalArgs,
];

const child = spawn(process.execPath, nodeArgs, {stdio: 'inherit'});
const [code] = await once(child, 'close');
process.exitCode = code ?? 1;
