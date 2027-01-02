// An import's report, made to fit what the engine reads: it takes no message of more than a mebibyte.
import type { ImportReport, ReportItem } from './generated.ts';

/** The most a report takes as JSON, in bytes of UTF-8. Under the engine's limit, with room for the rest of the message. */
export const mostReportBytes = 900_000;

const lists = ['carriedOver', 'changed', 'leftOut'] as const;
const size = (item: ReportItem): number => Buffer.byteLength(JSON.stringify(item)) + 1;

/**
 * Text as it can be sent: half of a pair of code units (a name cut in the middle of a sign, or a file name that
 * was never whole) is no text in JSON, and the engine would refuse the whole message for it.
 */
export const sendable = (text: string): string => text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');

/**
 * The report as it is if it fits, and otherwise with the ends of its longest lists left off, each with a last line
 * that says how many are not listed.
 */
export function fitReport(report: ImportReport, most = mostReportBytes): ImportReport {
  const kept = { carriedOver: [...report.carriedOver], changed: [...report.changed], leftOut: [...report.leftOut] };
  const bytes = { carriedOver: 0, changed: 0, leftOut: 0 };
  for (const list of lists) for (const item of kept[list]) bytes[list] += size(item);
  const dropped = { carriedOver: 0, changed: 0, leftOut: 0 };
  // (Room for the lines that say what was left off, and for the report's own brackets)
  const room = most - 3000;
  while (bytes.carriedOver + bytes.changed + bytes.leftOut > room) {
    const longest = lists.reduce((a, b) => (bytes[b] > bytes[a] ? b : a));
    const item = kept[longest].pop();
    if (!item) break;
    bytes[longest] -= size(item);
    dropped[longest] += 1;
  }
  for (const list of lists) {
    if (dropped[list]) kept[list].push({ kind: 'more', name: '', note: `${dropped[list].toLocaleString('en-US')} more are not listed: the report was too long to keep whole.` });
  }
  return kept;
}
