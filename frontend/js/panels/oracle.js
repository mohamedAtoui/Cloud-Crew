// ADMIN -- the permission oracle, and why it is not the whole answer.
//
// testIamPermissions answers a question about policy. The real call answers policy plus
// service enforcement plus whether the object is even there. Sort six real outcomes into
// worked / missing / denied and the disagreement shows up on its own: a badge that
// genuinely holds storage.objects.get still gets a 404 for a file that is not there,
// and a badge that does not hold it gets 403 for both -- so from the outside it cannot
// tell an absent file from a forbidden one.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const VERDICTS = [
  { id: 'worked', label: 'worked' },
  { id: 'missing', label: 'not there' },
  { id: 'denied', label: 'refused' },
];

async function mount(body, ctx) {
  body.innerHTML = `<p class="blurb">Asking IAM, then trying it for real&hellip;</p>`;

  let d;
  try {
    d = await post('/api/admin/oracle',
      { session_id: state.sessionId, player: state.player }, 'admin');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  const rows = d.rows;
  const picks = new Array(rows.length).fill(null);

  body.innerHTML = `
    <p class="blurb">Every row below asked IAM <code>${esc(d.permission)}</code> and then
      really attempted the read. Say what each attempt did.</p>

    <div class="tcards">
      ${rows.map((r, i) => `
        <div class="tcard" data-i="${i}">
          <div class="tcard-head">
            <b>${esc(r.badge_label)}</b>
            <span class="oracle ${r.oracle_allows ? 'yes' : 'no'}">
              IAM says: ${r.oracle_allows ? 'you hold it' : 'you do not'}</span>
          </div>
          <p class="target">reading ${esc(r.target_label)}</p>
          <div class="cause">
            ${VERDICTS.map((v) => `
              <button data-i="${i}" data-v="${v.id}">${esc(v.label)}</button>`).join('')}
          </div>
        </div>`).join('')}
    </div>

    <p class="controls">
      <button class="primary" id="or-check" disabled>check against what really happened</button>
    </p>
    <div id="or-out"></div>`;

  const check = body.querySelector('#or-check');
  const out = body.querySelector('#or-out');

  body.addEventListener('click', (e) => {
    const btn = e.target.closest('.cause button');
    if (!btn) return;
    const i = Number(btn.dataset.i);
    picks[i] = btn.dataset.v;
    for (const b of body.querySelectorAll(`.cause button[data-i="${i}"]`)) {
      b.classList.toggle('on', b === btn);
    }
    check.disabled = picks.some((p) => p === null);
  });

  check.addEventListener('click', () => {
    check.disabled = true;
    let right = 0;
    rows.forEach((r, i) => {
      const ok = picks[i] === r.truth;
      if (ok) right += 1;
      const card = body.querySelector(`.tcard[data-i="${i}"]`);
      card.classList.add(ok ? 'right' : 'wrong');
      card.insertAdjacentHTML('beforeend', `
        <p class="verdict ${ok ? 'good' : 'bad'}">${esc(r.real_status)}</p>`);
    });

    const passed = right >= rows.length - 1;
    const engineer404 = rows.find((r) => r.oracle_allows && r.real_code === '404');
    const bothDenied = rows.filter((r) => !r.oracle_allows && r.real_code === '403').length >= 2;

    out.innerHTML = `
      <div class="result ${passed ? 'good' : 'bad'}">
        <h4>${right} of ${rows.length} right</h4>
        ${engineer404 ? `<p class="why">The badge that <b>does</b> hold the permission still
          got a 404, because the file genuinely is not there. The oracle answered a question
          about policy; the read answered a question about the world.</p>` : ''}
        ${bothDenied ? `<p class="why">The badges that do <b>not</b> hold it got 403 for the
          real file and the imaginary one alike. From outside, they cannot tell the
          difference &mdash; which is the point of returning 403 rather than 404.</p>` : ''}
      </div>`;

    if (passed) {
      addScore(140);
      finishTask(ctx);
    } else {
      out.insertAdjacentHTML('beforeend',
        `<div class="result"><p class="why">Re-enter the deck to try again.</p></div>`);
    }
  });

  return { close: () => {} };
}

register('oracle', mount);
