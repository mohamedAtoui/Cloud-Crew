// OBSERVATORY -- BigQuery bills you for what you sweep.
//
// Storage is columnar, so SELECT * reads every column of every row you touch while
// naming two columns reads two. The bill is decided by the shape of the query, not by
// how many rows come back -- which is why LIMIT saves you nothing at all, and why that
// is the single most expensive misunderstanding in BigQuery.
//
// A dry run prices a query without running it and without costing anything, so you can
// check your arithmetic for free before you spend anything. Then you declare a budget
// and Google itself refuses the job if it would cost more.

import { post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { addScore, state } from '../state.js';
import { finishTask, offlineBlock, register } from './panel.js';

const mib = (n) => `${n.toFixed(2)} MiB`;

async function mount(body, ctx) {
  let cat;
  try {
    cat = await post('/api/observatory/queries',
      { session_id: state.sessionId, player: state.player }, 'observatory');
  } catch (err) {
    body.innerHTML = offlineBlock(err);
    return null;
  }

  const seen = {};
  let settled = false;

  body.innerHTML = `
    <p class="blurb">Scanning <code>${esc(cat.table)}</code> &mdash; the real record of
      every run of this game, including yours. Dry runs are free and scan nothing.</p>

    <div class="choices" id="dr-q">
      ${cat.queries.map((q, i) => `
        <label class="choice">
          <input type="radio" name="dr" value="${esc(q.id)}" ${i === 0 ? 'checked' : ''}>
          <span><b><code>${esc(q.label)}</code></b><em>${esc(q.why)}</em>
            <em class="bytes" data-for="${esc(q.id)}"></em></span>
        </label>`).join('')}
    </div>

    <p class="controls">
      <button id="dr-dry">dry run &mdash; price it for free</button>
      <button class="primary" id="dr-real" disabled>run it for real</button>
    </p>

    <div class="readout">
      <div class="stat"><span class="k">bytes billed</span>
        <span class="v" id="dr-bytes">&mdash;</span></div>
      <div class="stat"><span class="k">at $6.25/TiB</span>
        <span class="v" id="dr-usd">&mdash;</span></div>
      <div class="stat"><span class="k">server cap</span>
        <span class="v">${esc(cat.hard_cap_mib)} MiB</span>
        <span class="sub">enforced regardless</span></div>
    </div>
    <div id="dr-out"></div>`;

  const el = (q) => body.querySelector(q);
  const out = el('#dr-out');
  const chosen = () => body.querySelector('input[name=dr]:checked').value;

  async function go(dryRun) {
    const btn = dryRun ? el('#dr-dry') : el('#dr-real');
    btn.disabled = true;
    try {
      const d = await post('/api/observatory/scan', {
        session_id: state.sessionId, player: state.player,
        query_id: chosen(), dry_run: dryRun, budget_mib: 200,
      }, 'observatory');

      seen[d.query_id] = d;
      el('#dr-bytes').textContent = mib(d.mib);
      el('#dr-usd').textContent = `$${d.usd.toFixed(6)}`;
      const tag = body.querySelector(`.bytes[data-for="${d.query_id}"]`);
      if (tag) tag.textContent = `${mib(d.mib)} scanned`;

      out.innerHTML = report(d, seen) + out.innerHTML;
      el('#dr-real').disabled = false;

      // The lesson lands when they have priced SELECT * and a narrower query and can
      // see that LIMIT changed nothing.
      const star = seen.star, lim = seen.star_limit, cols = seen.columns;
      if (!settled && star && lim && cols) {
        settled = true;
        addScore(160);
        finishTask(ctx);
      }
    } catch (err) {
      out.innerHTML = (err instanceof ApiError ? offlineBlock(err)
        : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`)
        + out.innerHTML;
    } finally {
      btn.disabled = false;
    }
  }

  el('#dr-dry').addEventListener('click', () => go(true));
  el('#dr-real').addEventListener('click', () => go(false));

  return { close: () => {} };
}

function report(d, seen) {
  const star = seen.star;
  const lim = seen.star_limit;
  const sameAsStar = star && lim && Math.abs(star.bytes - lim.bytes) < 1024;

  return `
    <div class="result ${d.refused ? 'bad' : ''}">
      <h4><code>${esc(d.label)}</code> &mdash; ${mib(d.mib)}${d.dry_run ? ' (estimated, free)' : ' billed'}</h4>
      ${d.refused ? `<p class="why">Google refused the job: it would have billed more
        than the cap you declared.</p><pre class="verbatim">${esc(d.refused)}</pre>` : ''}
      ${sameAsStar && d.query_id === 'star_limit' ? `<p class="why">Identical to
        <code>SELECT *</code> without the LIMIT. LIMIT caps the rows you are
        <i>returned</i>, not the bytes BigQuery had to read to find them &mdash; it does
        not save you a byte.</p>` : ''}
      ${d.query_id === 'columns' && star ? `<p class="why">Naming two columns instead of
        taking them all: ${(star.bytes / Math.max(1, d.bytes)).toFixed(1)}x less scanned,
        for the same rows. Columnar storage only reads the columns you ask for.</p>` : ''}
      <pre class="verbatim">${esc(d.sql)}</pre>
      ${d.rows?.length ? `<pre class="verbatim">${esc(JSON.stringify(d.rows.slice(0, 6), null, 1))}</pre>` : ''}
    </div>`;
}

register('dryrun', mount);
