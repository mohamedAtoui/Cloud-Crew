// CREW LOG -- what a read costs.
//
// Two ways to answer "how many rows are there". Both return the same number. One bills
// you for every document it touched, the other bills per thousand index entries and
// rounds up from one. Nothing else in the game makes Firestore's cost model visible,
// and it is the line item that surprises people on their first invoice.
//
// You predict the billed reads before running either. The interesting part is that the
// cheap one is often the *slower* one, so latency is a bad proxy for cost.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const ROWS = 60;

async function mount(body, ctx) {
  body.innerHTML = `
    <p class="blurb">The relay holds <b>${ROWS}</b> rows for this run. Count them twice:
      once by streaming the query, once with the <code>count()</code> aggregation.</p>

    <h4 class="sec">Before you run them &mdash; how many document reads will each be billed?</h4>
    <div class="predict">
      <label>streaming <input type="number" id="ty-p-stream" min="0" max="9999" placeholder="?"></label>
      <label>count() <input type="number" id="ty-p-agg" min="0" max="9999" placeholder="?"></label>
      <button id="ty-lock">lock it in</button>
    </div>

    <div class="readout" id="ty-readout" hidden>
      <div class="stat"><span class="k">streaming</span>
        <span class="v" id="ty-stream">&mdash;</span><span class="sub" id="ty-stream-ms"></span></div>
      <div class="stat"><span class="k">count()</span>
        <span class="v" id="ty-agg">&mdash;</span><span class="sub" id="ty-agg-ms"></span></div>
      <div class="stat"><span class="k">ratio</span>
        <span class="v" id="ty-ratio">&mdash;</span><span class="sub">billed reads</span></div>
    </div>

    <p class="controls">
      <button id="ty-run-stream" disabled>stream the query</button>
      <button id="ty-run-agg" disabled>run count()</button>
    </p>
    <div id="ty-out"></div>`;

  const el = (q) => body.querySelector(q);
  const out = el('#ty-out');
  const seed = async () => {
    // The rows have to exist before they can be counted. Real writes, same endpoint
    // mission 01 uses.
    await post('/api/crewlog/flush',
      { session_id: state.sessionId, player: state.player, rows: ROWS }, 'crew_log');
  };

  let predicted = null;
  let results = {};
  let settled = false;

  el('#ty-lock').addEventListener('click', async () => {
    const s = Number(el('#ty-p-stream').value);
    const a = Number(el('#ty-p-agg').value);
    if (!Number.isFinite(s) || !Number.isFinite(a) || (!s && !a)) return;
    predicted = { stream: s, aggregate: a };
    el('#ty-lock').disabled = true;
    el('#ty-p-stream').disabled = true;
    el('#ty-p-agg').disabled = true;
    el('#ty-readout').hidden = false;
    out.innerHTML = `<div class="result"><h4>seeding ${ROWS} real rows&hellip;</h4></div>`;
    try {
      await seed();
      el('#ty-run-stream').disabled = false;
      el('#ty-run-agg').disabled = false;
      out.innerHTML = '';
    } catch (err) {
      out.innerHTML = err instanceof ApiError ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
    }
  });

  const run = async (mode) => {
    const btn = el(mode === 'stream' ? '#ty-run-stream' : '#ty-run-agg');
    btn.disabled = true;
    try {
      const d = await post('/api/crewlog/tally',
        { session_id: state.sessionId, player: state.player, mode }, 'crew_log');
      results[mode] = d;
      el(`#ty-${mode === 'stream' ? 'stream' : 'agg'}`).textContent = `${d.billed_reads}`;
      el(`#ty-${mode === 'stream' ? 'stream' : 'agg'}-ms`).textContent =
        `${d.count} rows · ${d.latency_ms} ms`;

      if (results.stream && results.aggregate) finish();
    } catch (err) {
      btn.disabled = false;
      out.innerHTML = err instanceof ApiError ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
    }
  };

  el('#ty-run-stream').addEventListener('click', () => run('stream'));
  el('#ty-run-agg').addEventListener('click', () => run('aggregate'));

  function finish() {
    if (settled) return;
    settled = true;
    const s = results.stream;
    const a = results.aggregate;
    const ratio = (s.billed_reads / a.billed_reads);
    el('#ty-ratio').textContent = `${ratio.toFixed(0)}x`;
    el('#ty-ratio').className = 'v good';

    const close = (p, real) => Math.abs(p - real) <= Math.max(2, real * 0.25);
    const rightStream = close(predicted.stream, s.billed_reads);
    const rightAgg = close(predicted.aggregate, a.billed_reads);
    const both = rightStream && rightAgg;

    const slower = a.latency_ms > s.latency_ms;
    out.innerHTML = `
      <div class="result ${both ? 'good' : ''}">
        <h4>${s.billed_reads} reads versus ${a.billed_reads}, for the same number</h4>
        <p class="why">You predicted ${esc(predicted.stream)} and ${esc(predicted.aggregate)} &mdash;
          streaming ${rightStream ? 'right' : 'wrong'}, count() ${rightAgg ? 'right' : 'wrong'}.
          Streaming bills a read per document it returns. The aggregation bills per
          thousand index entries scanned, with a floor of one.</p>
        ${slower ? `<p class="why">Note the clock: count() took
          ${a.latency_ms} ms against streaming's ${s.latency_ms} ms. The cheap one was the
          slower one. Latency is not a proxy for cost.</p>` : ''}
      </div>`;

    addScore(120 + (both ? 60 : 0));
    finishTask(ctx);
  }

  return { close: () => {} };
}

register('tally', mount);
