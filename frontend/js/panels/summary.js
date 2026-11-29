// End of run: every real resource this session actually touched.
//
// The list is not a replay of what we hoped happened. The backend re-checks live GCP
// while building it, so "still exists: no" means the object is genuinely gone.

import { get, post, ApiError } from '../api.js';
import { esc } from '../hood.js';
import { advanceMission, currentMission, hasNextMission, missionProgress, state } from '../state.js';
import { closePanel, offlineBlock } from './panel.js';

const root = () => document.getElementById('panel-root');

let open = false;

export const isSummaryOpen = () => open;

/** Called when the last objective lands. Same debrief, with the fanfare on top. */
export function showMissionComplete() {
  const { mission } = missionProgress();
  // The last objective is usually finished with that room's panel still open, and both
  // live in the same mount point.
  closePanel();
  return showSummary({
    heading: `MISSION ${mission.number} COMPLETE`,
    banner: `<div class="result good">
        <h4>${esc(mission.name)} cleared</h4>
        ${hasNextMission()
          ? `<p style="margin:12px 0 0"><button class="primary big" id="sm-next">next mission &rarr;</button></p>`
          : `<p class="why">That was the last mission. The ship is yours.</p>`}
      </div>`,
  });
}

export async function showSummary({ heading = 'MISSION DEBRIEF', banner = '' } = {}) {
  open = true;
  const node = root();
  node.innerHTML = `
    <div class="panel">
      <header>
        <h2>${esc(heading)}</h2>
        <span class="service">real resources touched</span>
        <button class="close">back to the ship &nbsp;esc</button>
      </header>
      <div class="body">
        ${banner}
        <div id="sm-body"><p class="blurb">Counting what you actually built&hellip;</p></div>
        ${readNext()}
      </div>
    </div>`;
  node.hidden = false;

  // Only this inner node is replaced when the live data lands, so the mission-complete
  // banner above it survives.
  const body = node.querySelector('#sm-body');
  node.querySelector('.close').addEventListener('click', hideSummary);
  node.querySelector('#sm-next')?.addEventListener('click', () => {
    hideSummary();
    if (advanceMission()) window.dispatchEvent(new Event('cc:briefing'));
  });

  if (!state.sessionId) {
    body.innerHTML = `<div class="result bad"><h4>no session</h4>
      <p class="why">This run was never recorded, so there is nothing real to list.</p></div>`;
    return;
  }

  try {
    await post(`/api/session/${state.sessionId}/finish`, {});
  } catch {
    // Non-fatal: the debrief below is still worth showing.
  }

  try {
    const d = await get(`/api/session/${state.sessionId}/summary`, { room: 'lobby' });
    body.innerHTML = render(d);
  } catch (err) {
    body.innerHTML = err instanceof ApiError
      ? offlineBlock(err)
      : `<div class="result error"><pre class="verbatim">${esc(err.message)}</pre></div>`;
  }
}

export function hideSummary() {
  open = false;
  root().hidden = true;
  root().innerHTML = '';
}

function render(d) {
  const r = d.resources;
  const objects = r.gcs_objects.length
    ? r.gcs_objects.map((o) => `<li>${esc(o.name)} &mdash; ${
        o.still_exists === null ? 'check unavailable — cleanup not verified' : o.still_exists ? 'still in the bucket' : 'confirmed absent'}</li>`).join('')
    : '<li>none</li>';

  const list = (items, empty = 'none') =>
    items.length ? items.map((i) => `<li>${esc(i)}</li>`).join('') : `<li>${empty}</li>`;

  return `
    <div class="result good">
      <h4>${esc(d.player)} &mdash; ${d.score} points</h4>
      <p class="why">Rooms completed: ${d.rooms_completed.length ? esc(d.rooms_completed.join(', ')) : 'none'}</p>
    </div>
    <div class="result">
      <h4>Cloud Storage objects</h4>
      <ul class="mono" style="margin:6px 0 0;padding-left:18px">${objects}</ul>
      <p class="why">A one-day lifecycle rule schedules object deletion. Only a successful live listing
        confirms absence; a failed check stays unknown.</p>
    </div>
    <div class="result">
      <h4>Firestore documents written</h4>
      <ul class="mono" style="margin:6px 0 0;padding-left:18px">${list(r.fs_docs)}</ul>
    </div>
    <div class="result">
      <h4>Cloud Run instances that served you</h4>
      <ul class="mono" style="margin:6px 0 0;padding-left:18px">${list(r.instances_seen)}</ul>
    </div>
    <div class="result">
      <h4>Service accounts that acted on your behalf</h4>
      <ul class="mono" style="margin:6px 0 0;padding-left:18px">${list(r.sas_used)}</ul>
      <p class="why">Each deck runs as its own identity holding only the permissions it
        needs. That is what makes the ADMIN deck's refusals real.</p>
    </div>
    <div class="result">
      <h4>Cloud SQL tables</h4>
      <ul class="mono" style="margin:6px 0 0;padding-left:18px">${
        list(r.sql_tables.map((t) => `${t.name} — ${t.dropped ? 'drop recorded' : 'cleanup not recorded'}`),
          'none yet')}</ul>
    </div>`;
}

/**
 * What to read now that you have felt it.
 *
 * Every page this mission's objectives pointed at, deduplicated -- the same links the
 * briefing tab offered, gathered in one place once the work is done.
 */
function readNext() {
  const m = currentMission();
  const seen = new Set();
  const docs = [];
  for (const o of m.objectives) {
    for (const d of o.docs || []) {
      if (seen.has(d.url)) continue;
      seen.add(d.url);
      docs.push(d);
    }
  }
  if (!docs.length) return '';

  return `
    <div class="result read-next">
      <h4>Read next</h4>
      <p class="why">Google's own pages for everything mission ${esc(m.number)} just made you do.</p>
      <ul class="docs">
        ${docs.map((d) => `
          <li>
            <a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">
              ${esc(d.title)} <span class="ext">&#8599;</span>
            </a>
            <em>${esc(d.why)}</em>
          </li>`).join('')}
      </ul>
    </div>`;
}

/** The new mission's orders, shown the moment the player accepts it. */
export function showBriefing() {
  const m = currentMission();
  open = true;
  const node = root();
  node.innerHTML = `
    <div class="panel">
      <header>
        <h2>MISSION ${esc(m.number)}</h2>
        <span class="service">${'\u25b2'.repeat(m.difficulty)}</span>
        <button class="close">start &nbsp;esc</button>
      </header>
      <div class="body">
        <div class="mission-head">
          <span class="num">${esc(m.number)}</span>
          <div><h3>${esc(m.name)}</h3><p>${esc(m.tagline)}</p></div>
        </div>
        <ol class="objectives">
          ${m.objectives.map((o) => `<li>${esc(o.goal)}${
            o.concept ? `<em class="concept">${esc(o.concept)}</em>` : ''}</li>`).join('')}
        </ol>
      </div>
    </div>`;
  node.hidden = false;
  node.querySelector('.close').addEventListener('click', hideSummary);
}
