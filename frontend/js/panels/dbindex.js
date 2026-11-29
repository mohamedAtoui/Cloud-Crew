// DATABASE -- Cloud SQL. Measure, change one thing, measure again.
//
// The timings come from Postgres's own EXPLAIN ANALYZE, not from the round trip. The
// network costs about the same either way and would hide the entire lesson.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

async function mount(body, ctx) {
  body.innerHTML = '<p class="blurb">Opening the deck&hellip;</p>';
  try {
    await post('/api/db/open', { session_id: state.sessionId, player: state.player }, 'database');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">before</span><span class="v" id="ix-b">—</span><span class="sub">exec ms</span></div>
      <div class="stat"><span class="k">after</span><span class="v" id="ix-a">—</span><span class="sub">exec ms</span></div>
      <div class="stat"><span class="k">speedup</span><span class="v" id="ix-x">—</span><span class="sub">5x to pass</span></div>
    </div>
    <p class="controls">
      <button class="primary" id="ix-1">1 &middot; scan</button>
      <button id="ix-2" disabled>2 &middot; create index</button>
      <button id="ix-3" disabled>3 &middot; scan again</button>
    </p>
    <div id="ix-out"></div>`;

  const bEl = body.querySelector('#ix-b');
  const aEl = body.querySelector('#ix-a');
  const xEl = body.querySelector('#ix-x');
  const out = body.querySelector('#ix-out');
  const b1 = body.querySelector('#ix-1');
  const b2 = body.querySelector('#ix-2');
  const b3 = body.querySelector('#ix-3');

  let before = 0;

  const step = async (phase) => {
    try {
      return await post('/api/db/scan',
        { session_id: state.sessionId, player: state.player, phase }, 'database');
    } catch (err) {
      out.innerHTML = err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
      return null;
    }
  };

  b1.addEventListener('click', async () => {
    b1.disabled = true;
    const d = await step('before');
    if (!d) { b1.disabled = false; return; }
    before = d.exec_ms;
    bEl.textContent = d.exec_ms.toFixed(2);
    out.innerHTML = plan('before', d);
    b2.disabled = false;
  });

  b2.addEventListener('click', async () => {
    b2.disabled = true;
    const d = await step('index');
    if (!d) { b2.disabled = false; return; }
    out.insertAdjacentHTML('afterbegin',
      `<div class="result"><h4>index built in ${d.latency_ms} ms</h4></div>`);
    b3.disabled = false;
  });

  b3.addEventListener('click', async () => {
    b3.disabled = true;
    const d = await step('after');
    if (!d) { b3.disabled = false; return; }
    aEl.textContent = d.exec_ms.toFixed(2);
    out.insertAdjacentHTML('afterbegin', plan('after', d));

    const fin = await post('/api/db/finish', {
      session_id: state.sessionId, player: state.player,
      before_ms: before, after_ms: d.exec_ms,
    }, 'database').catch(() => null);
    if (!fin) return;

    xEl.textContent = `${fin.speedup}x`;
    xEl.className = `v ${fin.correct ? 'good' : 'bad'}`;
    if (fin.correct) {
      addScore(fin.score_delta);
      finishTask(ctx);
    }
    out.insertAdjacentHTML('afterbegin', `
      <div class="result ${fin.correct ? 'good' : 'bad'}">
        <h4>${fin.speedup}x faster inside the database</h4>
        <p class="why">Tables dropped: ${esc(fin.dropped.join(', '))}</p>
      </div>`);
  });

  return null;
}

const plan = (phase, d) => `
  <div class="result">
    <h4>${phase} &mdash; ${d.exec_ms.toFixed(2)} ms in Postgres, ${d.round_trip_ms} ms round trip</h4>
    <dl class="kv"><dt>plan</dt><dd>${esc(d.node)}</dd><dt>rows read</dt><dd>${esc(d.rows)}</dd></dl>
  </div>`;

register('index', mount);
