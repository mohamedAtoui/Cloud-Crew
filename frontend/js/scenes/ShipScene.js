// The ship: walls, floors, doors, and a crewmate who walks around inside a dark hull.
//
// The camera rides with the player and the hull is unlit except for the lamp the
// crewmate carries and the glow of each deck, so the ship is something you explore
// rather than a floor plan you read.

import {
  MAP, ROOMS, SPAWN, TILE, VOID, WALKABLE, WIDTH, HEIGHT, centre, roomBounds, tilesOf,
} from '../shipmap.js';
import { openPanel, isPanelOpen, closePanel } from '../panels/panel.js';
import * as hud from '../hud.js';
import { currentMission, isTaskDone, state } from '../state.js';
import * as hood from '../hood.js';

// Which floor sprite each deck uses, so rooms stop reading as one repeated panel.
// Corridors keep the plain plate, which is what makes a deck feel like somewhere else.
const DECK_FLOOR = {
  reactor: 'floor_stripe', storage_bay: 'floor_grate', crew_log: 'floor_hex',
  admin: 'floor_plate', database: 'floor_grate', comms: 'floor_hex',
  observatory: 'floor_hex', vault: 'floor_plate', bridge: 'floor_stripe',
};

// Camera zoom times the display's pixel ratio, so a nameplate is rasterised at roughly
// the physical pixels it will actually occupy. Capped: past 4 the texture cost stops
// buying visible sharpness.
const NAMEPLATE_RES = Math.min(4, 2 * (window.devicePixelRatio || 1));

const SPEED = 190;
const ZOOM = 2;
const LAMP = 360;          // diameter of the crewmate's lamp, in world pixels
const DECK_LIGHT = 420;    // halo over each working deck

export default class ShipScene extends Phaser.Scene {
  constructor() {
    super('Ship');
  }

  create() {
    this.mapW = WIDTH * TILE;
    this.mapH = HEIGHT * TILE;

    this.makeLightTexture();
    this.makeDustTexture();

    this.buildStarfield();
    this.buildMap();
    this.buildProps();
    this.buildPlayer();
    this.buildLighting();
    this.buildCamera();

    this.cursors = this.input.keyboard.createCursorKeys();
    this.wasd = this.input.keyboard.addKeys('W,A,S,D');

    // A room re-opens only after you have walked out of it, so closing a panel
    // doesn't instantly reopen it while you are still standing on the floor tile.
    this.armed = true;
    this.currentRoom = null;

    hud.mount({ onLobby: () => this.toLobby() });
    this.events.once('shutdown', () => hud.unmount());

    this.cameras.main.fadeIn(450, 5, 8, 16);
    this.shake = () => this.cameras.main.shake(220, 0.006);
    window.addEventListener('cc:shake', this.shake);
    this.events.once('shutdown', () => window.removeEventListener('cc:shake', this.shake));
  }

  /**
   * Back to the lobby.
   *
   * There was no way out of the ship short of reloading the page. Progress lives in
   * state and is untouched by this, so walking back into the lobby and launching again
   * resumes the same run rather than starting a new one.
   */
  toLobby() {
    closePanel();
    hood.close();
    hud.unmount();
    this.scene.start('Lobby');
  }

  /** Soft radial gradients used to punch holes in the darkness. */
  makeLightTexture() {
    for (const [key, size] of [['lamp', LAMP]]) {
      if (this.textures.exists(key)) continue;
      const canvas = this.textures.createCanvas(key, size, size);
      const ctx = canvas.getContext('2d');
      const r = size / 2;
      const grad = ctx.createRadialGradient(r, r, 0, r, r, r);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.5, 'rgba(255,255,255,0.9)');
      grad.addColorStop(0.8, 'rgba(255,255,255,0.4)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
      canvas.refresh();
    }
  }

