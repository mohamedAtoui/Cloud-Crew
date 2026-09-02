// CREW LOG -- Firestore.
//
// Sixty rows, one closing relay window. Send them one at a time and you pay a network
// round trip per row, and the clock beats you. Commit them as a batch and the whole
// lot goes in a single request.
//
// Nothing here is rigged: both buttons hit real Firestore and the timer is spent on
// real latency.

import { post, ApiError } from '../api.js';
import * as fb from '../fb.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const ROWS = 60;
const WINDOW_S = 6;

function mount(body, ctx) {
  const collection = state.config?.collections?.crew_reports || 'crew_reports';

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">relay</span><span class="v cyan" id="cl-clock">${WINDOW_S}.0s</span></div>
      <div class="stat"><span class="k">flushed</span><span class="v" id="cl-count">0 / ${ROWS}</span></div>
      <div class="stat"><span class="k">last trip</span><span class="v" id="cl-ms">—</span></div>
    </div>
    <div class="bar"><i id="cl-bar" style="width:100%"></i></div>
    <p class="controls" style="margin-top:16px">
      <button id="cl-one">send 1 row</button>
      <button class="primary" id="cl-batch">commit ${ROWS} rows</button>
    </p>
    <div class="mirror" id="cl-mirror">
      <p class="why" style="margin:0">${
        fb.ready() ? 'listening&hellip;' : 'web SDK not configured — writes are still real.'
      }</p>
    </div>
    <div id="cl-out"></div>`;

  const el = (id) => body.querySelector(id);
  const clockEl = el('#cl-clock'); const countEl = el('#cl-count'); const msEl = el('#cl-ms');
  const barEl = el('#cl-bar'); const mirror = el('#cl-mirror'); const out = el('#cl-out');
  const oneBtn = el('#cl-one'); const batchBtn = el('#cl-batch');

  let flushed = 0;
  let over = false;
  let started = false;
  let deadline = 0;

  const tick = () => {
    if (!started || over) return;
    const left = Math.max(0, (deadline - performance.now()) / 1000);
    clockEl.textContent = `${left.toFixed(1)}s`;
    clockEl.className = `v ${left <= 1.5 ? 'bad' : left <= 3 ? 'warn' : 'cyan'}`;
    barEl.style.width = `${(left / WINDOW_S) * 100}%`;
    barEl.className = left <= 1.5 ? 'bad' : left <= 3 ? 'warn' : '';
    if (left <= 0) {
      over = true;
      oneBtn.disabled = batchBtn.disabled = true;
      out.innerHTML = note('bad', `window closed — ${flushed} of ${ROWS}`,
        'One request per row does not fit. Re-enter and try the other button.');
    }
  };
  const timer = setInterval(tick, 80);

  const startClock = () => {
    if (started) return;
    started = true;
    deadline = performance.now() + WINDOW_S * 1000;
  };

  let known = new Set();
  let first = true;
  const unsub = fb.listen(collection, { orderField: 'ts', max: 5 }, (docs) => {
    mirror.innerHTML = docs.length
      ? docs.map((d) => `<div class="entry ${!first && !known.has(d.id) ? 'fresh' : ''}">
          <div class="who">${esc(d.player || 'crew')}</div><div>${esc(d.text || '')}</div>
        </div>`).join('')
      : '<p class="why" style="margin:0">nothing logged yet</p>';
    known = new Set(docs.map((d) => d.id));
    first = false;
  });

  async function send(path, payload, rows) {
    startClock();
    oneBtn.disabled = batchBtn.disabled = true;
    try {
      const d = await post(path, { session_id: state.sessionId, player: state.player, ...payload },
        'crew_log');
      flushed += rows;
      msEl.textContent = `${d.latency_ms} ms`;
      countEl.textContent = `${Math.min(flushed, ROWS)} / ${ROWS}`;
      countEl.className = `v ${flushed >= ROWS ? 'good' : 'warn'}`;

      if (flushed >= ROWS && !over) {
        over = true;
        clearInterval(timer);
        const left = Math.max(0, (deadline - performance.now()) / 1000);
        addScore(d.score_delta ?? 0);
        finishTask(ctx);
        out.innerHTML = note('good', `${ROWS} rows in ${d.latency_ms} ms`,
          `${d.per_row_ms ?? '—'} ms per row, ${left.toFixed(1)}s to spare. One request carried all of them.`);
        return;
      }
    } catch (err) {
      out.innerHTML = err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
    }
    oneBtn.disabled = batchBtn.disabled = over;
  }

  oneBtn.addEventListener('click', () => send('/api/crewlog/report', { text: `row ${flushed + 1}` }, 1));
  batchBtn.addEventListener('click', () => send('/api/crewlog/flush', { rows: ROWS }, ROWS));

  return { close: () => { clearInterval(timer); unsub(); } };
}

const note = (kind, title, why) =>
  `<div class="result ${kind}"><h4>${title}</h4><p class="why">${why}</p></div>`;

register('flush', mount);
