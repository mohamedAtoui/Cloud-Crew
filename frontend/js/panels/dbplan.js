// DATABASE -- the planner decides, not you.
//
// Four candidate indexes and one query. Building an index does not oblige Postgres to
// use it: it costs the alternatives and picks the cheaper. Index a column where nine
// rows in ten share a value, then search for that value, and a sequential scan really
// is cheaper -- so your index gets correctly ignored and "add an index" turns out to be
// the wrong instinct.
//
// The number worth staring at is Plan Rows against Actual Rows. That gap is what the
// planner believed versus what it found, and it is why the plan came out the way it did.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

async function mount(body, ctx) {
  body.innerHTML = `<p class="blurb">Building a deliberately lopsided table&hellip;</p>`;

  let setup;
  try {
    setup = await post('/api/db/plan/setup',
      { session_id: state.sessionId, player: state.player }, 'database');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  let settled = false;
  const runs = [];

  body.innerHTML = `
    <p class="blurb"><b>${setup.rows.toLocaleString()}</b> rows in
      <code>${esc(setup.table)}</code>. Nine in ten have
      <code>kind = '${esc(setup.hot)}'</code>; the rest are
      <code>'${esc(setup.rare)}'</code>.</p>

    <h4 class="sec">1 &mdash; which value are you searching for?</h4>
    <p class="controls" id="pl-target">
      <button class="code on" data-t="${esc(setup.hot)}">kind = '${esc(setup.hot)}' &nbsp;(90%)</button>
      <button class="code" data-t="${esc(setup.rare)}">kind = '${esc(setup.rare)}' &nbsp;(10%)</button>
    </p>

    <h4 class="sec">2 &mdash; which index do you want built?</h4>
    <div class="choices" id="pl-idx">
      ${setup.indexes.map((i, n) => `
        <label class="choice">
          <input type="radio" name="pl" value="${esc(i.id)}" ${n === 0 ? 'checked' : ''}>
          <span><b><code>${esc(i.label)}</code></b><em>${esc(i.why)}</em></span>
        </label>`).join('')}
    </div>

    <h4 class="sec">3 &mdash; will Postgres actually use it?</h4>
    <p class="controls" id="pl-pred">
      <button class="code" data-p="index">yes, an index scan</button>
      <button class="code" data-p="seq">no, it will scan the table</button>
    </p>

    <p class="controls">
      <button class="primary" id="pl-go" disabled>build it and read the plan</button>
    </p>
    <div id="pl-out"></div>`;

  const el = (q) => body.querySelector(q);
  const out = el('#pl-out');
  const go = el('#pl-go');
  let target = setup.hot;
  let predicted = null;

  el('#pl-target').addEventListener('click', (e) => {
    const b = e.target.closest('.code');
    if (!b) return;
    target = b.dataset.t;
    for (const x of el('#pl-target').querySelectorAll('.code')) x.classList.toggle('on', x === b);
  });

  el('#pl-pred').addEventListener('click', (e) => {
    const b = e.target.closest('.code');
    if (!b) return;
    predicted = b.dataset.p;
    for (const x of el('#pl-pred').querySelectorAll('.code')) x.classList.toggle('on', x === b);
    go.disabled = false;
  });

  go.addEventListener('click', async () => {
    go.disabled = true;
    const index_id = body.querySelector('input[name=pl]:checked').value;
    try {
      const d = await post('/api/db/plan/run', {
        session_id: state.sessionId,
        player: state.player,
        index_id,
        target,
        predicted_node: predicted,
      }, 'database');

      runs.push(d);
      out.innerHTML = report(d, predicted) + out.innerHTML;

      // The lesson lands once they have seen an index correctly ignored AND one used.
      const ignored = runs.some((r) => r.index_id !== 'none' && !r.used_index);
      const used = runs.some((r) => r.used_index);
      if (ignored && used && !settled) {
        settled = true;
        addScore(160);
        finishTask(ctx);
        out.insertAdjacentHTML('afterbegin', `
          <div class="result good">
            <h4>that is the whole lesson</h4>
            <p class="why">You have now seen Postgres use an index and, for a different
              query on the same table, correctly refuse to. An index is an option the
              planner may take, not an instruction it must obey.</p>
          </div>`);
      } else {
        go.disabled = false;
      }
    } catch (err) {
      go.disabled = false;
      out.innerHTML = (err instanceof ApiError ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`)
        + out.innerHTML;
    }
  });

  return { close: () => {} };
}

function report(d, predicted) {
  const ok = d.predicted_ok;
  const est = d.planned_rows;
  const act = d.actual_rows;
  const off = est && act ? (act / Math.max(1, est)) : null;
  return `
    <div class="result ${ok ? 'good' : 'bad'}">
      <h4>${esc(d.node)} &mdash; index ${d.used_index ? 'used' : 'ignored'}</h4>
      <p class="why">You said it ${predicted === 'index' ? 'would' : 'would not'} use
        <code>${esc(d.index_label)}</code> for
        <code>kind = '${esc(d.target)}'</code> &mdash; ${ok ? 'right' : 'wrong'}.
        Execution ${esc(d.exec_ms)} ms.</p>
      <p class="why">Planner estimated <b>${esc(est)}</b> rows, actually found
        <b>${esc(act)}</b>${off && (off > 1.5 || off < 0.66)
          ? ` &mdash; out by ${off.toFixed(1)}x, which is what drove the choice`
          : ''}.</p>
      <pre class="verbatim">${esc(d.plan_json)}</pre>
    </div>`;
}

register('plan', mount);
