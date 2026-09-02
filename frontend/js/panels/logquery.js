// BRIDGE -- find the incident with nothing but a filter.
//
// Seven structured entries went into the log a moment ago and one of them is the
// breach. Severity alone will not find it, because two other entries are warnings.
// Subsystem alone will not either, because the reactor logged something harmless too.
//
// Too broad and you get everything, which tells you nothing. Too narrow and you get
// nothing, which also tells you nothing. Exactly one row is the answer, and that is
// what reading production logs actually feels like.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const LABELS = {
  severity: {
    any: 'any severity',
    eq_error: 'severity = "ERROR"',
    gte_warning: 'severity >= "WARNING"',
    gte_error: 'severity >= "ERROR"',
  },
  subsystem: {
    any: 'any subsystem',
    reactor: 'jsonPayload.subsystem = "reactor"',
    storage: 'jsonPayload.subsystem = "storage"',
    crewlog: 'jsonPayload.subsystem = "crewlog"',
  },
  window: { any: 'any time', last_10m: 'timestamp >= now - 10m' },
};

async function mount(body, ctx) {
  body.innerHTML = `<p class="blurb">Writing the incident to Cloud Logging&hellip;</p>`;

  let seeded;
  try {
    seeded = await post('/api/bridge/seed',
      { session_id: state.sessionId, player: state.player }, 'bridge');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  let settled = false;
  const pick = { severity: 'any', subsystem: 'any', window: 'any' };

  const group = (key) => `
    <h4 class="sec">${key}</h4>
    <p class="controls" data-group="${key}">
      ${Object.entries(LABELS[key]).map(([id, label]) => `
        <button class="code${id === 'any' ? ' on' : ''}" data-k="${key}" data-v="${id}">
          ${esc(label)}</button>`).join('')}
    </p>`;

  body.innerHTML = `
    <p class="blurb">${esc(seeded.count)} entries written to
      <code>${esc(seeded.log)}</code> under run <code>${esc(seeded.run)}</code>.
      One of them is the breach. Build a filter that returns
      <b>exactly it</b> and nothing else.</p>
    <p class="hint">${esc(seeded.note)}</p>

    ${group('severity')}
    ${group('subsystem')}
    ${group('window')}

    <pre class="verbatim" id="lq-filter"></pre>
    <p class="controls">
      <button class="primary" id="lq-run">run the filter</button>
    </p>
    <div id="lq-out"></div>`;

  const el = (q) => body.querySelector(q);
  const out = el('#lq-out');

  const preview = () => {
    const parts = [`logName = ".../${seeded.log}"`, `jsonPayload.run = "${seeded.run}"`];
    for (const k of ['severity', 'subsystem', 'window']) {
      if (pick[k] !== 'any') parts.push(LABELS[k][pick[k]]);
    }
    el('#lq-filter').textContent = parts.join('\n');
  };
  preview();

  body.addEventListener('click', (e) => {
    const b = e.target.closest('button.code[data-k]');
    if (!b) return;
    pick[b.dataset.k] = b.dataset.v;
    for (const x of body.querySelectorAll(`button.code[data-k="${b.dataset.k}"]`)) {
      x.classList.toggle('on', x === b);
    }
    preview();
  });

  el('#lq-run').addEventListener('click', async () => {
    const btn = el('#lq-run');
    btn.disabled = true;
    try {
      const d = await post('/api/bridge/query', {
        session_id: state.sessionId, player: state.player,
        run: seeded.run, ...pick,
      }, 'bridge');

      out.innerHTML = `
        <div class="result ${d.solved ? 'good' : 'bad'}">
          <h4>${d.matched} entr${d.matched === 1 ? 'y' : 'ies'} matched</h4>
          <p class="why">${verdict(d)}</p>
          <pre class="verbatim">${esc(d.filter)}</pre>
          ${d.rows.length ? `<ul class="mono" style="margin:6px 0 0;padding-left:18px">
            ${d.rows.map((r) => `<li>${esc(r.severity)} &middot; ${esc(r.subsystem)} &middot;
              ${esc(r.message)}</li>`).join('')}</ul>` : ''}
        </div>` + out.innerHTML;

      if (d.solved && !settled) {
        settled = true;
        addScore(150);
        finishTask(ctx);
      }
    } catch (err) {
      out.innerHTML = (err instanceof ApiError ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`)
        + out.innerHTML;
    } finally {
      btn.disabled = false;
    }
  });

  return { close: () => {} };
}

function verdict(d) {
  if (d.solved) return 'Exactly the incident and nothing else. That is the filter you want on call.';
  if (d.matched === 0) {
    return 'Too narrow — nothing came back, so you have learned nothing about what happened. '
      + 'Cloud Logging is also eventually consistent; if you filtered correctly, give it a few seconds.';
  }
  if (d.found_incident) {
    return `The breach is in there, along with ${d.matched - 1} other `
      + 'entries you would have had to read past at three in the morning. Narrow it.';
  }
  return 'The breach is not in this set. Something in your filter is excluding it.';
}

register('logquery', mount);
