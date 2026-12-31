#!/usr/bin/env node
/* eslint-disable no-console */
// Runs unit tests for every package on a push to main, or on a pull request only for those
// discover-affected-packages.mjs selected (self changed, or a direct in-monorepo dependency changed).
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {access, glob, readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

import {formatTsCoverageMarkdown, parseLcov, writeStepSummary} from './coverage-summary.mjs';

async function listPackages() {
  const files = await Array.fromAsync(glob('packages/*/package.json'));
  return Promise.all(
    files.toSorted().map(async (file) => ({
      dir: dirname(file),
      name: JSON.parse(await readFile(file, 'utf8')).name,
    })),
  );
}

async function fileExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const {COVERAGE, EVENT_NAME, UNIT_PACKAGES} = process.env;
const withCoverage = process.argv.includes('--coverage') || COVERAGE === 'true' || COVERAGE === '1';
const selected = EVENT_NAME === 'pull_request' ? new Set(JSON.parse(UNIT_PACKAGES || '[]')) : null;
const packages = (await listPackages()).filter((pkg) => selected?.has(pkg.name) ?? true);

// Without `--workspace`, npm would run the root `test` script.
if (packages.length === 0) {
  console.log('No unit-test-relevant package changes detected; skipping.');
} else {
  const scriptName = withCoverage ? 'test:coverage' : 'test';
  console.log(`Running ${scriptName} for: ${packages.map((pkg) => pkg.name).join(', ')}`);
  const args = ['run', scriptName, '--if-present', ...packages.map((pkg) => `--workspace=${pkg.name}`)];
  // Windows can't spawn `npm` (a .cmd file), so run npm's own script when it names one
  const npmCli = process.env.npm_execpath;
  const child = npmCli
    ? spawn(process.execPath, [npmCli, ...args], {stdio: 'inherit'})
    : spawn('npm', args, {stdio: 'inherit'});
  const [code] = await once(child, 'close');
  process.exitCode = code ?? 1;

  if (code === 0 && withCoverage) {
    const entries = [];
    for (const pkg of packages) {
      const lcovPath = join(pkg.dir, 'coverage', 'lcov.info');
      if (await fileExists(lcovPath)) {
        const lcov = await readFile(lcovPath, 'utf8');
        entries.push({name: pkg.name, ...parseLcov(lcov)});
      }
    }
    if (entries.length > 0) {
      const markdown = formatTsCoverageMarkdown(entries, `### TypeScript Unit Test Coverage (Node ${process.version})`);
      console.log(`\n${markdown}`);
      await writeStepSummary(markdown);
    }
  }
}
