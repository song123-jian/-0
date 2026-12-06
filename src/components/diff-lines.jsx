import React from 'react';

const unifiedHunk = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@(?: |$)/;
const fileBoundary = /^diff --(?:git|cc|combined) /;

export function DiffLines({ text, plain = false }) {
  let inHunk = false;
  return text.split(/\r?\n/).map((line, index) => {
    if (fileBoundary.test(line)) inHunk = false;
    const hunk = !plain && unifiedHunk.test(line);
    if (hunk) inHunk = true;
    const marker = inHunk && /^[+-]/.test(line) ? line[0] : '';
    const kind = marker === '+' ? ' added' : marker === '-' ? ' removed' : hunk ? ' hunk' : '';
    const body = marker ? line.slice(1) : line;
    return <span className={'diff-line' + kind} key={index}>
      {marker && <span className="diff-line-marker">{marker}</span>}{body || ' '}
    </span>;
  });
}
