// STORAGE BAY -- Cloud Storage.
//
// A budget, four crates, three shelves with real prices. Every drop is a real upload
// with that storage class, and the running total is what tells you whether you were
// right. No answers up front: the manifest and the price list are enough to work it out.

import { get, post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const CRATE_ART = ['crate_cyan', 'crate_orange', 'crate_purple'];

// Totals are money and want two decimals; per-GiB rates are fractions of a cent and
// would round to $0.00, which would make the sum impossible to do.
const usd = (n) => `$${n.toFixed(2)}`;
const rate = (n) => `$${n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;

async function mount(body, ctx) {
  let m;
  try {
    m = await get('/api/storage/crates', { room: 'storage_bay' });
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">budget</span><span class="v cyan">${usd(m.budget_usd)}</span></div>
      <div class="stat"><span class="k">committed</span><span class="v" id="sb-spent">$0.00</span></div>
      <div class="stat"><span class="k">stowed</span><span class="v" id="sb-count">0 / ${m.crates.length}</span></div>
    </div>
    <div class="bar"><i id="sb-bar" style="width:0%"></i></div>

    <div class="crates" id="sb-crates">
      ${m.crates.map((c, i) => `
        <div class="crate" draggable="true" data-id="${esc(c.id)}">
          <img src="/assets/${CRATE_ART[i % CRATE_ART.length]}.png" alt="">
          <span>
            <b>${esc(c.label)}</b>
            <em>${c.size_gib} GiB · ${c.reads_per_month} reads/mo · keep ${c.keep_months} mo</em>
          </span>
        </div>`).join('')}
    </div>

    <div class="shelves">
      ${m.shelves.map((s) => `
        <div class="shelf" data-shelf="${esc(s.name)}">
          <h4>${esc(s.name)}</h4>
          <p>${rate(s.storage_per_gib_month)}/GiB/mo</p>
          <p>${s.retrieval_per_gib ? `${rate(s.retrieval_per_gib)}/GiB read` : 'free reads'}</p>
          <p>${s.min_months ? `${s.min_months} mo minimum` : 'no minimum'}</p>
        </div>`).join('')}
    </div>
    <p class="price-note">List prices, ${esc(m.currency)}, europe-west2, ${esc(m.prices_as_of)} — ${esc(m.prices_source)}</p>
    <div id="sb-out"></div>`;

  const spentEl = body.querySelector('#sb-spent');
  const countEl = body.querySelector('#sb-count');
  const barEl = body.querySelector('#sb-bar');
  const out = body.querySelector('#sb-out');

  let dragging = null;
  let spent = 0;
  let done = 0;

  body.querySelectorAll('.crate').forEach((el) => {
    el.addEventListener('dragstart', () => { dragging = el; el.classList.add('dragging'); });
    el.addEventListener('dragend', () => { el.classList.remove('dragging'); dragging = null; });
  });

  body.querySelectorAll('.shelf').forEach((shelf) => {
    shelf.addEventListener('dragover', (e) => { e.preventDefault(); shelf.classList.add('hot'); });
    shelf.addEventListener('dragleave', () => shelf.classList.remove('hot'));
    shelf.addEventListener('drop', async (e) => {
      e.preventDefault();
      shelf.classList.remove('hot');
      const crate = dragging;
      if (!crate || crate.classList.contains('done')) return;
      crate.classList.add('done');
      crate.setAttribute('draggable', 'false');

      try {
        const d = await post('/api/storage/crate', {
          session_id: state.sessionId,
          player: state.player,
          crate_id: crate.dataset.id,
          shelf: shelf.dataset.shelf,
        }, 'storage_bay');

        spent += d.cost_usd;
        done += 1;
        addScore(d.score_delta);

        spentEl.textContent = usd(spent);
        spentEl.className = `v ${spent > m.budget_usd ? 'bad' : 'good'}`;
        countEl.textContent = `${done} / ${m.crates.length}`;
        const pct = Math.min(100, (spent / m.budget_usd) * 100);
        barEl.style.width = `${pct}%`;
        barEl.className = spent > m.budget_usd ? 'bad' : pct > 80 ? 'warn' : 'good';

        out.insertAdjacentHTML('afterbegin', card(d, shelf.dataset.shelf));

        if (done === m.crates.length) finish();
      } catch (err) {
        crate.classList.remove('done');
        crate.setAttribute('draggable', 'true');
        out.insertAdjacentHTML('afterbegin', err instanceof ApiError
          ? offlineBlock(err)
          : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`);
      }
    });
  });

  function finish() {
    const under = spent <= m.budget_usd;
    if (under) finishTask(ctx);
    out.insertAdjacentHTML('afterbegin', `
      <div class="result ${under ? 'good' : 'bad'}">
        <h4>${under
          ? `stowed for ${usd(spent)} — under budget`
          : `over budget by ${usd(spent - m.budget_usd)}`}</h4>
        <p class="why">${under
          ? 'Every crate on its cheapest shelf. Press Tab to see the uploads.'
          : 'Walk out and back in to re-stow. The uploads already happened either way.'}</p>
      </div>`);
  }

  return null;
}

function card(d, shelf) {
  const o = d.object;
  return `
    <div class="result ${d.correct ? 'good' : 'bad'}">
      <h4>${esc(shelf)} &nbsp;${usd(d.cost_usd)}${
        d.correct ? '' : ` &nbsp;— ${esc(d.best_shelf)} would have cost ${usd(d.best_cost_usd)}`}</h4>
      <dl class="kv">
        <dt>object</dt><dd>gs://${esc(o.bucket)}/${esc(o.name)}</dd>
        <dt>storageClass</dt><dd>${esc(o.storage_class)}</dd>
        <dt>generation</dt><dd>${esc(o.generation)}</dd>
        <dt>upload</dt><dd>${d.latency_ms} ms</dd>
      </dl>
    </div>`;
}

register('stow', mount);
