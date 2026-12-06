import React, { Fragment, useMemo } from 'react';
import { highlightedSegments } from '../lib/code-highlighting.js';

export function HighlightedCode({ text, language, complete = true }) {
  const parts = useMemo(() => complete ? highlightedSegments(text, language) : [], [text, language, complete]);
  if (!parts.length) return text;
  return parts.map(({ from, text, className }) => className
    ? <span key={from} className={className}>{text}</span>
    : <Fragment key={from}>{text}</Fragment>);
}
