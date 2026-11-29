// VAULT -- rotate a secret without breaking the thing that reads it.
//
// A secret is a container. Versions hold the material. `latest` is an alias that moves
// the moment you add a version, which is why the order of operations is the entire
// task: disable before the consumer has been pointed at the new version and you have
// caused an outage; destroy before you have verified and you cannot take it back.
//
// Two identities, deliberately. The keeper can create, add, disable and destroy but
// holds no accessor role -- it manages a secret it cannot read. The reactor can only
// read. Every failure below is a real 403 from that split, not a staged one.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const ACTIONS = [
  { id: 'read_latest', label: 'consumer reads "latest"' },
  { id: 'read_pinned', label: 'consumer reads version 1', version: '1' },
  { id: 'add_version', label: 'add the new code as version 2' },
  { id: 'keeper_read', label: 'keeper tries to read it' },
  { id: 'disable', label: 'disable version 1', version: '1' },
  { id: 'destroy', label: 'destroy version 1', version: '1' },
];

async function mount(body, ctx) {
  body.innerHTML = `<p class="blurb">Opening the vault&hellip;</p>`;

  let opened;
  try {
    opened = await post('/api/vault/open',
      { session_id: state.sessionId, player: state.player }, 'vault');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  const done = [];
  let settled = false;

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">keeper</span>
        <span class="v" style="font-size:13px">${esc(short(opened.keeper))}</span>
        <span class="sub">manages, cannot read</span></div>
      <div class="stat"><span class="k">consumer</span>
        <span class="v" style="font-size:13px">${esc(short(opened.consumer))}</span>
        <span class="sub">reads, cannot manage</span></div>
    </div>

    <p class="blurb">Rotate the code so the reactor never reads a dead one. Order matters
      &mdash; every button below is a real operation.</p>

    <p class="controls" id="va-acts">
      ${ACTIONS.map((a) => `<button data-a="${a.id}"
        ${a.version ? `data-v="${a.version}"` : ''}>${esc(a.label)}</button>`).join('')}
    </p>
    <div id="va-out"></div>`;

  const out = body.querySelector('#va-out');

  body.querySelector('#va-acts').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    b.disabled = true;
    try {
      const d = await post('/api/vault/step', {
        session_id: state.sessionId, player: state.player,
        action: b.dataset.a, version: b.dataset.v || 'latest',
      }, 'vault');

      done.push(d.action);
      out.innerHTML = card(d, done) + out.innerHTML;

      // The rotation is right when the new version is live, the old one is disabled,
      // and the consumer was verified against the new one before that happened.
      const i = (a) => done.indexOf(a);
      const clean = i('add_version') >= 0
        && i('read_latest') > i('add_version')
        && i('disable') > i('read_latest');
      if (clean && !settled) {
        settled = true;
        addScore(160);
        finishTask(ctx);
        out.innerHTML = `
          <div class="result good">
            <h4>rotated without an outage</h4>
            <p class="why">Added, verified, then disabled. Do it the other way round and
              the consumer reads a disabled version and fails in production &mdash; which
              is exactly the incident this ordering exists to prevent.</p>
          </div>` + out.innerHTML;
      }
    } catch (err) {
      out.innerHTML = (err instanceof ApiError ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`)
        + out.innerHTML;
    } finally {
      b.disabled = false;
    }
  });

  return {
    // An active secret version bills $0.06/month forever. Cleanup is load-bearing.
    close: () => {
      post('/api/vault/close',
        { session_id: state.sessionId, player: state.player }, 'vault').catch(() => {});
    },
  };
}

function card(d, done) {
  const ok = d.status === '200 OK';
  const note = {
    keeper_read: ok
      ? 'The keeper read it, which it should not be able to do — check the accessor binding.'
      : 'Refused, and that is correct: the identity that manages this secret is not allowed to read it.',
    add_version: '"latest" now points at version 2. Anything reading the alias just changed behaviour, with no deploy.',
    read_pinned: ok
      ? 'A pinned version keeps returning the same material no matter what latest does.'
      : 'The pinned version is gone or disabled — this is what a consumer pinned to it sees.',
  }[d.action];

  return `
    <div class="result ${ok ? 'good' : 'bad'}">
      <h4>${esc(d.action.replace(/_/g, ' '))} &mdash; ${esc(d.status)}</h4>
      ${d.payload ? `<p class="why">read: <code>${esc(d.payload)}</code></p>` : ''}
      ${note ? `<p class="why">${esc(note)}</p>` : ''}
      ${d.verbatim ? `<pre class="verbatim">${esc(d.verbatim)}</pre>` : ''}
    </div>`;
}

const short = (sa) => sa.split('@')[0];

register('rotate', mount);
