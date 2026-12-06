import React from 'react';
import './workbench-confetti.css';

const colors = ['#57a28b', '#447bd8', '#eaac4b', '#ca6a9c', '#6c66bf'];
const pieces = Array.from({ length: 24 }, (_, index) => ({
  '--left': (8 + (index * 29) % 84) + '%',
  '--top': (5 + (index * 11) % 18) + '%',
  '--travel': ((index * 19) % 140 - 70) + 'px',
  '--angle': (index % 2 === 0 ? 230 : -230) + 'deg',
  '--delay': (index % 7 * 26) + 'ms',
  '--paper-color': colors[index % colors.length],
}));

export function WorkbenchConfetti() {
  return <div className="workbench-confetti" aria-hidden="true">{pieces.map((style, index) => <span key={index} style={style} />)}</div>;
}
