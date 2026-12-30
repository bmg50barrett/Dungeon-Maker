/*
 * Hatched edges: the pen strokes a hand-drawn map has in the rock along its walls ("Dyson hatching").
 *
 * The method is the one Watabou describes for One Page Dungeon (patreon.com/posts/hatching-in-1pdg-31716880): points are
 * scattered at random but never closer together than a set distance (Poisson disk sampling), and at each one a cluster of
 * a few parallel strokes is drawn at an angle of its own. Here only the points near a floor are kept, with a ragged outer
 * edge, and each stroke is cut off half way to the neighbouring points, so that clusters meet without crossing.
 *
 * Every random number comes from the square a point is in, not from a running sequence. So the same map always has the
 * same strokes, and editing a room changes only the strokes near it.
 *
 * Pure functions, no drawing and no page. Units are squares of the map; nothing here changes the dungeon.
 */
(function () {
  const DM = (globalThis.DM = globalThis.DM || {});

  const GAP = 0.5; // the least distance between two clusters
  const TRIES = 14; // points tried in each square (the more, the fuller the cover)
  const BAND = 0.9; // how far from a floor clusters reach, on average
  const RAGGED = 0.3; // how much further or less far than that, either way
  const LINE_GAP = 0.13; // between the strokes of a cluster
  const HALF = 0.54; // half the length of a stroke that no neighbour cuts short, and half the width of a cluster
  const SHORTEST = 0.1; // a stroke cut shorter than this is left out
  const REACH = 2; // squares from a floor that are looked at
  const ENTRANCE_CLEAR = 0.62; // half the width of the way kept clear in front of an entrance, for its arrow
  const HATCH_MARGIN = BAND + RAGGED + HALF * Math.SQRT2; // the furthest a stroke can be from a floor

  /** A random number in [0, 1) that depends only on the four whole numbers given. */
  function noise(seed, x, y, n) {
    let h = seed ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(n + 1, 1274126177);
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  /** The angle between two directions of stroke, 0 to a quarter turn (a stroke has no front or back). */
  function between(a, b) {
    const d = Math.abs(a - b) % Math.PI;
    return Math.min(d, Math.PI - d);
  }

  /**
   * The strokes round the floors of a dungeon (one floor of it, see DM.floorView).
   * They may run in under the floors, which are drawn over them.
   * @returns {number[][]} [x0, y0, x1, y1] each, in squares
   */
  function hatchStrokes(d) {
    const pad = REACH + 1;
    const w = d.width + 2 * pad;
    const h = d.height + 2 * pad;
    const floor = new Uint8Array(w * h);
    for (const part of [d.rooms, d.halls]) for (const r of part) for (const [x, y] of r.cells) floor[(y + pad) * w + x + pad] = 1;
    // the squares of rock near a floor, and the floor squares along a wall (whose points hold back the ones beside them)
    const near = new Uint8Array(w * h);
    for (let y = pad; y < h - pad; y++) {
      for (let x = pad; x < w - pad; x++) {
        const i = y * w + x;
        if (!floor[i] || (floor[i - 1] && floor[i + 1] && floor[i - w] && floor[i + w])) continue;
        for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) near[i + dy * w + dx] = 1;
      }
    }
    const doors = d.entrances.filter((e) => e.kind !== 'stairs');
    const { DX, DY } = DM.DIRS;
    /** Is this point on the way in to an entrance, where its arrow is? */
    const onWayIn = (px, py) =>
      doors.some((e) => {
        const ax = px - (e.x + 0.5);
        const ay = py - (e.y + 0.5);
        return ax * DX[e.d] + ay * DY[e.d] > 0 && Math.abs(ax * DY[e.d]) + Math.abs(ay * DX[e.d]) < ENTRANCE_CLEAR;
      });
    /** How far a point in square (cx, cy) is from the nearest floor. */
    const toFloor = (cx, cy, px, py) => {
      let best = Infinity;
      for (let y = cy - REACH; y <= cy + REACH; y++) {
        for (let x = cx - REACH; x <= cx + REACH; x++) {
          if (x < 0 || y < 0 || x >= w || y >= h || !floor[y * w + x]) continue;
          const ox = Math.max(x - pad - px, 0, px - (x - pad + 1));
          const oy = Math.max(y - pad - py, 0, py - (y - pad + 1));
          best = Math.min(best, ox * ox + oy * oy);
        }
      }
      return Math.sqrt(best);
    };

    // points, never closer than GAP; each square keeps a list of its own, so only the squares round it have to be asked
    const seed = 0x68617463;
    const cells = new Array(w * h);
    const around = (cx, cy, reach) => {
      const found = [];
      for (let y = Math.max(0, cy - reach); y <= Math.min(h - 1, cy + reach); y++) {
        for (let x = Math.max(0, cx - reach); x <= Math.min(w - 1, cx + reach); x++) {
          const list = cells[y * w + x];
          if (list) for (const c of list) found.push(c);
        }
      }
      return found;
    };
    const clusters = [];
    for (let n = 0; n < TRIES; n++) {
      // (one try in every square, then the next: no square fills up before its neighbours have had a turn)
      for (let cy = 0; cy < h; cy++) {
        for (let cx = 0; cx < w; cx++) {
          const i = cy * w + cx;
          if (!near[i]) continue;
          const x = cx - pad + noise(seed, cx, cy, n * 8);
          const y = cy - pad + noise(seed, cx, cy, n * 8 + 1);
          let free = true;
          for (const c of around(cx, cy, 1)) {
            if ((c.x - x) * (c.x - x) + (c.y - y) * (c.y - y) < GAP * GAP) {
              free = false;
              break;
            }
          }
          if (!free) continue;
          const c = { x, y, cx, cy, n, angle: null };
          if (!cells[i]) cells[i] = [];
          cells[i].push(c);
          clusters.push(c);
        }
      }
    }

    // the ones that are drawn, and the angle of each: of a few, the one least like its neighbours'
    for (const c of clusters) {
      const reach = BAND + RAGGED * (2 * noise(seed, c.cx, c.cy, c.n * 8 + 2) - 1);
      if (toFloor(c.cx, c.cy, c.x, c.y) > reach || onWayIn(c.x, c.y)) continue;
      const beside = [];
      for (const o of around(c.cx, c.cy, 1)) if (o.angle !== null && Math.hypot(o.x - c.x, o.y - c.y) < GAP * 2) beside.push(o.angle);
      let best = -1;
      for (let k = 0; k < 4; k++) {
        const angle = noise(seed, c.cx, c.cy, c.n * 8 + 3 + k) * Math.PI;
        const apart = beside.reduce((m, a) => Math.min(m, between(a, angle)), Math.PI);
        if (apart > best) {
          best = apart;
          c.pick = angle;
        }
      }
      c.angle = c.pick;
    }

    const strokes = [];
    const lines = Math.floor(HALF / LINE_GAP);
    for (const c of clusters) {
      if (c.angle === null) continue;
      const ux = Math.cos(c.angle);
      const uy = Math.sin(c.angle);
      const others = [];
      for (const o of around(c.cx, c.cy, 2)) if (o !== c && o.angle !== null) others.push([o.x - c.x, o.y - c.y]);
      for (let k = -lines; k <= lines; k++) {
        const ox = -uy * k * LINE_GAP;
        const oy = ux * k * LINE_GAP;
        // ends a little uneven, as a hand leaves them
        let t0 = -HALF * (0.8 + 0.2 * noise(seed ^ 1, c.cx, c.cy, c.n * 32 + k + 8));
        let t1 = HALF * (0.8 + 0.2 * noise(seed ^ 2, c.cx, c.cy, c.n * 32 + k + 8));
        // keep the part nearer to this point than to any other
        for (const [bx, by] of others) {
          const along = ux * bx + uy * by;
          const room = (bx * bx + by * by) / 2 - (ox * bx + oy * by);
          if (Math.abs(along) < 1e-9) {
            if (room < 0) t1 = t0;
          } else if (along > 0) t1 = Math.min(t1, room / along);
          else t0 = Math.max(t0, room / along);
        }
        if (t1 - t0 < SHORTEST) continue;
        const s = [c.x + ox + ux * t0, c.y + oy + uy * t0, c.x + ox + ux * t1, c.y + oy + uy * t1];
        if (onWayIn(s[0], s[1]) || onWayIn(s[2], s[3])) continue;
        strokes.push(s);
      }
    }
    return strokes;
  }

  DM.hatchStrokes = hatchStrokes;
  DM.HATCH_MARGIN = HATCH_MARGIN;
})();
