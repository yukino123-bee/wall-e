'use strict';
// The ring drawn by src/pointer.js. The label is set as text, never as HTML.
const ring = document.getElementById('ring');
const label = document.getElementById('label');

window.api.onPointer(({ x, y, label: text }) => {
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  label.textContent = text || '';
  ring.hidden = false;
  ring.classList.toggle('again'); // restarts the pulse for a new spot
});
