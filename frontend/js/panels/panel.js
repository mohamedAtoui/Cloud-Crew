// Panel framework: mounts a task UI as DOM over the canvas.
//
// The registry is keyed by TASK, not by room. A deck hosts whichever task the active
// mission wants done there, so the same room can pose a different problem in mission 04
// than it did in mission 01.
//
// Three tabs. BRIEFING says what you are about to do, DOCS points at Google's own pages,
// and CONSOLE is the original wordless console -- a target, a readout, a control. The
// teaching sits beside the instrument rather than inside it, and the console tab is
// unchanged from before the tabs existed.
//
// The console pane is mounted once and only ever hidden, never rebuilt: task modules hold
// intervals and Firestore listeners, and remounting on a tab click would leak them.

import { esc } from '../hood.js';
import { completeTask, isTaskDone, objectiveForRoom, taskKey, state } from '../state.js';

const root = () => document.getElementById('panel-root');

let active = null;   // whatever mount() returned, for its close()
let openRoom = null;

// Which tasks have already shown their briefing. First visit opens on BRIEFING so nobody
// meets a console cold; every visit after that opens on CONSOLE, because by then you came
// back to do the job rather than to read about it.
const briefed = new Set();

export const isPanelOpen = () => openRoom !== null;
export const currentPanelRoom = () => openRoom;

const REGISTRY = {};

/** Task modules register themselves here at import time. */
export function register(taskId, mount) {
  REGISTRY[taskId] = mount;
}

/** Panels call this when the player has genuinely met the objective. */
export function finishTask(ctx) {
  completeTask(ctx.mission.id, ctx.objective.task);
}

export async function openPanel(room) {
  if (openRoom) return;
  openRoom = room.id;

  const found = objectiveForRoom(room.id);
  const node = root();
  node.innerHTML = shell(room);
  node.hidden = false;
  node.querySelector('.close').addEventListener('click', closePanel);

  const body = node.querySelector('.body');

  if (!found) {
    body.insertAdjacentHTML('beforeend', `
      <div class="result">
        <h4>nothing to do here</h4>
        <p class="why">This deck has no objective in the active mission.</p>
      </div>`);
    return;
  }

  const { mission, objective } = found;
  const done = isTaskDone(mission.id, objective.task);

  body.insertAdjacentHTML('beforeend', `
    <div class="objective ${done ? 'done' : ''}">
      <span class="tag">${esc(mission.number)}</span>
      <b>${esc(objective.goal)}</b>
    </div>`);

  const key = taskKey(mission.id, objective.task);
  const first = !briefed.has(key) && Boolean(objective.brief);
  briefed.add(key);

  body.insertAdjacentHTML('beforeend', tabs(objective));

  const host = body.querySelector('.pane-console');
  wireTabs(body, first ? 'briefing' : 'console');

  const mount = REGISTRY[objective.task];
  if (!mount) {
    // Honest about its own gaps: a designed-but-unbuilt task says so rather than
    // pretending to be a working console.
    host.innerHTML = `
      <div class="result bad">
        <h4>not wired yet</h4>
        <p class="why">This deck is built but the task is still being fitted.</p>
      </div>`;
    return;
  }

  active = await mount(host, { ...found, room, done });
}

export function closePanel() {
  if (!openRoom) return;
  try {
    active?.close?.();
  } finally {
    active = null;
    openRoom = null;
    root().hidden = true;
    root().innerHTML = '';
  }
}

/** The tab strip plus all three panes. Only the console pane gets a task mounted in it. */
function tabs(objective) {
  const docs = objective.docs || [];
  const hasBrief = Boolean(objective.brief);

  const tab = (id, label, extra = '') =>
    `<button class="tab" data-tab="${id}" type="button">${label}${extra}</button>`;

  return `
    <div class="tabs" role="tablist">
      ${hasBrief ? tab('briefing', 'briefing') : ''}
      ${docs.length ? tab('docs', 'docs', ` <span class="count">${docs.length}</span>`) : ''}
      ${tab('console', 'console')}
    </div>
    ${hasBrief ? `
      <section class="pane pane-briefing" hidden>
        ${objective.concept ? `<h4 class="concept">${esc(objective.concept)}</h4>` : ''}
        <p class="brief">${esc(collapse(state.config?.demo ? 'SIMULATED walkthrough: open Console, send a few fixture pings, then press Tab to inspect explicitly simulated traces. The production game teaches real autoscaling; this preview does not simulate or measure Cloud Run behavior.' : objective.brief))}</p>
        ${apiList(objective.apis)}
      </section>` : ''}
    ${docs.length ? `
      <section class="pane pane-docs" hidden>
        <p class="sub">Google's own pages. They open in a new tab; the ship waits.</p>
        <ul class="docs">
          ${docs.map((d) => `
            <li>
              <a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">
                ${esc(d.title)} <span class="ext">&#8599;</span>
              </a>
              <em>${esc(d.why)}</em>
            </li>`).join('')}
        </ul>
      </section>` : ''}
    <section class="pane pane-console" hidden></section>`;
}

function apiList(apis) {
  if (!apis || !apis.length) return '';
  return `
    <div class="apis">
      <span class="k">${state.config?.demo ? "production APIs (not called in this demo)" : "really calls"}</span>
      <ul>${apis.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>
    </div>`;
}

function wireTabs(body, initial) {
  const buttons = [...body.querySelectorAll('.tab')];
  const panes = [...body.querySelectorAll('.pane')];

  const show = (id) => {
    for (const b of buttons) b.classList.toggle('on', b.dataset.tab === id);
    for (const p of panes) p.hidden = !p.classList.contains(`pane-${id}`);
  };

  for (const b of buttons) b.addEventListener('click', () => show(b.dataset.tab));
  show(body.querySelector(`.pane-${initial}`) ? initial : 'console');
}

/** Template literals in missions.js are indented for readability; the panel is not. */
const collapse = (s) => String(s).replace(/\s+/g, ' ').trim();

function shell(room) {
  return `
    <div class="panel">
      <header>
        <h2>${esc(room.name)}</h2>
        <span class="service">${esc(room.service)}</span>
        <button class="close">close &nbsp;esc</button>
      </header>
      <div class="body"></div>
    </div>`;
}

/** Shared renderer for a real failure: names the service and the setup step. */
export function offlineBlock(err) {
  return `
    <div class="result error offline">
      <h4>SHIP SYSTEM OFFLINE</h4>
      <p class="why">${esc(err.kind)}</p>
      <pre class="verbatim">${esc(err.verbatim || err.message)}</pre>
      ${err.setupStep ? `<p class="why">Fix: ${esc(err.setupStep)}</p>` : ''}
    </div>`;
}
