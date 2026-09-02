// COMMS RELAY -- at-least-once, and what "at least" costs you.
//
// Five messages, two of them corrupt. Ack the good ones and they are gone. Nack the
// poison and it comes straight back, again and again, with deliveryAttempt climbing --
// until the dead-letter policy catches it at five and moves it somewhere you can look
// at it without it blocking the queue.
//
// The thing worth internalising: Pub/Sub cannot tell a subscriber that nacked from one
// that crashed. Both just failed to ack. Redelivery is not an error path, it is the
// normal one.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

async function mount(body, ctx) {
  body.innerHTML = `<p class="blurb">Building the tubes and publishing five messages&hellip;</p>`;

  let open;
  try {
    open = await post('/api/comms/open',
      { session_id: state.sessionId, player: state.player }, 'comms');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  let settled = false;
  let round = 0;

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">ack deadline</span>
        <span class="v">${esc(open.ack_deadline_s)}s</span></div>
      <div class="stat"><span class="k">dead-letter after</span>
        <span class="v">${esc(open.max_delivery_attempts)}</span>
        <span class="sub">delivery attempts</span></div>
      <div class="stat"><span class="k">pulls</span><span class="v" id="dl-round">0</span></div>
    </div>

    <p class="blurb">Ack what you can process. Nack what you cannot. Whatever you nack
      comes back.</p>

    <div id="dl-msgs"></div>
    <p class="controls">
      <button class="primary" id="dl-pull">pull</button>
      <span class="hint" id="dl-hint">settle the messages, then pull again</span>
    </p>
    <div id="dl-dead"></div>
    <div id="dl-out"></div>`;

  const el = (q) => body.querySelector(q);
  const msgsEl = el('#dl-msgs');
  const out = el('#dl-out');
  let current = [];
  const choice = new Map();      // ack_id -> 'ack' | 'nack'

  msgsEl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    choice.set(b.dataset.id, b.dataset.act);
    for (const x of msgsEl.querySelectorAll(`button[data-id="${CSS.escape(b.dataset.id)}"]`)) {
      x.classList.toggle('on', x === b);
    }
  });

  el('#dl-pull').addEventListener('click', async () => {
    const btn = el('#dl-pull');
    btn.disabled = true;
    const ack = [...choice.entries()].filter(([, v]) => v === 'ack').map(([k]) => k);
    const nack = [...choice.entries()].filter(([, v]) => v === 'nack').map(([k]) => k);
    choice.clear();

    try {
      const d = await post('/api/comms/pull', {
        session_id: state.sessionId, player: state.player, ack, nack,
      }, 'comms');

      round += 1;
      el('#dl-round').textContent = String(round);
      current = d.messages;
      render(d);

      if (d.dead_lettered.length && !settled) {
        settled = true;
        addScore(150);
        finishTask(ctx);
        out.innerHTML = `
          <div class="result good">
            <h4>the poison is out of the queue</h4>
            <p class="why">Five failed deliveries and Pub/Sub moved it to the
              dead-letter topic on its own, where it can be inspected without blocking
              anything behind it. That is the whole reason the policy exists: a message
              nobody can process will otherwise be redelivered forever.</p>
          </div>` + out.innerHTML;
      }
    } catch (err) {
      out.innerHTML = (err instanceof ApiError ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`)
        + out.innerHTML;
    } finally {
      btn.disabled = false;
    }
  });

  function render(d) {
    msgsEl.innerHTML = d.messages.length
      ? d.messages.map((m) => `
          <div class="tcard ${m.poison ? 'wrong' : ''}">
            <div class="tcard-head">
              <b>${esc(m.cargo_id)}</b>
              <span class="oracle ${m.delivery_attempt > 1 ? 'no' : 'yes'}">
                delivery attempt ${esc(m.delivery_attempt)}</span>
            </div>
            <p class="target"><code>${esc(m.text)}</code></p>
            <div class="cause">
              <button data-act="ack" data-id="${esc(m.ack_id)}">ack</button>
              <button data-act="nack" data-id="${esc(m.ack_id)}">nack</button>
            </div>
          </div>`).join('')
      : `<div class="result"><h4>nothing in the tube right now</h4>
           <p class="why">Anything you nacked is on its way back. Pull again.</p></div>`;

    el('#dl-dead').innerHTML = d.dead_lettered.length
      ? `<div class="result bad"><h4>dead-lettered: ${d.dead_lettered.map(esc).join(', ')}</h4>
           <p class="why">Delivered ${esc(d.max_delivery_attempts)} times without an ack,
             so Pub/Sub gave up and moved it.</p></div>`
      : '';
  }

  return {
    // Session-scoped topics and subscriptions, cleaned up on the way out.
    close: () => {
      post('/api/comms/close',
        { session_id: state.sessionId, player: state.player }, 'comms').catch(() => {});
    },
  };
}

register('deadletter', mount);
