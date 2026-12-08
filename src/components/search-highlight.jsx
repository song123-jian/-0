import React from 'react';

export function SearchHighlight({ text, pattern }) {
  const match = pattern?.exec(text);
  if (!match) return text;
  const end = match.index + match[0].length;
  return <>{text.slice(0, match.index)}<mark>{match[0]}</mark>{text.slice(end)}</>;
}
