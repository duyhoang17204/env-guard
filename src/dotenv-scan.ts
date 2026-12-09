// Read-only dotenv scanner. It never produces values: dotenv.parse stays the
// single source of truth for those. The scanner only follows the *structure*
// dotenv 18 uses, so it can say which lines dotenv would silently drop and
// where a quote that looks unclosed made dotenv fall back to a plain value.
//
// It reports only what is certain:
//   missing_assignment  a line dotenv ignores: not blank, not a comment, and no
//                       `NAME=` / `NAME:<space>` (optionally after `export`).
//   unclosed_quote      a value that starts with ' " or ` but has no closing
//                       quote dotenv would accept, and the rest of that line
//                       contains no further quote of the same kind.
// Known limit: a quote that is "closed" by an unrelated quote on a later line
// is a valid multi-line value to dotenv and cannot be told apart, so it is not
// reported.

export type ScanEntry = { name: string; line: number };
export type ScanIssue = { line: number; reason: "missing_assignment" | "unclosed_quote" };
export type ScanResult = { entries: ScanEntry[]; issues: ScanIssue[] };

type Assignment = { name: string; nameStart: number; end: number; unclosedAt: number };

const QUOTES = "'\"`";
const isWord = (c: string) => /[\w.-]/.test(c);
const isSpace = (c: string | undefined) => c !== undefined && /\s/.test(c);
// Characters that end a line for dotenv's ^, $ and `.` (it uses the m flag).
const isBreak = (c: string | undefined) => c === "\n" || c === "\u2028" || c === "\u2029";

export function scanDotenv(rawSource: string): ScanResult {
  const text = rawSource.replace(/\r\n?/g, "\n");
  const n = text.length;
  const lineStarts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  const lineAt = (pos: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lineStarts[mid] as number) <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const skipSpace = (from: number) => {
    let i = from;
    while (i < n && isSpace(text[i])) i++;
    return i;
  };
  const nameEnd = (from: number) => {
    let i = from;
    while (i < n && isWord(text[i] as string)) i++;
    return i;
  };
  // Position right after `=` (whitespace may precede it) or after `:` plus one
  // whitespace character, or -1.
  const separatorEnd = (nameStop: number) => {
    const eq = skipSpace(nameStop);
    if (text[eq] === "=") return eq + 1;
    if (text[nameStop] === ":" && isSpace(text[nameStop + 1])) return nameStop + 2;
    return -1;
  };
  // What may follow a value: spaces, then an optional comment, then a line end.
  // tailValid only decides; it stops at the first `#`, so asking it about every
  // candidate quote stays linear. tailEnd walks the comment, once per value.
  const tailValid = (from: number) => {
    let i = from;
    while (i < n && isSpace(text[i]) && !isBreak(text[i])) i++;
    return i >= n || isBreak(text[i]) || text[i] === "#";
  };
  const tailEnd = (from: number) => {
    let i = from;
    while (i < n && !isBreak(text[i])) i++;
    return i;
  };
  // A quote closes where dotenv's `(?:\\q|[^q])*q` can end: any quote, as long as
  // every earlier quote since the opening one is backslash-escaped. Of those, the
  // last one followed by a valid tail wins (greedy).
  const closingQuote = (open: number) => {
    const quote = text[open] as string;
    let best = -1;
    for (let i = text.indexOf(quote, open + 1); i !== -1; i = text.indexOf(quote, i + 1)) {
      if (tailValid(i + 1)) best = i;
      if (text[i - 1] !== "\\") break;
    }
    return best;
  };

  const assignmentAt = (start: number): Assignment | undefined => {
    const tryName = (nameStart: number): Assignment | undefined => {
      const stop = nameEnd(nameStart);
      if (stop === nameStart) return undefined;
      const valueStart = separatorEnd(stop);
      if (valueStart === -1) return undefined;
      const quoteAt = skipSpace(valueStart);
      if (quoteAt < n && QUOTES.includes(text[quoteAt] as string)) {
        const close = closingQuote(quoteAt);
        if (close !== -1) {
          return { name: text.slice(nameStart, stop), nameStart, end: tailEnd(close + 1), unclosedAt: -1 };
        }
      }
      // Plain value: everything up to `#` or a newline, then an optional comment.
      let runEnd = valueStart;
      if (valueStart < n && text[valueStart] !== "#" && text[valueStart] !== "\n") {
        while (runEnd < n && text[runEnd] !== "#" && text[runEnd] !== "\n") runEnd++;
      }
      let unclosedAt = -1;
      if (quoteAt < runEnd && QUOTES.includes(text[quoteAt] as string)) {
        let lineEnd = text.indexOf("\n", quoteAt);
        if (lineEnd === -1) lineEnd = n;
        if (!text.slice(quoteAt + 1, lineEnd).includes(text[quoteAt] as string)) unclosedAt = quoteAt;
      }
      let end = runEnd;
      if (text[end] === "#") while (end < n && !isBreak(text[end])) end++;
      return { name: text.slice(nameStart, stop), nameStart, end, unclosedAt };
    };

    if (text.startsWith("export", start) && isSpace(text[start + 6])) {
      const withExport = tryName(skipSpace(start + 6));
      if (withExport !== undefined) return withExport;
    }
    return tryName(start);
  };

  const entries: ScanEntry[] = [];
  const issues: ScanIssue[] = [];
  let lineStart = 0;
  while (lineStart < n) {
    const start = skipSpace(lineStart);
    if (start >= n) break;
    const found = assignmentAt(start);
    if (found === undefined) {
      // Every line start up to `start` fails the same way, so report once, on
      // the line that holds the first non-space character.
      if (text[start] !== "#") issues.push({ line: lineAt(start), reason: "missing_assignment" });
      let next = start;
      while (next < n && !isBreak(text[next])) next++;
      lineStart = next + 1;
      continue;
    }
    entries.push({ name: found.name, line: lineAt(found.nameStart) });
    if (found.unclosedAt !== -1) issues.push({ line: lineAt(found.unclosedAt), reason: "unclosed_quote" });
    // `end` sits on a line break (or the end of text); the next line starts after it.
    lineStart = found.end + 1;
  }
  return { entries, issues };
}
