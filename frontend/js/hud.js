// The HUD, in DOM rather than on the canvas.
//
// It used to be Phaser text drawn into the game canvas. That canvas has a 960x544
// backing store stretched by Scale.FIT to whatever the window is -- measured at 1271x720
// on a 2x display, which put the HUD at 0.38 of the physical pixels available and made
// every label soft. DOM text is laid out at the device's real resolution, so it is sharp
// at any window size and it costs the renderer nothing.
//
// This is the same call index.html already made for the task panels: "DOM rather than
// canvas: real API output deserves selectable, scrollable, copy-pasteable text."

import * as hood from './hood.js';
import { showMissionComplete } from './panels/summary.js';
import { MAP, ROOMS, WIDTH, HEIGHT, TILE } from './shipmap.js';
import {
  currentMission, isTaskDone, missionComplete, missionProgress, state,
} from './state.js';

const PIP = 4;                 // minimap pixels per tile
const rgb = (n) => `#${n.toString(16).padStart(6, '0')}`;

let el = null;
let parts = null;
let pips = [];
let celebrated = false;

export function isMounted() {
  return el !== null;
}

export function mount({ onLobby }) {
  if (el) unmount();

  el = document.createElement('div');
  el.id = 'hud';
  el.innerHTML = `
    <div class="hud-bar">
      <div class="hud-left">
        <span class="hud-player"></span>
        <span class="hud-score"></span>
        <div class="hud-mission"></div>
      </div>
      <div class="hud-mid">
        <span class="hud-room"></span>
        <span class="hud-service"></span>
      </div>
      <div class="hud-right">
        <button class="hud-exit" type="button">&larr; lobby <kbd>L</kbd></button>
        <div class="hud-keys">
          <span class="hud-tab"><kbd>Tab</kbd> under the hood</span>
          <span><kbd>M</kbd> ship map</span>
        </div>
      </div>
    </div>
    <div class="hud-map">
      <canvas class="hud-mini" width="${WIDTH * PIP}" height="${HEIGHT * PIP}"></canvas>
      <div class="hud-pips"></div>
      <i class="hud-you"></i>
    </div>`;
  document.body.appendChild(el);

  parts = {
    player: el.querySelector('.hud-player'),
    score: el.querySelector('.hud-score'),
    mission: el.querySelector('.hud-mission'),
    room: el.querySelector('.hud-room'),
    service: el.querySelector('.hud-service'),
    tab: el.querySelector('.hud-tab'),
    you: el.querySelector('.hud-you'),
    pipHost: el.querySelector('.hud-pips'),
  };

  el.querySelector('.hud-exit').addEventListener('click', onLobby);

  drawMinimap(el.querySelector('.hud-mini'));
  buildPips();
  refresh();

  listen('cc:score', refresh);
  listen('cc:room', refresh);
  listen('cc:completed', onObjectiveDone);
  listen('cc:mission', onMissionChanged);
  listen('cc:hood', pulse);
}

const bound = [];
function listen(evt, fn) {
  window.addEventListener(evt, fn);
  bound.push([evt, fn]);
}

export function unmount() {
  for (const [evt, fn] of bound) window.removeEventListener(evt, fn);
  bound.length = 0;
  el?.remove();
  el = null;
  parts = null;
  pips = [];
  celebrated = false;
}

/**
 * The hull, once, at the device's real pixel density.
 *
 * Drawn at devicePixelRatio and scaled back down in CSS, so the minimap is as sharp as
 * the rest of the page rather than sharing the game canvas's upscaling.
 */
function drawMinimap(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = WIDTH * PIP;
  const h = HEIGHT * PIP;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;

  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  for (let ty = 0; ty < HEIGHT; ty++) {
    for (let tx = 0; tx < WIDTH; tx++) {
      const ch = MAP[ty][tx];
      if (ch === ' ') continue;                       // void stays transparent
      const room = ROOMS[ch];
      let fill = '#1b2740';
      if (ch === '.') fill = '#3c4a68';
      else if (ch === '+') fill = '#6f7f9c';
      else if (room) {
        ctx.globalAlpha = room.sealed ? 0.22 : 0.62;
        fill = rgb(room.colour);
      }
      ctx.fillStyle = fill;
      ctx.fillRect(tx * PIP, ty * PIP, PIP, PIP);
      ctx.globalAlpha = 1;
    }
  }
}

