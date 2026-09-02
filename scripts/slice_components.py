"""Slice the art sheet into individual sprite PNGs.

The sheet is one image with transparent gaps, so each sprite is a connected region
of non-transparent pixels. We label those regions, merge ones that visually belong
together (a sprite can have detached highlights), sort them into rows, and write one
PNG per sprite.

Run:  python scripts/slice_components.py
Then: names come from SPRITE_NAMES below, keyed by (row, column).
"""

import json
import pathlib
import sys
from collections import deque

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "frontend" / "assets"

ALPHA_MIN = 32       # below this a pixel counts as background
MIN_AREA = 900       # ignore specks
MERGE_GAP = 6        # boxes closer than this get merged into one sprite
PAD = 2              # transparent padding around each exported sprite

# One entry per generated sheet, keyed "row,col" -> filename stem. Anything not named
# here is still exported, as sprite_<row>_<col>, so a new sheet can be run first and
# named afterwards from the printed layout.
SHEETS = {
    "components.png": {
        "0,0": "crew_blue", "0,1": "crew_red", "0,2": "crew_lime", "0,3": "crew_orange",
        "0,4": "prop_headphones", "0,5": "prop_goggles", "0,6": "prop_beanie",

        "1,0": "prop_raygun", "1,1": "prop_knife", "1,2": "prop_wrench", "1,3": "prop_phone",
        "1,4": "prop_mug", "1,5": "prop_boba", "1,6": "prop_can", "1,7": "prop_thermos",
        "1,8": "prop_bottle",

        # Row 2's environment tiles are superseded by tileset.png below; the old wall
        # was a wide console panel being misused as a square wall.
        "2,0": "old_floor_plate", "2,1": "floor_hex", "2,2": "wall_lit", "2,3": "old_door",
        "2,4": "old_door_sealed",

        "3,0": "reactor_core", "3,1": "terminal_holo", "3,2": "gauge", "3,3": "server_rack",

        "4,0": "crate_cyan", "4,1": "crate_orange", "4,2": "crate_purple", "4,3": "shelf_unit",

        "5,0": "console_desk", "5,1": "badge_desk", "5,2": "prop_desk", "5,3": "emblem",
    },
    "tileset.png": {
        "0,0": "floor_plate", "0,1": "floor_grate", "0,2": "floor_stripe",
        "0,3": "wall", "0,4": "wall_corner", "0,5": "wall_pillar",

        "1,0": "door_h", "1,1": "door_v", "1,2": "hatch_sealed",
        "1,3": "vent", "1,4": "hazard", "1,5": "arrow",
    },
}


def label_regions(alpha, w, h):
    """8-connected components over the alpha mask, returned as bounding boxes."""
    seen = bytearray(w * h)
    boxes = []
    for start in range(w * h):
        if seen[start] or alpha[start] < ALPHA_MIN:
            continue
        queue = deque([start])
        seen[start] = 1
        x0 = x1 = start % w
        y0 = y1 = start // w
        area = 0
        while queue:
            idx = queue.popleft()
            area += 1
            x, y = idx % w, idx // w
            if x < x0: x0 = x
            if x > x1: x1 = x
            if y < y0: y0 = y
            if y > y1: y1 = y
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    nx, ny = x + dx, y + dy
                    if 0 <= nx < w and 0 <= ny < h:
                        n = ny * w + nx
                        if not seen[n] and alpha[n] >= ALPHA_MIN:
                            seen[n] = 1
                            queue.append(n)
        if area >= MIN_AREA:
            boxes.append([x0, y0, x1, y1])
    return boxes


def merge_close(boxes):
    """Merge boxes that touch or nearly touch, so one sprite stays one sprite."""
    merged = True
    while merged:
        merged = False
        out = []
        for box in boxes:
            for other in out:
                if (
                    box[0] <= other[2] + MERGE_GAP
                    and other[0] <= box[2] + MERGE_GAP
                    and box[1] <= other[3] + MERGE_GAP
                    and other[1] <= box[3] + MERGE_GAP
                ):
                    other[0] = min(other[0], box[0])
                    other[1] = min(other[1], box[1])
                    other[2] = max(other[2], box[2])
                    other[3] = max(other[3], box[3])
                    merged = True
                    break
            else:
                out.append(box)
        boxes = out
    return boxes


def group_rows(boxes):
    """Cluster sprites into visual rows by vertical overlap, then sort left to right."""
    boxes = sorted(boxes, key=lambda b: b[1])
    rows = []
    for box in boxes:
        centre = (box[1] + box[3]) / 2
        for row in rows:
            top = min(b[1] for b in row)
            bottom = max(b[3] for b in row)
            if top <= centre <= bottom:
                row.append(box)
                break
        else:
            rows.append([box])
    return [sorted(row, key=lambda b: b[0]) for row in rows]


def slice_sheet(filename: str, names: dict, manifest: dict) -> None:
    path = OUT / filename
    if not path.exists():
        print(f"  (skipping {filename}: not present)")
        return

    sheet = Image.open(path).convert("RGBA")
    w, h = sheet.size
    alpha = sheet.getchannel("A").tobytes()

    rows = group_rows(merge_close(label_regions(alpha, w, h)))
    print(f"\n{filename}: {sum(len(r) for r in rows)} sprites in {len(rows)} rows")

    for r, row in enumerate(rows):
        for c, (x0, y0, x1, y1) in enumerate(row):
            name = names.get(f"{r},{c}", f"sprite_{r}_{c}")
            box = (
                max(0, x0 - PAD),
                max(0, y0 - PAD),
                min(w, x1 + 1 + PAD),
                min(h, y1 + 1 + PAD),
            )
            sheet.crop(box).save(OUT / f"{name}.png")
            manifest[name] = {
                "sheet": filename, "row": r, "col": c,
                "w": box[2] - box[0], "h": box[3] - box[1],
            }
        print(f"  row {r}: " + ", ".join(
            names.get(f"{r},{c}", f"sprite_{r}_{c}") for c in range(len(row))))


def main():
    manifest = {}
    for filename, names in SHEETS.items():
        slice_sheet(filename, names, manifest)

    if not manifest:
        sys.exit("no sheets found in frontend/assets")

    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True))
    print(f"\n{len(manifest)} sprites written to {OUT}")


if __name__ == "__main__":
    main()
