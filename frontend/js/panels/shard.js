// CREW LOG -- Firestore. Find the shape of the latency curve by measuring it.
//
// Pick a chunk size; the game really commits that many batches and times them. Small
// chunks mean many round trips and a slow total. There is no magic number to recall.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const ROWS = 600;
const TARGET = 800;

function mount(body, ctx) {
  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">rows</span><span class="v cyan">${ROWS}</span></div>
      <div class="stat"><span class="k">commits</span><span class="v" id="sh-commits">12</span></div>
      <div class="stat"><span class="k">total</span><span class="v" id="sh-ms">—</span><span class="sub">under ${TARGET} ms</span></div>
    </div>
    <p class="controls">
      <label class="dial-label">chunk <b id="sh-size">50</b></label>
      <input type="range" id="sh-range" min="25" max="600" step="25" value="50">
      <button class="primary" id="sh-go">commit</button>
    </p>
    <div class="stack" id="sh-stack"></div>
    <div id="sh-out"></div>`;

  const sizeEl = body.querySelector('#sh-size');
  const commitsEl = body.querySelector('#sh-commits');
  const msEl = body.querySelector('#sh-ms');
  const stackEl = body.querySelector('#sh-stack');
  const range = body.querySelector('#sh-range');
  const go = body.querySelector('#sh-go');
  const out = body.querySelector('#sh-out');

  // The stack splits visibly as the number changes, so the trade is legible before
  // anything is sent.
  const paint = () => {
    const size = Number(range.value);
    const commits = Math.ceil(ROWS / size);
    sizeEl.textContent = String(size);
    commitsEl.textContent = String(commits);
    commitsEl.className = `v ${commits > 6 ? 'bad' : commits > 2 ? 'warn' : 'good'}`;
    stackEl.innerHTML = Array.from({ length: commits }, (_, i) => {
      const rows = Math.min(size, ROWS - i * size);
      return `<span class="blk" style="flex:${rows}">${rows}</span>`;
    }).join('');
  };
  range.addEventListener('input', paint);
  paint();

  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      const d = await post('/api/crewlog/chunk', {
        session_id: state.sessionId, player: state.player,
        rows: ROWS, chunk_size: Number(range.value),
      }, 'crew_log');

      msEl.textContent = `${d.latency_ms} ms`;
      msEl.className = `v ${d.correct ? 'good' : 'bad'}`;

      if (d.correct) {
        addScore(d.score_delta);
        finishTask(ctx);
      }
      out.innerHTML = `
        <div class="result ${d.correct ? 'good' : 'bad'}">
          <h4>${d.commits_ok} commit${d.commits_ok === 1 ? '' : 's'}, ${d.latency_ms} ms</h4>
          <p class="why">${d.correct
            ? `${(d.latency_ms / ROWS).toFixed(2)} ms per row.`
            : `Target is ${d.target_ms} ms. Fewer round trips.`}</p>
          ${d.error_verbatim ? `<pre class="verbatim">${esc(d.error_verbatim)}</pre>` : ''}
        </div>`;
    } catch (err) {
      out.innerHTML = err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
    }
    go.disabled = false;
  });

  return null;
}

register('shard', mount);
