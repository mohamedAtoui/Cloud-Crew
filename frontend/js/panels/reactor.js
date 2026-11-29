// REACTOR -- Cloud Run.
//
// Serve the traffic without blowing the latency budget. Every new container Google
// starts has to boot before it can answer, so hammering the button scales you out
// fast and wrecks your average. Going gently keeps requests on warm instances.
//
// That trade -- throughput against cold starts -- is the whole reason min-instances
// exists, and here you feel it in the real numbers rather than reading about it.

import { post, ApiError } from '../api.js';
import * as fb from '../fb.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const TARGET = 40;              // requests to serve
const BUDGET_MS = 400;          // mean round trip allowed
const BURST = 8;
const WINDOW_MS = 60_000;

function mount(body, ctx) {
  const collection = state.config?.collections?.reactor_instances || 'reactor_instances';

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">served</span><span class="v" id="rx-served">0 / ${TARGET}</span></div>
      <div class="stat"><span class="k">mean trip</span><span class="v" id="rx-avg">—</span><span class="sub">budget ${BUDGET_MS} ms</span></div>
      <div class="stat"><span class="k">cold starts</span><span class="v" id="rx-cold">0</span></div>
      <div class="stat"><span class="k">online</span><span class="v" id="rx-online">0</span></div>
    </div>
    <div class="bar"><i id="rx-bar" style="width:0%"></i></div>
    <p class="controls" style="margin-top:16px">
      <button id="rx-one">ping &times;1</button>
      <button class="primary" id="rx-burst">burst &times;${BURST}</button>
    </p>
    <div class="instances" id="rx-chips"></div>
    <div id="rx-out"></div>`;

  const el = (id) => body.querySelector(id);
  const servedEl = el('#rx-served'); const avgEl = el('#rx-avg');
  const coldEl = el('#rx-cold'); const onlineEl = el('#rx-online');
  const barEl = el('#rx-bar'); const chipsEl = el('#rx-chips'); const out = el('#rx-out');
  const oneBtn = el('#rx-one'); const burstBtn = el('#rx-burst');

  const seen = new Map();
  let served = 0;
  let totalMs = 0;
  let cold = 0;
  let settled = false;

  const paint = () => {
    const cutoff = Date.now() - WINDOW_MS;
    const live = [...seen.values()].filter((i) => i.lastSeen >= cutoff);
    onlineEl.textContent = String(live.length);
    chipsEl.innerHTML = live
      .map((i) => `<span class="chip ${i.cold ? 'cold' : ''}">${esc(short(i.id))}</span>`).join('');

    servedEl.textContent = `${served} / ${TARGET}`;
    coldEl.textContent = String(cold);
    coldEl.className = `v ${cold > 3 ? 'bad' : cold ? 'warn' : ''}`;

    const avg = served ? Math.round(totalMs / served) : 0;
    avgEl.textContent = served ? `${avg} ms` : '—';
    avgEl.className = `v ${!served ? '' : avg <= BUDGET_MS ? 'good' : 'bad'}`;

    barEl.style.width = `${Math.min(100, (served / TARGET) * 100)}%`;
    barEl.className = served && avg > BUDGET_MS ? 'bad' : 'good';
  };

  const timer = setInterval(paint, 1000);

  const unsub = fb.listen(collection, { orderField: 'last_seen', max: 25 }, (docs) => {
    for (const d of docs) {
      const prev = seen.get(d.instance_id);
      seen.set(d.instance_id, {
        id: d.instance_id,
        lastSeen: d.last_seen?.toMillis?.() ?? Date.now(),
        cold: prev?.cold ?? Boolean(d.cold_start_at),
      });
    }
    paint();
  });

  /** One request, timed end to end -- container boot included, which is the point. */
  async function ping() {
    const t0 = performance.now();
    const d = await post('/api/reactor/ping',
      { session_id: state.sessionId, player: state.player }, 'reactor');
    const ms = performance.now() - t0;

    served += 1;
    totalMs += ms;
    if (d.cold_start) cold += 1;

    const prev = seen.get(d.instance_id);
    seen.set(d.instance_id, {
      id: d.instance_id, lastSeen: Date.now(), cold: prev?.cold || d.cold_start,
    });
    return d;
  }

  async function run(n) {
    oneBtn.disabled = burstBtn.disabled = true;
    if (n > 1) window.dispatchEvent(new Event('cc:shake'));

    const results = await Promise.allSettled(Array.from({ length: n }, ping));
    paint();

    const failed = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
    if (failed.length === results.length) {
      out.innerHTML = failed[0] instanceof ApiError
        ? offlineBlock(failed[0])
        : `<div class="result error"><pre class="verbatim">${esc(failed[0]?.message)}</pre></div>`;
    } else if (results.some((r) => r.value?.environment === 'local')) {
      out.innerHTML = note('bad', 'no autoscaler here',
        'One process answers everything locally. Deploy to see cold starts.');
    } else {
      const away = failed.filter((e) => e?.kind === 'no_available_instance').length;
      if (away) out.innerHTML = note('bad', `${away} shed`, 'max-instances reached.');
    }

    oneBtn.disabled = burstBtn.disabled = false;
    if (served >= TARGET && !settled) finish();
  }

  oneBtn.addEventListener('click', () => run(1));
  burstBtn.addEventListener('click', () => run(BURST));

  async function finish() {
    settled = true;
    oneBtn.disabled = burstBtn.disabled = true;
    const avg = Math.round(totalMs / served);
    const ok = avg <= BUDGET_MS;

    try {
      const d = await post('/api/reactor/complete',
        { session_id: state.sessionId, player: state.player }, 'reactor');
      if (ok) {
        addScore(d.score_delta);
        finishTask(ctx);
        out.innerHTML = note('good', `${avg} ms mean &nbsp;+${d.score_delta} pts`,
          `${cold} cold start${cold === 1 ? '' : 's'} across ${d.distinct_instances} containers.`);
      } else {
        out.innerHTML = note('bad', `${avg} ms mean — over budget`,
          `${cold} cold starts cost you it. Every container Google adds has to boot first. Re-enter to retry.`);
      }
    } catch (err) {
      settled = false;
      oneBtn.disabled = burstBtn.disabled = false;
      out.innerHTML = err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
    }
  }

  return { close: () => { clearInterval(timer); unsub(); } };
}

const note = (kind, title, why) =>
  `<div class="result ${kind}"><h4>${title}</h4><p class="why">${why}</p></div>`;

const short = (id) => (id.length > 16 ? `${id.slice(0, 6)}…${id.slice(-5)}` : id);

register('surge', mount);
