// STORAGE BAY -- Cloud Storage. One namespace, every customer on earth.
//
// Type a name and the game really tries to create that bucket. A common name collides
// with somebody else's, created years ago, somewhere you will never see. Anything that
// does get created is deleted in the same request.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const MAX = 6;
const RULES = /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/;

function mount(body, ctx) {
  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">attempts</span><span class="v" id="cl-n">0 / ${MAX}</span></div>
      <div class="stat"><span class="k">status</span><span class="v" id="cl-st">—</span></div>
    </div>
    <p class="controls">
      <span class="mono" style="color:var(--dim)">gs://</span>
      <input id="cl-name" value="backup" maxlength="63" style="max-width:320px">
      <button class="primary" id="cl-go">claim</button>
    </p>
    <p class="price-note" id="cl-rule">lowercase letters, digits, dots, hyphens &middot; 3-63 chars</p>
    <div id="cl-out"></div>`;

  const nEl = body.querySelector('#cl-n');
  const stEl = body.querySelector('#cl-st');
  const name = body.querySelector('#cl-name');
  const rule = body.querySelector('#cl-rule');
  const go = body.querySelector('#cl-go');
  const out = body.querySelector('#cl-out');

  let tries = 0;

  const validate = () => {
    const ok = RULES.test(name.value.trim().toLowerCase()) && !name.value.includes('..');
    rule.style.color = ok ? 'var(--dim)' : 'var(--red)';
    go.disabled = !ok || tries >= MAX;
    return ok;
  };
  name.addEventListener('input', validate);
  validate();

  go.addEventListener('click', async () => {
    if (!validate()) return;
    go.disabled = true;
    try {
      const d = await post('/api/storage/claim', {
        session_id: state.sessionId, player: state.player, name: name.value.trim().toLowerCase(),
      }, 'storage_bay');

      tries += 1;
      nEl.textContent = `${tries} / ${MAX}`;
      stEl.textContent = d.created ? 'FREE' : 'TAKEN';
      stEl.className = `v ${d.created ? 'good' : 'bad'}`;

      out.insertAdjacentHTML('afterbegin', `
        <div class="result ${d.created ? 'good' : 'bad'}">
          <h4>gs://${esc(d.name)} &mdash; ${d.created ? 'created, then deleted' : 'taken'} &middot; ${d.latency_ms} ms</h4>
          ${d.error_verbatim ? `<pre class="verbatim">${esc(d.error_verbatim)}</pre>` : ''}
        </div>`);

      if (d.created) {
        addScore(d.score_delta);
        finishTask(ctx);
      }
    } catch (err) {
      out.insertAdjacentHTML('afterbegin', err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`);
    }
    go.disabled = tries >= MAX;
  });

  return null;
}

register('claim', mount);
