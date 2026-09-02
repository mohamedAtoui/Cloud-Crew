// ADMIN -- IAM. Swipe a badge at a door.
//
// Each swipe really mints a token for that service account and really attempts the
// read. What comes back is Google's answer, printed as it arrived.

import { get, post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

async function mount(body, ctx) {
  let m;
  try {
    m = await get('/api/admin/badges', { room: 'admin' });
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  body.innerHTML = `
    <div class="readout">
      <div class="stat"><span class="k">doors open</span><span class="v" id="ad-open">0 / 2</span></div>
      <div class="stat"><span class="k">swipes</span><span class="v" id="ad-tries">0</span></div>
    </div>
    <div class="badge-row" id="ad-badges">
      ${m.badges.map((b, i) => `
        <button class="badge ${i === 0 ? 'on' : ''}" data-badge="${esc(b.id)}">
          <span class="bn">${esc(b.label)}</span>
          <span class="br">${b.roles.length ? esc(b.roles.join(', ')) : 'no roles'}</span>
        </button>`).join('')}
    </div>
    <div class="doors" id="ad-doors">
      ${m.doors.map((d) => `
        <button class="door" data-door="${esc(d.id)}">
          <span class="dn">${esc(d.label)}</span>
          <span class="ds">${esc(d.service)}</span>
        </button>`).join('')}
    </div>
    <div id="ad-out"></div>`;

  const openEl = body.querySelector('#ad-open');
  const triesEl = body.querySelector('#ad-tries');
  const out = body.querySelector('#ad-out');

  let badge = m.badges[0].id;
  let tries = 0;
  const opened = new Set();

  body.querySelector('#ad-badges').addEventListener('click', (e) => {
    const btn = e.target.closest('.badge');
    if (!btn) return;
    badge = btn.dataset.badge;
    body.querySelectorAll('.badge').forEach((b) => b.classList.toggle('on', b === btn));
  });

  body.querySelector('#ad-doors').addEventListener('click', async (e) => {
    const btn = e.target.closest('.door');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
      const d = await post('/api/admin/swipe',
        { session_id: state.sessionId, player: state.player, badge, door: btn.dataset.door },
        'admin');

      tries += 1;
      triesEl.textContent = String(tries);

      if (d.opened && d.door !== 'keys') {
        opened.add(d.door);
        btn.classList.add('open');
      }
      openEl.textContent = `${opened.size} / 2`;
      openEl.className = `v ${opened.size === 2 ? 'good' : 'warn'}`;
      out.insertAdjacentHTML('afterbegin', card(d));

      if (opened.size === 2) {
        addScore(120);
        finishTask(ctx);
      }
    } catch (err) {
      out.insertAdjacentHTML('afterbegin', err instanceof ApiError
        ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`);
    }
    btn.disabled = false;
  });

  return null;
}

function card(d) {
  return `
    <div class="result ${d.opened ? 'good' : 'bad'}">
      <h4>${esc(d.badge)} at ${esc(d.door)} &mdash; ${esc(d.status)} &middot; ${d.latency_ms} ms</h4>
      <dl class="kv"><dt>acted as</dt><dd>${esc(d.acting_sa)}</dd></dl>
      ${d.payload
        ? `<pre class="verbatim" style="color:var(--lime)">${esc(d.payload)}</pre>`
        : `<pre class="verbatim">${esc(d.error_verbatim || '')}</pre>`}
    </div>`;
}

register('badges', mount);
