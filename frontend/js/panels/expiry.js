// STORAGE BAY -- Cloud Storage. A signed URL is a bearer token with a clock on it.
//
// Choose a lifetime, mint a real V4 signature, then watch the game fetch the same URL
// twice: once while it is alive and once after it has died. Both fetches are real, and
// what Google says the second time is printed exactly as it arrived.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const MIN_TTL = 4;
const MAX_TTL = 30;

function mount(body, ctx) {
  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">lifetime</span><span class="v cyan" id="ex-ttl">8s</span></div>
      <div class="stat"><span class="k">alive</span><span class="v" id="ex-early">—</span></div>
      <div class="stat"><span class="k">expired</span><span class="v" id="ex-late">—</span></div>
    </div>
    <p class="controls">
      <input type="range" id="ex-range" min="${MIN_TTL}" max="${MAX_TTL}" step="1" value="8">
      <button class="primary" id="ex-go">sign &amp; test</button>
    </p>
    <div class="bar"><i id="ex-bar" style="width:0%"></i></div>
    <div id="ex-out"></div>`;

  const ttlEl = body.querySelector('#ex-ttl');
  const earlyEl = body.querySelector('#ex-early');
  const lateEl = body.querySelector('#ex-late');
  const barEl = body.querySelector('#ex-bar');
  const range = body.querySelector('#ex-range');
  const go = body.querySelector('#ex-go');
  const out = body.querySelector('#ex-out');

  let timer = null;
  range.addEventListener('input', () => { ttlEl.textContent = `${range.value}s`; });

  go.addEventListener('click', async () => {
    go.disabled = true;
    out.innerHTML = '';
    earlyEl.textContent = lateEl.textContent = '—';
    earlyEl.className = lateEl.className = 'v';
    const ttl = Number(range.value);

    try {
      const signed = await post('/api/storage/sign',
        { session_id: state.sessionId, player: state.player, ttl_s: ttl }, 'storage_bay');

      const early = await post('/api/storage/fetch',
        { session_id: state.sessionId, url: signed.url, phase: 'early' }, 'storage_bay');
      earlyEl.textContent = String(early.status);
      earlyEl.className = `v ${early.ok ? 'good' : 'bad'}`;
      out.innerHTML = card('while alive', early);

      // Wait out the player's own clock before the second fetch.
      const deadline = Date.now() + (ttl + 2) * 1000;
      await new Promise((resolve) => {
        timer = setInterval(() => {
          const left = Math.max(0, deadline - Date.now());
          barEl.style.width = `${100 - (left / ((ttl + 2) * 1000)) * 100}%`;
          barEl.className = left ? 'warn' : 'good';
          if (!left) { clearInterval(timer); timer = null; resolve(); }
        }, 100);
      });

      const late = await post('/api/storage/fetch',
        { session_id: state.sessionId, url: signed.url, phase: 'late' }, 'storage_bay');
      lateEl.textContent = String(late.status);
      lateEl.className = `v ${late.ok ? 'bad' : 'good'}`;
      out.insertAdjacentHTML('afterbegin', card('after expiry', late));

      const passed = early.ok && !late.ok;
      if (passed) {
        addScore(120 + Math.max(0, (MAX_TTL - ttl) * 2));   // shorter lifetime scores better
        finishTask(ctx);
        out.insertAdjacentHTML('afterbegin', `
          <div class="result good">
            <h4>lived ${ttl}s, then died</h4>
            <p class="why">Same URL, no credentials attached. Only the clock changed.</p>
          </div>`);
      }
    } catch (err) {
      out.innerHTML = err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
    }
    go.disabled = false;
  });

  return { close: () => timer && clearInterval(timer) };
}

const card = (phase, r) => `
  <div class="result ${r.ok ? 'good' : 'bad'}">
    <h4>${phase} &mdash; ${r.status} &middot; ${r.latency_ms} ms</h4>
    <pre class="verbatim">${esc(r.body_head)}</pre>
  </div>`;

register('expiry', mount);
