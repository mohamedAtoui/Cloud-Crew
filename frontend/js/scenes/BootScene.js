// Load config, wake up Firestore, pull in the sprites.
//
// Any sprite that fails to load is replaced by a generated coloured rectangle, so a
// missing PNG costs you looks but never blocks the game.

import { get } from '../api.js';
import * as fb from '../fb.js';
import { state } from '../state.js';

const SPRITES = [
  'crew_blue', 'crew_red', 'crew_lime', 'crew_orange',
  // environment tileset
  'floor_plate', 'floor_grate', 'floor_stripe', 'floor_hex',
  'wall', 'wall_corner', 'wall_pillar', 'wall_lit',
  'door_h', 'door_v', 'hatch_sealed', 'vent', 'hazard', 'arrow',
  // room fittings and dressing
  'reactor_core', 'terminal_holo', 'gauge', 'server_rack',
  'crate_cyan', 'crate_orange', 'crate_purple', 'shelf_unit',
  'console_desk', 'badge_desk', 'prop_desk', 'emblem',
  'prop_mug', 'prop_boba', 'prop_wrench', 'prop_can', 'prop_phone',
  'prop_bottle', 'prop_thermos', 'prop_headphones', 'prop_goggles', 'prop_knife',
];

const FALLBACK_COLOURS = {
  floor_plate: 0xaebdd8, floor_grate: 0x9fb0cc, floor_stripe: 0xc4d2e8,
  floor_hex: 0xa6b4cf,
  wall: 0x232d47, wall_corner: 0x232d47, wall_pillar: 0x232d47, wall_lit: 0x2b3654,
  door_h: 0xffb454, door_v: 0xffb454, hatch_sealed: 0xff6b6b,
  crew_blue: 0x3f7bd8,
};

export default class BootScene extends Phaser.Scene {
  constructor() {
    super('Boot');
  }

  preload() {
    this.missing = new Set();

    // Phaser caps parallel downloads at 32. Queue more than that and the loader starts
    // the first 32, finishes them, and then sits with the rest still in its list and
    // nothing in flight -- the boot never completes and no error is raised anywhere.
    // The sprite list was already 33 before the ship grew, so this was quietly costing
    // a sprite; it just did not deadlock the boot until the list got longer.
    this.load.maxParallelDownloads = Math.max(64, SPRITES.length + 8);

    this.load.on('loaderror', (file) => this.missing.add(file.key));
    for (const key of SPRITES) this.load.image(key, `/assets/${key}.png`);
  }

  async create() {
    for (const key of this.missing) this.makeFallback(key);

    try {
      state.config = await get('/api/config');
    } catch {
      state.config = null;
    }
    if (state.config?.firebase) await fb.init(state.config.firebase);
    if (state.config?.demo) {
      const banner = document.createElement('aside');
      banner.id = 'demo-banner';
      banner.textContent = 'SIMULATED UI DEMO · no Google Cloud calls or billing · Reactor only';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Preview Reactor after launch';
      button.addEventListener('click', () => window.dispatchEvent(new Event('cc:demo-reactor')));
      banner.appendChild(button);
      document.body.appendChild(banner);
    }

    // Phaser rasterises text at creation time, so the webfont has to be in before any
    // scene draws a label -- otherwise nameplates render in the fallback and stay there.
    // Raced against a timeout: a slow font CDN must never hold the ship in dock.
    await Promise.race([
      document.fonts.load('600 16px Fredoka').then(() => document.fonts.ready).catch(() => {}),
      new Promise((r) => setTimeout(r, 2000)),
    ]);

    this.scene.start('Lobby');
  }

  makeFallback(key) {
    const colour = FALLBACK_COLOURS[key] ?? 0x4a5a7c;
    const g = this.make.graphics({ add: false });
    g.fillStyle(colour, 1).fillRoundedRect(0, 0, 32, 32, 5);
    g.lineStyle(2, 0x0a1220, 1).strokeRoundedRect(0, 0, 32, 32, 5);
    g.generateTexture(key, 32, 32);
    g.destroy();
  }
}
