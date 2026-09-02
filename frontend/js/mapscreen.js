// The map screen: the whole ship at once, and what each deck wants from you.
//
// At 2.1x zoom the player sees about fourteen tiles by eight, so without this the ship
// is something you can only ever remember, never look at. Pressing M draws the hull from
// the same MAP the scene builds from -- one source of truth, so the map cannot drift
// from the ship it describes.
//
// It doubles as the syllabus. Each deck lists the GCP service it really is, the
// objective outstanding there, and the documentation for it, so the one screen that
// shows you where to go also shows you what you will be asked to understand.

import { esc } from './hood.js';
import { MAP, ROOMS, WIDTH, HEIGHT, WALKABLE } from './shipmap.js';
import { currentMission, isTaskDone, state } from './state.js';

const el = () => document.getElementById('map-overlay');

export const isOpen = () => !el().hidden;

export function close() {
  el().hidden = true;
}

export function toggle() {
  const node = el();
  if (!node.hidden) {
    node.hidden = true;
    return false;
  }
  render();
  node.hidden = false;
  return true;
}

/** What the active mission wants from a deck, if anything. */
function deckState(room) {
  if (room.sealed) return { kind: 'sealed', label: 'not yet fitted' };

  const mission = currentMission();
  const here = mission.objectives.filter((o) => o.room === room.id);
  if (!here.length) return { kind: 'idle', label: 'nothing this mission' };

  const outstanding = here.find((o) => !isTaskDone(mission.id, o.task));
  if (!outstanding) return { kind: 'done', label: 'complete', objective: here[here.length - 1] };
  return { kind: 'todo', label: outstanding.goal, objective: outstanding };
}

const MARK = { todo: '◆', done: '✓', sealed: '—', idle: '·' };

function render() {
  const decks = Object.entries(ROOMS).map(([digit, room]) => ({
    digit, room, st: deckState(room),
  }));
  const here = state.room;

  el().innerHTML = `
    <div class="mapscreen">
      <h1>SHIP MAP</h1>
      <p class="sub">Every deck is one Google Cloud service. <b>M</b> or <b>Esc</b> to close.</p>
      <div class="maplayout">
        <div class="hull">${hull(decks)}</div>
        <ul class="decklist">
          ${decks.map((d) => deckRow(d, here)).join('')}
        </ul>
      </div>
    </div>`;
}

/**
 * The hull, drawn as one character per tile in a monospace grid.
 *
 * Deliberately not a canvas: it is the same character data the scene reads, so what you
 * see here is literally the map rather than a picture of it.
 */
function hull(decks) {
  let out = '';
  for (let ty = 0; ty < HEIGHT; ty++) {
    for (let tx = 0; tx < WIDTH; tx++) {
      const ch = MAP[ty][tx];
      if (ch === ' ') { out += '<i class="v"> </i>'; continue; }
      if (ch === '#') { out += '<i class="w">█</i>'; continue; }
      if (ch === '+') { out += '<i class="d">▓</i>'; continue; }
      if (ch === '.') { out += '<i class="c">░</i>'; continue; }
      const room = ROOMS[ch];
      const st = decks.find((d) => d.digit === ch).st;
      const dim = st.kind === 'sealed' ? ' dim' : '';
      out += `<i class="r${dim}" style="color:#${room.colour.toString(16).padStart(6, '0')}">█</i>`;
    }
    out += '\n';
  }
  return out;
}

function deckRow({ room, st }, here) {
  const colour = `#${room.colour.toString(16).padStart(6, '0')}`;
  const docs = st.objective?.docs || [];
  return `
    <li class="deck ${st.kind}${room.id === here ? ' here' : ''}">
      <span class="mk" style="color:${colour}">${MARK[st.kind]}</span>
      <div>
        <b style="color:${colour}">${esc(room.name)}</b>
        <span class="svc">${esc(room.service)}</span>
        <em>${esc(st.label)}</em>
        ${docs.length ? `<span class="dcount">${docs.length} doc${docs.length === 1 ? '' : 's'}</span>` : ''}
      </div>
    </li>`;
}

/** Exported for the minimap, which wants the same walkability rule. */
export const isWalkable = (ch) => WALKABLE.has(ch);
