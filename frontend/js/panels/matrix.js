// ADMIN -- IAM. Predict the whole access table, then make Google check it.
//
// Nine cells: three badges against three doors. Commit to every answer first, then
// VERIFY fires nine real impersonated calls and grades the prediction against what
// actually happened.

import { get, post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

async function mount(body, ctx) {
  let m;
  try {
    m = await get('/api/admin/badges', { room: 'admin' });
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  const cellId = (b, d) => `${b}:${d}`;
  const picks = {};

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">predicted</span><span class="v" id="mx-n">0 / 9</span></div>
      <div class="stat"><span class="k">correct</span><span class="v" id="mx-right">—</span><span class="sub">8 of 9 to pass</span></div>
    </div>
    <table class="matrix">
      <tr><th></th>${m.doors.map((d) => `<th>${esc(d.label)}</th>`).join('')}</tr>
      ${m.badges.map((b) => `
        <tr>
          <th class="rowh">${esc(b.label)}<em>${b.roles.length ? esc(b.roles[0]) : 'no roles'}</em></th>
          ${m.doors.map((d) => `
            <td><button class="cell" data-cell="${cellId(b.id, d.id)}">?</button></td>`).join('')}
        </tr>`).join('')}
    </table>
    <p class="controls" style="margin-top:16px">
      <button class="primary big" id="mx-go" disabled>verify with Google</button>
    </p>
    <div id="mx-out"></div>`;

  const nEl = body.querySelector('#mx-n');
  const rightEl = body.querySelector('#mx-right');
  const go = body.querySelector('#mx-go');
  const out = body.querySelector('#mx-out');

  // Each click walks the cell: unknown -> opens -> denied -> unknown.
  body.querySelector('.matrix').addEventListener('click', (e) => {
    const btn = e.target.closest('.cell');
    if (!btn) return;
    const key = btn.dataset.cell;
    const next = picks[key] === undefined ? true : picks[key] === true ? false : undefined;
    if (next === undefined) delete picks[key]; else picks[key] = next;
    btn.textContent = next === undefined ? '?' : next ? 'OPEN' : 'DENY';
    btn.className = `cell ${next === undefined ? '' : next ? 'yes' : 'no'}`;
    const n = Object.keys(picks).length;
    nEl.textContent = `${n} / 9`;
    go.disabled = n < 9;
  });

  go.addEventListener('click', async () => {
    go.disabled = true;
    go.textContent = 'running nine calls…';
    try {
      const d = await post('/api/admin/matrix',
        { session_id: state.sessionId, player: state.player, predictions: picks }, 'admin');

      rightEl.textContent = `${d.right} / ${d.total}`;
      rightEl.className = `v ${d.correct ? 'good' : 'bad'}`;

      for (const c of d.cells) {
        const btn = body.querySelector(`[data-cell="${c.key}"]`);
        btn.textContent = c.opened ? 'OPEN' : 'DENY';
        btn.className = `cell ${c.opened ? 'yes' : 'no'} ${c.right ? 'hit' : 'miss'}`;
      }

      if (d.correct) {
        addScore(d.score_delta);
        finishTask(ctx);
      }
      out.innerHTML = `
        <div class="result ${d.correct ? 'good' : 'bad'}">
          <h4>${d.right} of ${d.total} right &middot; ${d.latency_ms} ms</h4>
          <p class="why">${d.correct
            ? 'Nine real calls agreed with you. Tab shows every one.'
            : 'Red cells are where Google disagreed. Re-enter to try again.'}</p>
        </div>`;
    } catch (err) {
      out.innerHTML = err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
    }
    go.textContent = 'verify with Google';
    go.disabled = false;
  });

  return null;
}

register('matrix', mount);
