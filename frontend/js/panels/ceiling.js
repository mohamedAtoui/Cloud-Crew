// REACTOR -- read the spec sheet, then find the wall.
//
// The spec comes from the Cloud Run Admin API, live, so this deck teaches the
// deployment that exists rather than numbers restated from our source. Read it, do the
// arithmetic, commit to an answer, then fire the burst and let Google settle it.
//
// The trap is the obvious answer: fire twelve requests and you do not get twelve
// containers. Concurrency 1 means one request per container, max-instances 5 means the
// sixth concurrent request has nowhere to go, and the difference comes back as real
// refusals.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const BURST = 12;

async function mount(body, ctx) {
  let d;
  try {
    d = await post('/api/reactor/spec',
      { session_id: state.sessionId, player: state.player }, 'reactor');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  if (d.environment === 'local') {
    body.innerHTML = `
      <div class="result bad">
        <h4>no revision to read</h4>
        <p class="why">${esc(d.why)}</p>
      </div>`;
    return null;
  }

  const spec = d.spec;
  body.innerHTML = `
    <p class="blurb">Read live from
      <code>run.projects.locations.services.get</code> &mdash; revision
      <b>${esc(spec.revision || 'unknown')}</b>.</p>

    <div class="readout">
      <div class="stat"><span class="k">concurrency</span>
        <span class="v cyan">${esc(spec.concurrency ?? '?')}</span>
        <span class="sub">requests per container</span></div>
      <div class="stat"><span class="k">max instances</span>
        <span class="v cyan">${esc(spec.max_instances ?? '?')}</span></div>
      <div class="stat"><span class="k">min instances</span>
        <span class="v">${esc(spec.min_instances ?? 0)}</span>
        <span class="sub">kept warm</span></div>
      <div class="stat"><span class="k">timeout</span>
        <span class="v">${esc(spec.timeout ?? '?')}</span></div>
    </div>

    <h4 class="sec">Fire ${BURST} requests at once. What happens?</h4>
    <div class="predict">
      <label>containers serving
        <input type="number" id="ce-inst" min="0" max="64" placeholder="?"></label>
      <label>requests shed
        <input type="number" id="ce-shed" min="0" max="64" placeholder="?"></label>
    </div>

    <p class="controls">
      <button class="primary" id="ce-go">commit and fire &times;${BURST}</button>
    </p>
    <div id="ce-out"></div>`;

  const el = (q) => body.querySelector(q);
  const out = el('#ce-out');
  const go = el('#ce-go');
  let settled = false;

  go.addEventListener('click', async () => {
    const predInst = Number(el('#ce-inst').value);
    const predShed = Number(el('#ce-shed').value);
    if (!Number.isFinite(predInst) || !Number.isFinite(predShed)) return;

    go.disabled = true;
    out.innerHTML = `<div class="result"><h4>firing&hellip;</h4></div>`;
    window.dispatchEvent(new Event('cc:shake'));

    // Parallelism has to come from the browser: the container serving this panel can
    // only ever be one instance, so it cannot burst against itself.
    const results = await Promise.allSettled(
      Array.from({ length: BURST }, () => post('/api/reactor/ping',
        { session_id: state.sessionId, player: state.player }, 'reactor')),
    );
    const shed = results.filter((r) => r.status === 'rejected').length;

    try {
      const g = await post('/api/reactor/ceiling', {
        session_id: state.sessionId,
        player: state.player,
        fired: BURST,
        predicted_instances: predInst,
        predicted_shed: predShed,
      }, 'reactor');

      out.innerHTML = `
        <div class="result ${g.passed ? 'good' : 'bad'}">
          <h4>${g.real_instances} container${g.real_instances === 1 ? '' : 's'},
            ${shed} refused</h4>
          <p class="why">You said ${esc(predInst)} container${predInst === 1 ? '' : 's'}
            and ${esc(predShed)} shed &mdash; containers
            ${g.instances_ok ? 'right' : 'wrong'}, shedding
            ${g.shed_ok ? 'right' : 'wrong'}.</p>
          <p class="why">At concurrency ${esc(spec.concurrency)} each container takes
            ${esc(spec.concurrency)} request at a time, so ${BURST} at once wants
            ${BURST} of them &mdash; and max-instances ${esc(spec.max_instances)} is a
            hard ceiling. Everything above it queues, then gets refused.</p>
          <div class="instances">${g.instances.map((i) =>
            `<span class="chip">${esc(short(i))}</span>`).join('')}</div>
        </div>`;

      if (g.passed && !settled) {
        settled = true;
        addScore(g.score_delta);
        finishTask(ctx);
      } else {
        go.disabled = false;
      }
    } catch (err) {
      go.disabled = false;
      out.innerHTML = err instanceof ApiError ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
    }
  });

  return { close: () => {} };
}

const short = (id) => (id.length > 16 ? `${id.slice(0, 6)}…${id.slice(-5)}` : id);

register('ceiling', mount);
