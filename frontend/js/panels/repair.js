// DATABASE -- Cloud SQL. The roster query returns rows. They are the wrong rows.
//
// Pick the join condition. The query is assembled server-side from that choice and run
// against real Postgres, then compared to the reference result set.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

async function mount(body, ctx) {
  body.innerHTML = '<p class="blurb">Opening the deck&hellip;</p>';

  let deck;
  try {
    deck = await post('/api/db/open',
      { session_id: state.sessionId, player: state.player }, 'database');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">connect</span><span class="v">${deck.connect_ms}<span class="sub">ms</span></span></div>
      <div class="stat"><span class="k">rows back</span><span class="v" id="rp-rows">—</span></div>
      <div class="stat"><span class="k">attempts</span><span class="v" id="rp-n">0 / 2</span></div>
    </div>
    <pre class="sqlstrip">SELECT r.name, d.label
  FROM roster r
  JOIN decks  d ON <b id="rp-frag">?</b>
 ORDER BY r.name</pre>
    <div class="frags" id="rp-frags">
      ${deck.fragments.map((f) => `
        <button class="frag" data-id="${esc(f.id)}">${esc(f.text)}</button>`).join('')}
    </div>
    <div id="rp-out"></div>`;

  const rowsEl = body.querySelector('#rp-rows');
  const nEl = body.querySelector('#rp-n');
  const fragEl = body.querySelector('#rp-frag');
  const out = body.querySelector('#rp-out');
  let tries = 0;

  body.querySelector('#rp-frags').addEventListener('click', async (e) => {
    const btn = e.target.closest('.frag');
    if (!btn || tries >= 2) return;
    body.querySelectorAll('.frag').forEach((b) => b.classList.toggle('on', b === btn));
    fragEl.textContent = btn.textContent;
    body.querySelectorAll('.frag').forEach((b) => { b.disabled = true; });

    try {
      const d = await post('/api/db/run', {
        session_id: state.sessionId, player: state.player, fragment_id: btn.dataset.id,
      }, 'database');

      tries += 1;
      nEl.textContent = `${tries} / 2`;
      rowsEl.textContent = String(d.rowcount);
      rowsEl.className = `v ${d.correct ? 'good' : 'bad'}`;

      out.innerHTML = `
        <div class="result ${d.correct ? 'good' : 'bad'}">
          <h4>${d.rowcount} rows in ${d.latency_ms} ms${d.correct ? '' : ` — expected ${d.expected_rowcount}`}</h4>
          <dl class="kv">${d.rows.map((r) => `<dt>${esc(r[0])}</dt><dd>${esc(r[1])}</dd>`).join('')}</dl>
          <p class="why">${d.correct
            ? 'Matches the reference result set.'
            : 'No error, no warning — just a different question answered.'}</p>
        </div>`;

      if (d.correct) {
        addScore(d.score_delta);
        finishTask(ctx);
      } else if (tries < 2) {
        body.querySelectorAll('.frag').forEach((b) => { b.disabled = false; });
      }
    } catch (err) {
      out.innerHTML = err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
      body.querySelectorAll('.frag').forEach((b) => { b.disabled = false; });
    }
  });

  return null;
}

register('repair', mount);