  /**
   * Space, behind the hull.
   *
   * The map has 578 void tiles that draw nothing, so without this the ship sits on flat
   * background colour and its outline does not read. Stars are placed once as a static
   * tile sprite well behind everything, and scroll slower than the camera so the hull
   * has something to move against.
   */
  buildStarfield() {
    const key = 'stars';
    if (!this.textures.exists(key)) {
      const size = 512;
      const canvas = this.textures.createCanvas(key, size, size);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#05080f';
      ctx.fillRect(0, 0, size, size);
      // Deterministic: the same sky every run, so screenshots are comparable.
      let seed = 20260901;
      const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      for (let i = 0; i < 420; i++) {
        const r = rnd() * 1.4 + 0.25;
        const a = rnd() * 0.7 + 0.12;
        ctx.fillStyle = `rgba(207,227,255,${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(rnd() * size, rnd() * size, r, 0, Math.PI * 2);
        ctx.fill();
      }
      canvas.refresh();
    }

    this.stars = this.add
      .tileSprite(0, 0, this.mapW + TILE * 40, this.mapH + TILE * 40, key)
      .setOrigin(0, 0)
      .setScrollFactor(0.35)
      .setDepth(-100);
  }

  makeDustTexture() {
    if (this.textures.exists('dust')) return;
    const g = this.make.graphics({ add: false });
    g.fillStyle(0xcfe3ff, 1).fillCircle(3, 3, 3);
    g.generateTexture('dust', 6, 6);
    g.destroy();
  }

  /**
   * Build the ship, then bake it.
   *
   * Every floor plate, wall and drop shadow used to be its own game object -- about
   * 1,200 of them on this map, each one costing the renderer a slot in the display list
   * every single frame, for art that never changes. They are now drawn once into a
   * single RenderTexture the size of the ship and thrown away.
   *
   * The walls still need bodies to collide with, so those stay: as invisible static
   * sprites, which cost physics but nothing to draw. Doors, arrows, props and lights
   * stay live because they animate.
   */
  buildMap() {
    this.walls = this.physics.add.staticGroup();

    const baked = this.add.renderTexture(0, 0, this.mapW, this.mapH)
      .setOrigin(0, 0)
      .setDepth(-50);

    const stamp = (x, y, texture, { tint, angle = 0, w = TILE, h = TILE, alpha = 1 } = {}) => {
      const img = this.make.image({ x, y, key: texture, add: false })
        .setDisplaySize(w, h).setAngle(angle).setAlpha(alpha);
      if (tint !== undefined) img.setTint(tint);
      baked.draw(img, x, y);
      img.destroy();
    };

    // Floors first, then the shadows that fall on them, then the walls that cast them.
    // Three passes so the layering is explicit rather than an accident of tile order.
    for (let ty = 0; ty < HEIGHT; ty++) {
      for (let tx = 0; tx < WIDTH; tx++) {
        const ch = MAP[ty][tx];
        if (ch === VOID || ch === '#') continue;   // void shows the stars; walls come later
        const { x, y } = centre(tx, ty);
        stamp(x, y, this.floorTexture(tx, ty, ch), { tint: this.floorTint(ch) });
      }
    }

    // All the drop shadows as one Graphics, stamped in a single draw. Shapes only exist
    // on the `add` factory, not on `make`, so a per-tile shape here would both throw and
    // be wasteful.
    const shadows = this.make.graphics({ add: false });
    shadows.fillStyle(0x04070e, 0.5);
    for (let ty = 0; ty < HEIGHT; ty++) {
      for (let tx = 0; tx < WIDTH; tx++) {
        if (MAP[ty][tx] !== '#') continue;
        if (!this.openSides(tx, ty).s) continue;
        shadows.fillRect(tx * TILE, ty * TILE + TILE * 1.12, TILE, TILE * 0.26);
      }
    }
    baked.draw(shadows, 0, 0);
    shadows.destroy();

    for (let ty = 0; ty < HEIGHT; ty++) {
      for (let tx = 0; tx < WIDTH; tx++) {
        if (MAP[ty][tx] !== '#') continue;
        const { x, y } = centre(tx, ty);
        this.placeWall(tx, ty, x, y, stamp);
      }
    }

    // Doors animate (sealed hatches breathe), so they stay real objects.
    for (let ty = 0; ty < HEIGHT; ty++) {
      for (let tx = 0; tx < WIDTH; tx++) {
        if (MAP[ty][tx] !== '+') continue;
        const { x, y } = centre(tx, ty);
        this.placeDoor(tx, ty, x, y);
      }
    }
  }

  /** Which plate this tile gets. Decks read as somewhere else; corridors stay plain. */
  floorTexture(tx, ty, ch) {
    const room = ROOMS[ch];
    if (room) {
      const deck = DECK_FLOOR[room.id] || 'floor_plate';
      return (tx * 5 + ty * 11) % 9 === 0 ? 'floor_plate' : deck;
    }
    return ch === '.' && (tx * 7 + ty * 13) % 11 === 0 ? 'floor_grate' : 'floor_plate';
  }

  /** Which sides of a tile the player could stand on. */
  openSides(tx, ty) {
    return {
      n: WALKABLE.has(MAP[ty - 1]?.[tx]),
      s: WALKABLE.has(MAP[ty + 1]?.[tx]),
      e: WALKABLE.has(MAP[ty]?.[tx + 1]),
      w: WALKABLE.has(MAP[ty]?.[tx - 1]),
    };
  }

  /**
   * Pick the wall piece that fits, and turn it to face the room.
   *
   * The tileset draws one straight wall lit along its top edge and one corner lit
   * along top and left, so every other orientation is those two rotated.
   */
  placeWall(tx, ty, x, y, stamp) {
    const o = this.openSides(tx, ty);
    const open = ['n', 'e', 's', 'w'].filter((k) => o[k]);

    let texture = 'wall';
    let angle = 0;

    if (open.length === 1) {
      angle = { n: 0, e: 90, s: 180, w: 270 }[open[0]];
    } else if (open.length === 2 && ((o.n && o.s) || (o.e && o.w))) {
      texture = 'wall_pillar';
    } else if (open.length === 2) {
      texture = 'wall_corner';
      if (o.n && o.w) angle = 0;
      else if (o.n && o.e) angle = 90;
      else if (o.s && o.e) angle = 180;
      else angle = 270;
    } else if (open.length >= 3) {
      texture = 'wall_pillar';
    }

    // Interior hull with nothing walkable around it: push it back so the rooms read as
    // the lit part of the ship and the structure between them recedes.
    stamp(x, y, texture, { angle, tint: open.length ? undefined : 0x2b3450 });

    // The body is all that survives the bake. Invisible, so it costs collision and
    // nothing else.
    const wall = this.walls.create(x, y, texture);
    wall.setDisplaySize(TILE, TILE).refreshBody().setVisible(false);
  }

  placeDoor(tx, ty, x, y) {
    const room = this.roomAtDoor(tx, ty);
    if (room?.sealed) {
      // A sealed deck has to be genuinely shut, not just look it. Without a body here
      // the player walks straight through the welded hatch into an unfitted room.
      const blocker = this.walls.create(x, y, 'hatch_sealed');
      blocker.setDisplaySize(TILE, TILE).refreshBody().setVisible(false);

      const hatch = this.add.image(x, y, 'hatch_sealed').setDisplaySize(TILE, TILE);
      // The welded core keeps glowing, so a sealed deck still looks powered.
      this.tweens.add({
        targets: hatch, alpha: 0.72, duration: 1400, yoyo: true, repeat: -1, ease: 'Sine.inOut',
      });
      return;
    }
    const horizontal = !WALKABLE.has(MAP[ty]?.[tx - 1]) && !WALKABLE.has(MAP[ty]?.[tx + 1]);
    const door = this.add.image(x, y, horizontal ? 'door_h' : 'door_v');
    if (horizontal) door.setDisplaySize(TILE, TILE * 0.56);
    else door.setDisplaySize(TILE * 0.56, TILE);
  }

  /**
   * Corridors are dim and neutral; decks are lit and coloured.
   *
   * The old version tinted every room 34% toward its colour against the same base as
   * the corridor, so the whole ship read as one grey. Dropping the corridor and pushing
   * the deck tint up is what makes a doorway feel like crossing into somewhere.
   */
  floorTint(ch) {
    const room = ROOMS[ch];
    if (!room) return 0x6f7f9c;                       // corridor and doorway: dimmer
    const base = 0xaebdd8;
    const mix = room.sealed ? 16 : 52;                // sealed decks stay grey
    return Phaser.Display.Color.ObjectToColor(
      Phaser.Display.Color.Interpolate.ColorWithColor(
        Phaser.Display.Color.IntegerToColor(base),
        Phaser.Display.Color.IntegerToColor(room.colour),
        100,
        mix,
      ),
    ).color;
  }

  /**
   * Which room a doorway belongs to.
   *
   * This used to look only up and down, which was fine when every deck opened off one
   * horizontal corridor. The ship now has port and starboard spines with decks opening
   * sideways onto them, so a door's room is just as often to its left or right.
   */
  roomAtDoor(tx, ty) {
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const ch = MAP[ty + dy]?.[tx + dx];
      if (ROOMS[ch]) return ROOMS[ch];
    }
    return null;
  }

  buildProps() {
    this.zones = [];
    this.roomLights = [];

    for (const [digit, room] of Object.entries(ROOMS)) {
      const b = roomBounds(digit);

      const prop = this.add
        .image(b.cx, b.cy + 6, room.prop)
        .setDisplaySize(78, 78)
        .setAlpha(room.sealed ? 0.45 : 1);

      this.animateProp(prop, room);

      // Nameplates float above the darkness so the ship stays navigable. The service
      // sits under the deck name because that pairing is the whole conceit: this room
      // is not "like" Cloud Storage, it is Cloud Storage.
      // These are the only text left on the canvas, and the camera magnifies them 2x on
      // top of the canvas being upscaled to the window. setResolution renders the glyphs
      // into a larger texture first, so an in-world label stays as sharp as the DOM HUD
      // instead of going soft the way the old canvas HUD did.
      this.add
        .text(b.cx, b.top + 6, room.name, {
          fontFamily: 'Fredoka', fontSize: '13px',
          color: Phaser.Display.Color.IntegerToColor(room.colour).rgba,
          stroke: '#04060c', strokeThickness: 5,
        })
        .setResolution(NAMEPLATE_RES)
        .setOrigin(0.5, 0)
        .setDepth(60)
        .setAlpha(room.sealed ? 0.45 : 1);

      this.add
        .text(b.cx, b.top + 21, room.sealed ? 'not yet fitted' : room.service, {
          fontFamily: 'monospace', fontSize: '10px',
          color: room.sealed ? '#5b6580' : '#9fb3d9',
          stroke: '#04060c', strokeThickness: 4,
        })
        .setResolution(NAMEPLATE_RES)
        .setOrigin(0.5, 0)
        .setDepth(60)
        .setAlpha(room.sealed ? 0.5 : 0.9);

      this.roomLights.push({ x: b.cx, y: b.cy, sealed: room.sealed, colour: room.colour });
      this.zones.push({
        room,
        rect: new Phaser.Geom.Rectangle(b.left, b.top, b.width, b.height),
      });
    }

    this.dressCorridor();
    this.addDust();
  }

  /** Each deck moves in its own way, so the ship reads as powered rather than painted. */
  animateProp(prop, room) {
    if (room.sealed) return;

    if (room.id === 'reactor') {
      this.tweens.add({ targets: prop, angle: 360, duration: 16000, repeat: -1 });
      this.tweens.add({
        targets: prop, scale: prop.scale * 1.06,
        duration: 900, yoyo: true, repeat: -1, ease: 'Sine.inOut',
      });
      this.reactorProp = prop;
    } else if (room.id === 'crew_log') {
      // Screens flicker at irregular intervals rather than on a tidy loop.
      this.time.addEvent({
        delay: 2200, loop: true,
        callback: () => this.tweens.add({
          targets: prop, alpha: 0.55, duration: 70, yoyo: true, repeat: 1,
        }),
      });
    } else if (room.id === 'storage_bay') {
      this.tweens.add({
        targets: prop, y: prop.y - 3,
        duration: 2600, yoyo: true, repeat: -1, ease: 'Sine.inOut',
      });
    }
  }

  /**
   * Doorway arrows, vents and litter.
   *
   * Every position here used to be a hardcoded tile coordinate from the old 30x17 map,
   * which put the vents inside walls the moment the ship changed shape. Everything is
   * derived from MAP now, so the dressing follows the layout wherever it goes.
   */
  dressCorridor() {
    this.arrows = [];

    for (const { tx, ty } of tilesOf((ch) => ch === '+')) {
      const room = this.roomAtDoor(tx, ty);
      if (!room) continue;

      // Sit the arrow on the corridor side of the door and point it into the deck.
      const dir = [[0, -1], [0, 1], [-1, 0], [1, 0]]
        .find(([dx, dy]) => ROOMS[MAP[ty + dy]?.[tx + dx]]?.id === room.id);
      if (!dir) continue;
      const [dx, dy] = dir;
      const { x, y } = centre(tx - dx, ty - dy);
      const angle = dy === -1 ? 0 : dy === 1 ? 180 : dx === -1 ? 270 : 90;

      const arrow = this.add
        .image(x, y, 'arrow')
        .setDisplaySize(15, 15)
        .setAngle(angle)
        // setTintFill, not setTint: the arrow art is already cyan, and a multiply tint
        // turns an amber deck's arrow green. Fill replaces the colour outright, which
        // is what a flat chevron wants anyway.
        .setTintFill(room.colour)
        .setAlpha(room.sealed ? 0.18 : 0.7);

      if (!room.sealed) {
        this.tweens.add({
          targets: arrow, alpha: 0.26, duration: 1100,
          yoyo: true, repeat: -1, ease: 'Sine.inOut',
        });
        this.arrows.push({ arrow, roomId: room.id });
      }
    }

    // Vents on a sparse scatter of corridor tiles, and litter where the spines cross.
    const corridor = tilesOf((ch) => ch === '.');
    for (const { tx, ty } of corridor) {
      if ((tx * 13 + ty * 7) % 29 !== 0) continue;
      const { x, y } = centre(tx, ty);
      this.add.image(x, y, 'vent').setDisplaySize(TILE, TILE).setAlpha(0.45);
    }

    const litter = ['prop_mug', 'prop_boba', 'prop_wrench', 'prop_can', 'prop_phone'];
    let n = 0;
    for (const { tx, ty } of corridor) {
      if ((tx * 3 + ty * 17) % 41 !== 0) continue;
      const { x, y } = centre(tx, ty);
      this.add.image(x, y, litter[n % litter.length]).setDisplaySize(19, 19).setAlpha(0.85);
      n += 1;
    }

    this.paintWayfinding();
    window.addEventListener('cc:completed', this.wayfind = () => this.paintWayfinding());
    window.addEventListener('cc:mission', this.wayfind);
    this.events.once('shutdown', () => {
      window.removeEventListener('cc:completed', this.wayfind);
      window.removeEventListener('cc:mission', this.wayfind);
    });
  }

  /**
   * The ship tells you where to go.
   *
   * Doorway arrows into a deck that still owes the active mission an objective burn
   * brighter than the rest, so wayfinding is a property of the room you are looking at
   * rather than a marker floating over the HUD.
   */
  paintWayfinding() {
    const mission = currentMission();
    const wanted = new Set(
      mission.objectives
        .filter((o) => !isTaskDone(mission.id, o.task))
        .map((o) => o.room),
    );
    for (const { arrow, roomId } of this.arrows || []) {
      const live = wanted.has(roomId);
      arrow.setAlpha(live ? 0.95 : 0.28);
      arrow.setDisplaySize(live ? 19 : 13, live ? 19 : 13);
    }
  }

  /** Motes drifting through the corridor air, wherever the corridors happen to be. */
  addDust() {
    const corridor = tilesOf((ch) => ch === '.');
    const xs = corridor.map((t) => t.tx);
    const ys = corridor.map((t) => t.ty);

    this.add.particles(0, 0, 'dust', {
      x: { min: Math.min(...xs) * TILE, max: (Math.max(...xs) + 1) * TILE },
      y: { min: Math.min(...ys) * TILE, max: (Math.max(...ys) + 1) * TILE },
      lifespan: 6000,
      speedX: { min: -6, max: 6 },
      speedY: { min: -10, max: -2 },
      scale: { start: 0.5, end: 0 },
      alpha: { start: 0.22, end: 0 },
      quantity: 1,
      frequency: 420,
    });
  }

  buildPlayer() {
    const { x, y } = centre(SPAWN.tx, SPAWN.ty);
    this.player = this.physics.add.sprite(x, y, state.crew).setDisplaySize(26, 30).setDepth(10);
    this.player.body.setSize(this.player.width * 0.62, this.player.height * 0.62);
    this.player.setCollideWorldBounds(true);
    this.physics.add.collider(this.player, this.walls);

    this.baseScaleX = this.player.scaleX;
    this.baseScaleY = this.player.scaleY;
    this.step = 0;
  }

  /**
   * Light is added, not subtracted.
   *
   * An earlier version painted a dark sheet over the whole map each frame and erased
   * holes in it, which buried the tileset and cost a full-map repaint every tick.
   * Additive glows give the same sense of a lit ship, keep the art legible, and are
   * just sprites -- so they tween, and nothing has to be redrawn per frame.
   */
  buildLighting() {
    this.playerGlow = this.add
      .image(this.player.x, this.player.y, 'lamp')
      .setDisplaySize(LAMP, LAMP)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setAlpha(0.16)
      .setDepth(9);

    for (const l of this.roomLights) {
      if (l.sealed) continue;
      const glow = this.add
        .image(l.x, l.y, 'lamp')
        .setDisplaySize(DECK_LIGHT, DECK_LIGHT)
        .setBlendMode(Phaser.BlendModes.ADD)
        .setTint(l.colour)
        .setAlpha(0.13)
        .setDepth(8);
      // Deck lighting breathes very slightly, so the ship never looks frozen.
      this.tweens.add({
        targets: glow, alpha: 0.2,
        duration: 2600 + Math.random() * 1200,
        yoyo: true, repeat: -1, ease: 'Sine.inOut',
      });
    }
  }

  /**
   * Camera. Three things here were making movement feel worse than the frame rate was.
   *
   * startFollow's second argument is roundPixels, which snaps the camera to whole
   * pixels every frame. At a fractional zoom that quantises smooth motion into visible
   * steps -- the player slides, the world jerks. Off.
   *
   * The lerp was 0.11, so the camera took about twenty frames to catch up with the
   * crewmate. That trailing reads as input lag even at a perfect frame rate.
   *
   * And the zoom was 2.1. A fractional zoom samples every 32px tile across a
   * non-integer number of screen pixels, which softens the art and makes the seams
   * shimmer as you walk. 2 is the nearest value that maps tiles cleanly.
   */
  buildCamera() {
    this.physics.world.setBounds(0, 0, this.mapW, this.mapH);
    const cam = this.cameras.main;
    cam.setBounds(0, 0, this.mapW, this.mapH);
    cam.setZoom(ZOOM);
    cam.startFollow(this.player, false, 0.18, 0.18);
    cam.setDeadzone(48, 36);
  }

  update(_, delta) {
    const body = this.player.body;

    if (isPanelOpen()) {
      body.setVelocity(0, 0);
      this.paintLight();
      return;
    }

    const left = this.cursors.left.isDown || this.wasd.A.isDown;
    const right = this.cursors.right.isDown || this.wasd.D.isDown;
    const up = this.cursors.up.isDown || this.wasd.W.isDown;
    const down = this.cursors.down.isDown || this.wasd.S.isDown;

    const vx = (right ? 1 : 0) - (left ? 1 : 0);
    const vy = (down ? 1 : 0) - (up ? 1 : 0);
    const norm = vx && vy ? Math.SQRT1_2 : 1;
    body.setVelocity(vx * SPEED * norm, vy * SPEED * norm);

    if (vx) this.player.setFlipX(vx < 0);
    this.animateWalk(vx || vy, delta);
    this.paintLight();
    this.checkRooms();
  }

  /** A little squash on each stride, and a lean into the direction of travel. */
  animateWalk(moving, delta) {
    if (moving) {
      this.step += delta / 90;
      const bob = Math.sin(this.step) * 0.08;
      this.player.setScale(this.baseScaleX * (1 - bob * 0.5), this.baseScaleY * (1 + bob));
      this.player.setAngle(Math.sin(this.step * 0.5) * 3);
    } else {
      this.step = 0;
      this.player.setScale(this.baseScaleX, this.baseScaleY);
      this.player.setAngle(0);
    }
  }

  /** The crewmate's lamp rides along with them, and so does the minimap dot. */
  paintLight() {
    this.playerGlow.setPosition(this.player.x, this.player.y);
    hud.setPlayer(this.player.x, this.player.y);
  }

  checkRooms() {
    const inRoom = this.zones.find((z) =>
      Phaser.Geom.Rectangle.Contains(z.rect, this.player.x, this.player.y));

    if (!inRoom) {
      this.armed = true;
      if (this.currentRoom) {
        this.currentRoom = null;
        state.room = 'lobby';
        window.dispatchEvent(new Event('cc:room'));
      }
      return;
    }

    if (this.currentRoom !== inRoom.room.id) {
      this.currentRoom = inRoom.room.id;
      state.room = inRoom.room.id;
      window.dispatchEvent(new Event('cc:room'));
    }

    if (this.armed) {
      this.armed = false;
      openPanel(inRoom.room);
    }
  }
}
