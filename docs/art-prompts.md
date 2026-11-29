# Cloud Crew — art generation prompts (round 2)

Three sheets. Generate each as **one image**, objects spaced apart on a transparent
background, same as the first sheet — the slicer auto-detects them.

## What changed from round 1, and why

The first sheet was beautiful but too detailed for the job. At 32 pixels a tile,
fine panel lines and rivets collapse into noise. Three rules fix it:

1. **Flat and bold.** Big shapes, few internal details, heavy dark outlines.
2. **High contrast between floors and walls.** Floors must be clearly *lighter*
   than walls, or rooms and corridors read as the same grey mush.
3. **One consistent camera.** Round 1 mixed flat top-down tiles with 3/4-angle
   props, so nothing sat together. Everything here is straight-down, 90°.

---

## STYLE BLOCK — paste this in front of every prompt below

> Clean 2D game sprite, straight top-down 90-degree view, flat vector style with
> bold dark outlines and almost no internal detail, large simple shapes, limited
> palette, high contrast, crisp edges, designed to stay readable when scaled down
> to 32 pixels. Transparent background. No text, no watermark, no drop shadow.
> Sci-fi spaceship, deep navy and slate metal with a single bright cyan accent.

---

# SHEET 1 — ENVIRONMENT TILESET ✅ DONE

Delivered and wired in as `frontend/assets/tileset.png`. All 12 tiles sliced
automatically. The walls now autotile: `placeWall()` in `ShipScene.js` looks at which
sides of each tile a player could stand on and picks the straight piece, the corner or
the pillar, then rotates it so the lit bevel faces the room.

Everything below is kept as the record of what was asked for.

---

This sheet is ~80% of the visual fix. Every tile must be a **perfect square** and
tile seamlessly against copies of itself.

Generate these as one image, spaced apart, each roughly the same square size:

1. **Floor tile, light** — a pale blue-grey metal floor panel, seamless square, only
   a thin darker seam around the border, nothing else inside.
2. **Floor tile, light with grating** — same pale panel with a simple row of three
   dark slots in the middle.
3. **Floor tile, accent stripe** — same pale panel with one bold flat stripe across
   it, pure white so it can be recoloured.
4. **Wall tile** — a solid very dark navy metal block, square, with a subtle lighter
   bevel along the top edge only.
5. **Wall corner** — same dark block with the lighter bevel along the top and left
   edges, forming an outer corner.
6. **Wall pillar** — a single square dark block with a bevel on all four edges.
7. **Door, horizontal** — a wide bright door set in a dark frame, two panels meeting
   in the middle, thin cyan light line down the seam, yellow-and-black hazard
   chevrons at each end.
8. **Door, vertical** — the same door rotated 90 degrees.
9. **Sealed hatch** — a dark square hatch welded shut with two crossed metal bars and
   a glowing orange core where they meet.
10. **Vent tile** — dark square grille with simple parallel slats.
11. **Hazard border tile** — square with diagonal yellow and black warning stripes.
12. **Floor arrow** — a single flat cyan chevron arrow pointing up, on transparent
    background, no tile behind it.

---

# SHEET 2 — ROOM CENTREPIECES AND DRESSING

Straight top-down, same flat style. These sit on the floor, so think "seen from
directly above".

**Room centrepieces** (each should read instantly at about 80 pixels):

1. **Reactor core** — a circular reactor set into the floor, concentric rings, glowing
   cyan centre, simple radial vents. Bold and symmetrical.
2. **Storage shelving** — a wide rack with three clearly separated empty bays.
3. **Crew log terminal** — a desk with a single large glowing cyan screen.
4. **Badge desk** — a desk with three flat ID cards laid on it, one gold, one silver,
   one plain grey.
5. **Server rack** — a cabinet with two columns of small status lights.

**Dressing** (small, used to fill empty floor):

6. **Pipe run, straight** — two parallel pipes crossing the tile.
7. **Pipe run, elbow** — the same pipes turning a corner.
8. **Cable bundle** — a loose coil of dark cables.
9. **Locker** — a narrow tall storage cabinet seen from above.
10. **Warning sign** — a simple triangular hazard sign lying flat.
11. **Toolbox** — a small closed metal case.
12. **Coffee mug** — a single mug seen from directly above.
13. **Potted plant** — a small round plant seen from directly above.
14. **Stacked crates** — two or three simple boxes stacked, seen from above.
15. **Floor puddle** — an irregular dark spill shape.

**Cargo crates** (for the Storage Bay task — keep these three clearly distinct):

16. **Crate, cyan** — a simple square crate with a bright cyan lid band.
17. **Crate, amber** — the same crate shape with an amber lid band.
18. **Crate, violet** — the same crate shape with a violet lid band.

---

# SHEET 3 — UI KIT AND LOGO

These are shown at normal screen size, not shrunk, so a little more detail is fine —
but keep the flat, bold style so they match.

**Service icons** (each a simple flat glyph in a rounded square badge):

1. **Compute icon** — a stylised container box with an upward arrow, cyan.
2. **Storage icon** — three stacked discs, amber.
3. **Database icon** — a cylinder with two bands, red.
4. **Identity icon** — a simple key, violet.
5. **Realtime icon** — a flame-like spark with a small orbit ring, green.

**Interface pieces:**

6. **Gauge** — a clean semicircular dial, five tick marks, one bold needle, dark
   housing. Simple enough to read instantly.
7. **Button, normal** — a wide rounded rectangle, dark fill, thin light border.
8. **Button, highlighted** — the same shape with a cyan border and faint cyan glow.
9. **Panel corner** — a single decorative bracket corner for framing a dialog.
10. **Status light, green** — a small round glowing indicator.
11. **Status light, red** — the same in red.

**Branding:**

12. **Logo mark** — a round mission-patch emblem: a simple jellybean astronaut
    silhouette holding a small cloud, bold and flat, gold rim.
13. **Wordmark** — the words **CLOUD CREW** in a chunky bold sci-fi display font,
    cyan with a dark outline, on transparent background. *(This is the one place
    text is wanted — ignore the "no text" rule in the style block for this item.)*

---

## When they land

Drop each PNG in `~/Downloads` and tell me the filenames. I will slice them, map
them to the ship, and rebuild the tiling so walls, floors and doors actually fit
together instead of being one repeated panel.
