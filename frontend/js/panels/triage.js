// REACTOR -- reading the wreckage.
//
// The game makes five calls it knows will fail, in five different ways, and hands you
// what actually came back. Sorting them is the skill: 403 and 404 look alike until you
// notice one says you may not and the other says there is nothing there.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

async function mount(body, ctx) {
  body.innerHTML = '<p class="blurb">Dealing five real failures&hellip;</p>';

  let deal;
  try {
    deal = await post('/api/reactor/triage/deal',
      { session_id: state.sessionId, player: state.player }, 'reactor');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  const picks = {};

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">stamped</span><span class="v" id="tr-n">0 / ${deal.cards.length}</span></div>
      <div class="stat"><span class="k">right</span><span class="v" id="tr-right">—</span><span class="sub">4 of 5 to pass</span></div>
    </div>
    ${deal.cards.map((c) => `
      <div class="tcard" data-card="${esc(c.card)}">
        <pre class="verbatim">${esc(c.verbatim)}</pre>
        <div class="causes">
          ${deal.causes.map((k) => `
            <button class="cause" data-card="${esc(c.card)}" data-cause="${esc(k.id)}">${esc(k.label)}</button>`).join('')}
        </div>
      </div>`).join('')}
    <p class="controls" style="margin-top:14px">
      <button class="primary big" id="tr-go" disabled>stamp the tickets</button>
    </p>
    <div id="tr-out"></div>`;

  const nEl = body.querySelector('#tr-n');
  const rightEl = body.querySelector('#tr-right');
  const go = body.querySelector('#tr-go');
  const out = body.querySelector('#tr-out');

  body.addEventListener('click', (e) => {
    const btn = e.target.closest('.cause');
    if (!btn) return;
    picks[btn.dataset.card] = btn.dataset.cause;
    body.querySelectorAll(`.cause[data-card="${btn.dataset.card}"]`)
      .forEach((b) => b.classList.toggle('on', b === btn));
    nEl.textContent = `${Object.keys(picks).length} / ${deal.cards.length}`;
    go.disabled = Object.keys(picks).length < deal.cards.length;
  });

  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      const d = await post('/api/reactor/triage/answer', {
        session_id: state.sessionId, player: state.player,
        token: deal.token, answers: picks,
      }, 'reactor');

      rightEl.textContent = `${d.right} / ${d.total}`;
      rightEl.className = `v ${d.correct ? 'good' : 'bad'}`;

      for (const r of d.results) {
        const card = body.querySelector(`.tcard[data-card="${r.card}"]`);
        card.classList.add(r.right ? 'hit' : 'miss');
        if (!r.right) {
          card.querySelector(`.cause[data-cause="${r.actual}"]`)?.classList.add('truth');
        }
      }

      if (d.correct) {
        addScore(d.score_delta);
        finishTask(ctx);
      }
      out.innerHTML = `
        <div class="result ${d.correct ? 'good' : 'bad'}">
          <h4>${d.right} of ${d.total} right</h4>
          <p class="why">${d.correct
            ? 'Every payload above came back from Google during this run.'
            : 'The green outline is what it actually was.'}</p>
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

register('triage', mount);