function buildPips() {
  pips = Object.entries(ROOMS).map(([digit, room]) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let ty = 0; ty < HEIGHT; ty++) {
      for (let tx = 0; tx < WIDTH; tx++) {
        if (MAP[ty][tx] !== digit) continue;
        x0 = Math.min(x0, tx); y0 = Math.min(y0, ty);
        x1 = Math.max(x1, tx); y1 = Math.max(y1, ty);
      }
    }
    const node = document.createElement('i');
    node.className = 'hud-pip';
    node.style.color = rgb(room.colour);
    node.style.left = `${((x0 + x1 + 1) / 2) * PIP}px`;
    node.style.top = `${((y0 + y1 + 1) / 2) * PIP}px`;
    parts.pipHost.appendChild(node);
    return { room, node };
  });
}

/**
 * The last objective of a mission lands: surface the debrief.
 *
 * This lived in UIScene until the HUD moved into the DOM, and moving it left nothing
 * listening -- so a finished mission just sat there with no way through to the next
 * one. The delay is deliberate: the deck's own result is worth reading before a panel
 * covers it.
 */
function onObjectiveDone() {
  refresh();
  if (!missionComplete() || celebrated) return;
  celebrated = true;
  setTimeout(() => showMissionComplete(), 1400);
}

function onMissionChanged() {
  celebrated = false;
  refresh();
}

/** Called from ShipScene.update, so there is no second animation loop. */
export function setPlayer(x, y) {
  if (!parts) return;
  parts.you.style.transform =
    `translate(${(x / TILE) * PIP}px, ${(y / TILE) * PIP}px)`;
}

export function refresh() {
  if (!parts) return;

  parts.player.textContent = state.player;
  parts.score.textContent = `${state.score} pts`;

  const { mission, done, total } = missionProgress();
  const complete = missionComplete();
  parts.mission.innerHTML = `
    <b>MISSION ${mission.number}</b> ${mission.name}
    <span class="diff">${'▲'.repeat(mission.difficulty)}</span>
    <span class="count">${done}/${total}</span>
    ${complete ? '<button class="hud-next" type="button">next mission &rarr;</button>' : ''}`;
  parts.mission.querySelector('.hud-next')
    ?.addEventListener('click', () => showMissionComplete());
  parts.mission.classList.toggle('is-complete', complete);

  const room = Object.values(ROOMS).find((r) => r.id === state.room);
  parts.room.textContent = room ? room.name : 'CORRIDOR';
  parts.room.style.color = room ? rgb(room.colour) : 'var(--cyan)';
  parts.service.textContent = room ? (room.sealed ? 'not yet fitted' : room.service) : '';

  refreshPips();
}

/** ◆ still owes you work, ✓ done, — not yet fitted. */
function refreshPips() {
  const mission = currentMission();
  for (const { room, node } of pips) {
    if (room.sealed) { node.textContent = '—'; node.className = 'hud-pip sealed'; continue; }
    const here = mission.objectives.filter((o) => o.room === room.id);
    if (!here.length) { node.textContent = ''; node.className = 'hud-pip'; continue; }
    const open = here.some((o) => !isTaskDone(mission.id, o.task));
    node.textContent = open ? '◆' : '✓';
    node.className = `hud-pip ${open ? 'open' : 'done'}`;
  }
}

/** Nudge the Tab hint whenever a fresh real call lands, so nobody misses it. */
function pulse() {
  if (!parts) return;
  const ops = hood.opsFor(state.room);
  if (!ops.length) return;
  parts.tab.innerHTML = `<kbd>Tab</kbd> under the hood <b>+${ops[0].latency_ms} ms</b>`;
  parts.tab.classList.remove('pulse');
  void parts.tab.offsetWidth;                        // restart the animation
  parts.tab.classList.add('pulse');
}
