// UNDER THE HOOD -- the overlay that shows what the game just really did.
//
// Every API response carries an `under_the_hood` block. We keep the last few per
// room so the player can press Tab at any moment and see the actual call, the real
// resource it touched, which service account acted, and the measured milliseconds.

import { objectiveForRoom, state } from './state.js';

const KEEP = 20;
const byRoom = new Map();

export function record(room, hood) {
  if (!hood || !hood.ops || !hood.ops.length) return;
  const list = byRoom.get(room) || [];
  for (const op of hood.ops) list.unshift({ ...op, request_id: hood.request_id });
  byRoom.set(room, list.slice(0, KEEP));
  window.dispatchEvent(new CustomEvent('cc:hood', { detail: room }));
}

export function opsFor(room) {
  return byRoom.get(room) || [];
}

const el = () => document.getElementById('hood-overlay');

export function isOpen() {
  return !el().hidden;
}

export function close() {
  el().hidden = true;
}

export function toggle(room) {
  const node = el();
  if (!node.hidden) {
    node.hidden = true;
    return false;
  }
  render(room);
  node.hidden = false;
  return true;
}

function render(room) {
  const ops = opsFor(room);
  const label = (room || 'ship').replace(/_/g, ' ').toUpperCase();

  // The console upstairs stays wordless; this is where the why lives -- after you have
  // felt the thing, not before. The briefing tab handles before.
  const found = objectiveForRoom(room);
  const lesson = found ? `<div class="lesson">${found.objective.lesson}</div>` : '';
  const docs = found ? docsBlock(found.objective.docs) : '';

  const body = ops.length
    ? ops.map(opCard).join('')
    : `<p class="sub">No calls from this deck yet.</p>`;

  el().innerHTML = `
    <div class="hood">
      <h1>UNDER THE HOOD &mdash; ${label}</h1>
      <p class="sub">${state.config?.demo ? 'SIMULATED fixtures. No Google Cloud calls occurred; shown fixture times are not cloud measurements.' : 'Every call below really happened.'} <b>Tab</b> or <b>Esc</b> to close.</p>
      ${lesson}
      ${body}
      ${docs}
    </div>`;
}

/** Google's own pages for whatever this deck is asking of you. */
function docsBlock(docs) {
  if (!docs || !docs.length) return '';
  return `
    <h1 class="docs-head">GO DEEPER</h1>
    <ul class="docs">
      ${docs.map((d) => `
        <li>
          <a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">
            ${esc(d.title)} <span class="ext">&#8599;</span>
          </a>
          <em>${esc(d.why)}</em>
        </li>`).join('')}
    </ul>`;
}

function opCard(op) {
  const denied = String(op.status).startsWith('403');
  const failed = !denied && op.status !== '200 OK' && op.status !== 'pending';
  const cls = denied ? 'op denied' : failed ? 'op failed' : 'op';
  return `
    <div class="${cls}">
      <div class="top">
        <span class="method">${esc(op.service)}.${esc(op.method.split('.').pop())}</span>
        <span>${esc(op.status)}</span>
        <span class="ms">${op.latency_ms} ms</span>
      </div>
      <div class="res">${esc(op.method)} &rarr; ${esc(op.resource)}</div>
      <div class="meta">
        acted as ${esc(op.acting_sa || 'n/a')}${op.token_source ? ` &middot; ${esc(op.token_source)}` : ''}
        ${op.note ? `<br>${esc(op.note)}` : ''}
      </div>
      ${op.error_verbatim ? `<pre class="verbatim">${esc(op.error_verbatim)}</pre>` : ''}
    </div>`;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
  ));
}
