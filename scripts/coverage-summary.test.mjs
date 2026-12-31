import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import {
  formatJavaCoverageMarkdown,
  formatMetric,
  formatTsCoverageMarkdown,
  parseJacocoXml,
  parseLcov,
  writeStepSummary,
} from './coverage-summary.mjs';

await describe('coverage-summary', async () => {
  await describe('parseLcov', async () => {
    await it('sums line, branch, and function totals across multiple LCOV records', () => {
      const lcov = [
        'TN:',
        'SF:lib/a.ts',
        'FNF:4',
        'FNH:3',
        'LF:20',
        'LH:15',
        'BRF:6',
        'BRH:5',
        'end_of_record',
        'TN:',
        'SF:lib/b.ts',
        'FNF:2',
        'FNH:2',
        'LF:10',
        'LH:10',
        'BRF:4',
        'BRH:3',
        'end_of_record',
      ].join('\n');

      assert.deepEqual(parseLcov(lcov), {
        lines: {covered: 25, total: 30},
        branches: {covered: 8, total: 10},
        functions: {covered: 5, total: 6},
      });
    });

    await it('returns zeroed counters for empty LCOV input', () => {
      assert.deepEqual(parseLcov(''), {
        lines: {covered: 0, total: 0},
        branches: {covered: 0, total: 0},
        functions: {covered: 0, total: 0},
      });
    });
  });

  await describe('parseJacocoXml', async () => {
    await it('reads only top-level report counters without double-counting packages', () => {
      const xml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<report name="app">',
        '<package name="io/appium/uiautomator2/utils">',
        '<class name="io/appium/uiautomator2/utils/Foo">',
        '<counter type="INSTRUCTION" missed="100" covered="50"/>',
        '<counter type="BRANCH" missed="10" covered="5"/>',
        '<counter type="LINE" missed="20" covered="10"/>',
        '<counter type="METHOD" missed="4" covered="2"/>',
        '</class>',
        '<counter type="INSTRUCTION" missed="100" covered="50"/>',
        '<counter type="BRANCH" missed="10" covered="5"/>',
        '<counter type="LINE" missed="20" covered="10"/>',
        '<counter type="METHOD" missed="4" covered="2"/>',
        '</package>',
        '<counter type="INSTRUCTION" missed="400" covered="100"/>',
        '<counter type="BRANCH" missed="40" covered="10"/>',
        '<counter type="LINE" missed="75" covered="25"/>',
        '<counter type="COMPLEXITY" missed="30" covered="10"/>',
        '<counter type="METHOD" missed="15" covered="5"/>',
        '<counter type="CLASS" missed="8" covered="2"/>',
        '</report>',
      ].join('');

      assert.deepEqual(parseJacocoXml(xml), {
        lines: {covered: 25, total: 100},
        branches: {covered: 10, total: 50},
        methods: {covered: 5, total: 20},
        instructions: {covered: 100, total: 500},
      });
    });
  });

  await describe('formatMetric', async () => {
    await it('formats percentage with covered/total counts', () => {
      assert.equal(formatMetric({covered: 3, total: 4}), '75.00% (3/4)');
    });

    await it('returns n/a when total is zero', () => {
      assert.equal(formatMetric({covered: 0, total: 0}), 'n/a');
    });
  });

  await describe('formatTsCoverageMarkdown', async () => {
    await it('omits total row for a single package', () => {
      const md = formatTsCoverageMarkdown(
        [
          {
            name: 'io.appium.settings',
            lines: {covered: 80, total: 100},
            branches: {covered: 45, total: 50},
            functions: {covered: 15, total: 20},
          },
        ],
        '### TS Coverage',
      );

      assert.match(md, /### TS Coverage/);
      assert.match(
        md,
        /\| `io\.appium\.settings` \| 80\.00% \(80\/100\) \| 90\.00% \(45\/50\) \| 75\.00% \(15\/20\) \|/,
      );
      assert.doesNotMatch(md, /\*\*Total\*\*/);
    });

    await it('includes aggregated total row for multiple packages', () => {
      const md = formatTsCoverageMarkdown([
        {
          name: 'appium-adb',
          lines: {covered: 60, total: 100},
          branches: {covered: 20, total: 40},
          functions: {covered: 10, total: 20},
        },
        {
          name: 'io.appium.settings',
          lines: {covered: 40, total: 100},
          branches: {covered: 30, total: 60},
          functions: {covered: 15, total: 30},
        },
      ]);

      assert.match(
        md,
        /\| \*\*Total\*\* \| \*\*50\.00% \(100\/200\)\*\* \| \*\*50\.00% \(50\/100\)\*\* \| \*\*50\.00% \(25\/50\)\*\* \|/,
      );
    });
  });

  await describe('formatJavaCoverageMarkdown', async () => {
    await it('renders JaCoCo counters in a Markdown table', () => {
      const md = formatJavaCoverageMarkdown({
        name: 'appium-uiautomator2-server',
        lines: {covered: 25, total: 100},
        branches: {covered: 10, total: 50},
        methods: {covered: 5, total: 20},
        instructions: {covered: 100, total: 500},
      });

      assert.match(
        md,
        /\| `appium-uiautomator2-server` \| 25\.00% \(25\/100\) \| 20\.00% \(10\/50\) \| 25\.00% \(5\/20\) \| 20\.00% \(100\/500\) \|/,
      );
    });
  });

  await describe('writeStepSummary', async () => {
    await it('appends Markdown to the given summary file path', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'coverage-summary-'));
      const summaryFile = join(dir, 'summary.md');
      try {
        await writeStepSummary('### Coverage\n', summaryFile);
        assert.equal(await readFile(summaryFile, 'utf8'), '### Coverage\n\n');
      } finally {
        await rm(dir, {recursive: true, force: true});
      }
    });
  });
});
