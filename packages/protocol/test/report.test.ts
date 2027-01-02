// An import's report fits what the engine reads, and holds no half signs.
import { expect, test } from 'vitest';
import { fitReport, mostReportBytes, sendable } from '../src/report.ts';

test('a report that fits is left as it is', () => {
  const report = { carriedOver: [{ kind: 'track', name: 'Drums', note: '3 clips' }], changed: [], leftOut: [{ kind: 'file', name: 'x.txt', note: 'Not audio.' }] };
  expect(fitReport(report)).toEqual(report);
});

test('a report that is too long loses the ends of its longest lists, and says how many', () => {
  // Names of signs that take four bytes each: counted in bytes, not in letters
  const long = (n: number) => ({ kind: 'file', name: `${n} ${'\u{1F3B5}'.repeat(140)}`, note: 'x'.repeat(600) });
  const report = { carriedOver: Array.from({ length: 10 }, (_, n) => long(n)), changed: [], leftOut: Array.from({ length: 5000 }, (_, n) => long(n)) };
  expect(Buffer.byteLength(JSON.stringify(report))).toBeGreaterThan(1024 * 1024);
  const fitted = fitReport(report);
  expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(mostReportBytes);
  expect(fitted.carriedOver).toEqual(report.carriedOver);
  expect(fitted.leftOut.length).toBeLessThan(5000);
  expect(fitted.leftOut.slice(0, -1)).toEqual(report.leftOut.slice(0, fitted.leftOut.length - 1));
  const left = 5000 - (fitted.leftOut.length - 1);
  expect(fitted.leftOut.at(-1)).toEqual({ kind: 'more', name: '', note: `${left.toLocaleString('en-US')} more are not listed: the report was too long to keep whole.` });
});

test('half of a pair of code units is not sent', () => {
  const half = 'take \ud83c';
  expect(JSON.stringify(sendable(half))).not.toContain('\\ud83c');
  expect(sendable('take \u{1F3B5}')).toBe('take \u{1F3B5}');
});
