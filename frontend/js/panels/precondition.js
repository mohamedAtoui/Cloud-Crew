// STORAGE BAY -- optimistic concurrency.
//
// Two crew are editing one manifest. The deck really performs the competing write, so
// the generation number you are holding really does go stale while you are looking at
// it. Send your edit with no precondition and Cloud Storage accepts it, because as far
// as Google is concerned you asked for exactly that -- and the other edit is gone. The
// deck proves it by reading the object back and showing you what is left.
//
// You predict the status code before each attempt, so the 412 is something you called
// rather than something that happened to you.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const CHOICES = [
  { id: 'stale', label: 'ifGenerationMatch = <the one I was given>',
    hint: 'the generation from when you opened it' },
  { id: 'current', label: 'Re-read, then ifGenerationMatch = <current>',
    hint: 'costs you an extra objects.get' },
  { id: 'zero', label: 'ifGenerationMatch = 0',
    hint: 'only write if the object does not exist' },
  { id: 'none', label: 'No precondition',
    hint: 'whatever is there, overwrite it' },
];

const CODES = ['200', '404', '409', '412'];

async function mount(body, ctx) {
  let opened;
  try {
    opened = await post('/api/storage/manifest/open',
      { session_id: state.sessionId, player: state.player }, 'storage_bay');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  let attempts = 0;
  let settled = false;
  let competing = true;          // the other crew member edits once, on your first try

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">generation you hold</span>
        <span class="v" id="pc-gen">${esc(opened.generation)}</span>
        <span class="sub">from objects.insert</span></div>
      <div class="stat"><span class="k">attempts</span><span class="v" id="pc-tries">0</span></div>
    </div>

    <p class="blurb">The manifest is on the shelf. Your line to add is
      <b>&ldquo;${esc(opened.your_line)}&rdquo;</b>. Somebody else is editing it too.</p>

    <pre class="verbatim" id="pc-text">${esc(opened.text)}</pre>

    <h4 class="sec">1 &mdash; how will you write it?</h4>
    <div class="choices" id="pc-choices">
      ${CHOICES.map((c) => `
        <label class="choice">
          <input type="radio" name="pc" value="${c.id}">
          <span><b>${esc(c.label)}</b><em>${esc(c.hint)}</em></span>
        </label>`).join('')}
    </div>

    <h4 class="sec">2 &mdash; what will Google answer?</h4>
    <p class="controls" id="pc-codes">
      ${CODES.map((c) => `<button class="code" data-code="${c}">${c}</button>`).join('')}
    </p>

    <p class="controls">
      <button class="primary" id="pc-go" disabled>write the manifest</button>
    </p>
    <div id="pc-out"></div>`;

  const el = (q) => body.querySelector(q);
  const out = el('#pc-out');
  const go = el('#pc-go');
  const tries = el('#pc-tries');
  let code = null;

  const ready = () => {
    go.disabled = !(body.querySelector('input[name=pc]:checked') && code);
  };

  el('#pc-choices').addEventListener('change', ready);
  el('#pc-codes').addEventListener('click', (e) => {
    const btn = e.target.closest('.code');
    if (!btn) return;
    code = btn.dataset.code;
    for (const b of body.querySelectorAll('.code')) b.classList.toggle('on', b === btn);
    ready();
  });

  go.addEventListener('click', async () => {
    const choice = body.querySelector('input[name=pc]:checked').value;
    go.disabled = true;
    try {
      const d = await post('/api/storage/manifest/write', {
        session_id: state.sessionId,
        player: state.player,
        precondition: choice,
        predicted_status: code,
        competing,
      }, 'storage_bay');

      competing = false;               // the other edit only lands once
      attempts += 1;
      tries.textContent = String(attempts);
      el('#pc-gen').textContent = d.final_generation;
      el('#pc-text').textContent = d.final_text;

      out.innerHTML = report(d, code);

      if (d.solved && !settled) {
        settled = true;
        const bonus = d.predicted_ok ? 40 : 0;
        addScore(120 + bonus);
        finishTask(ctx);
      } else {
        go.disabled = false;
      }
    } catch (err) {
      go.disabled = false;
      out.innerHTML = err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
    }
  });

  return { close: () => {} };
}

function report(d, predicted) {
  const rows = [];

  rows.push(`<div class="result ${d.code === '200' ? 'good' : 'bad'}">
    <h4>${esc(d.status)}</h4>
    <p class="why">You predicted ${esc(predicted)} &mdash;
      ${d.predicted_ok ? 'right' : 'wrong'}.</p>
    ${d.verbatim ? `<pre class="verbatim">${esc(d.verbatim)}</pre>` : ''}
  </div>`);

  if (d.lost_update) {
    rows.push(`<div class="result error">
      <h4>you destroyed the other edit</h4>
      <p class="why">Cloud Storage did exactly what you asked. Their line is not in the
        object any more, and nothing anywhere reported an error. This is what a
        read-modify-write without a precondition costs.</p>
    </div>`);
  } else if (d.solved) {
    rows.push(`<div class="result good">
      <h4>both edits survived</h4>
      <p class="why">The stale generation got you a 412 instead of a silent overwrite,
        and re-reading gave you a generation that was actually current.</p>
    </div>`);
  } else if (d.code === '412') {
    rows.push(`<div class="result">
      <h4>refused, and that is the point</h4>
      <p class="why">Somebody changed the object since you read it, so Google would not
        take your write. Read it again and try with the generation you get back.</p>
    </div>`);
  }

  return rows.join('');
}

register('precondition', mount);
