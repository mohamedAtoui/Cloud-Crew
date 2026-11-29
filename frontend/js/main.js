// Cloud Crew: boot the game and wire the global keys.

import BootScene from './scenes/BootScene.js';
import LobbyScene from './scenes/LobbyScene.js';
import ShipScene from './scenes/ShipScene.js';

import * as hood from './hood.js';
import * as mapscreen from './mapscreen.js';
import { closePanel, isPanelOpen, openPanel } from './panels/panel.js';
import { hideSummary, isSummaryOpen, showBriefing, showSummary } from './panels/summary.js';
import { state } from './state.js';
import { ROOMS } from './shipmap.js';

// Room panels register themselves on import.
import './panels/reactor.js';
import './panels/storage.js';
import './panels/crewlog.js';
import './panels/badges.js';
import './panels/matrix.js';
import './panels/shard.js';
import './panels/claim.js';
import './panels/expiry.js';
import './panels/triage.js';
import './panels/repair.js';
import './panels/dbindex.js';
// Phase 3: the deeper decks.
import './panels/precondition.js';
import './panels/tally.js';
import './panels/oracle.js';
import './panels/ceiling.js';
import './panels/dbplan.js';
// Phase 4: the new decks.
import './panels/dryrun.js';
import './panels/deadletter.js';
import './panels/logquery.js';
import './panels/rotate.js';

// The viewport is a fixed window onto the ship, NOT the size of the ship.
//
// These were once WIDTH * TILE by HEIGHT * TILE, which quietly tied the canvas to the
// map: grow the ship and Scale.FIT shrinks the whole game to fit it on screen. The
// camera is bounded to the map instead (ShipScene.buildCamera), so the ship can be any
// size it likes and the window stays put.
const VIEW_W = 960;
const VIEW_H = 544;

// Exposed on purpose: a game whose whole pitch is "look at what really happened"
// should let you poke at it from the console too.
window.cloudCrew = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  width: VIEW_W,
  height: VIEW_H,
  backgroundColor: '#070b14',
  pixelArt: false,
  scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
  physics: { default: 'arcade', arcade: { gravity: { y: 0 } } },
  scene: [BootScene, LobbyScene, ShipScene],
});

window.addEventListener('cc:briefing', () => showBriefing());

window.addEventListener('keydown', (e) => {
  // Never steal keys while someone is typing their report.
  const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);

  if (e.key === 'Tab') {
    e.preventDefault();
    hood.toggle(state.room);
    return;
  }

  if (e.key === 'Escape') {
    if (hood.isOpen()) return hood.close();
    if (mapscreen.isOpen()) return mapscreen.close();
    if (isSummaryOpen()) return hideSummary();
    if (isPanelOpen()) return closePanel();
    return;
  }

  if ((e.key === 'l' || e.key === 'L') && !typing && !isSummaryOpen()) {
    const ship = window.cloudCrew?.scene.getScene('Ship');
    if (ship?.scene.isActive()) ship.toLobby();
    return;
  }

  if ((e.key === 'm' || e.key === 'M') && !typing && !isPanelOpen() && !isSummaryOpen()) {
    hood.close();
    mapscreen.toggle();
    return;
  }

  if ((e.key === 'f' || e.key === 'F') && !typing && !isPanelOpen() && !isSummaryOpen()) {
    showSummary();
  }
});

// This preview entry exists only when the isolated fixture server says demo=true.
window.addEventListener('cc:demo-reactor', () => {
  if (!state.config?.demo || !window.cloudCrew.scene.isActive('Ship')) return;
  state.room = 'reactor';
  window.dispatchEvent(new Event('cc:room'));
  closePanel();
  openPanel(Object.values(ROOMS).find(room => room.id === 'reactor')); 
});
