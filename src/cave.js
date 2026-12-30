/*
 * Cave walls: the walls of the map as a cave has them, wavering and with rounded corners, instead of ruled along the grid.
 *
 * Only the drawing changes. The dungeon keeps its squares, and so do its doors and stairs: near them the walls run straight
 * and true, so that a door still fills its gap. Every wall is made of the sides of squares; a side is cut into short pieces,
 * the pieces near a corner are bent into a curve, and then every point is pushed a little by a smooth random field. Two
 * squares that share a side get the same points for it, so floors and walls always meet.
 *
 * The random field depends only on the place on the map, so the same map always has the same walls, and editing a room
 * leaves the walls elsewhere alone.
 *
 * Pure functions, no drawing and no page. Units are squares of the map.
 */
(function () {
  const DM = (globalThis.DM = globalThis.DM || {});

  const PIECES = 6; // in the side of a square
  const WAVES = [
    { size: 2.2, push: 0.27 }, // the big, slow wander of a wall
    { size: 0.9, push: 0.07 }, // the roughness on it
  ];
  const ROUND = 1.6; // how far from a corner its curve may begin (each corner has a share of this of its own)
  const STILL = 0.15; // up to this far from a door or stairs nothing moves...
  const FREE = 1.3; // ...and from here on everything does
  const CAVE_MARGIN = WAVES.reduce((sum, wave) => sum + wave.push, 0); // the furthest a wall can stray, across or down

  const STEP = [[1, 0], [0, 1], [-1, 0], [0, -1]]; // right, down, left, up
  const smooth = (t) => t * t * (3 - 2 * t);

  /** Smooth random values, -1 to 1, over the map; `n` picks one of several unrelated fields. */
  function field(x, y, n) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = smooth(x - x0);
    const fy = smooth(y - y0);
    const at = (ix, iy) => DM.placeNoise(0x63617665, ix, iy, n);
    const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
    const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
    return 2 * (top * (1 - fy) + bottom * fy) - 1;
  }

  /**
   * The outlines of a map with cave walls.
   * @param {object} grid
   * @param {number} grid.w, grid.h     size in squares
   * @param {Int32Array} grid.region    per square: 0 rock, above 0 a room, below 0 a hallway (a number for each)
   * @param {{h: Uint8Array, v: Uint8Array}} grid.wall  the sides with a wall: h[y * w + x] is the top of square (x, y),
   *   v[y * (w + 1) + x] its left side
   * @param {number[][]} [grid.still]   [x0, y0, x1, y1] boxes that the walls keep true round: doors (a box with no width) and stairs
   * @returns {{ walls: number[][][], rooms: number[][][], halls: number[][][] }} lists of [x, y] points: a line for each side
   *   with a wall, and closed outlines of the floors of the rooms and of the hallways
   */
  function caveOutline({ w, h, region, wall, still = [] }) {
    const regionAt = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : region[y * w + x]);
    /** The side that leaves corner point (x, y) in direction k: { flat, x, y } with (x, y) its left or top end. */
    const sideFrom = (x, y, k) => ({ flat: k % 2 === 0, x: k === 2 ? x - 1 : x, y: k === 3 ? y - 1 : y });
    const inside = (s) => s.x >= 0 && s.y >= 0 && (s.flat ? s.x < w && s.y <= h : s.x <= w && s.y < h);
    const idOf = (s) => (s.flat ? s.y * w + s.x : (h + 1) * w + s.y * (w + 1) + s.x);
    const hasWall = (s) => inside(s) && (s.flat ? wall.h[s.y * w + s.x] : wall.v[s.y * (w + 1) + s.x]) === 1;

    // what to keep clear of, by the square it is near, so that each point asks only about its own neighbourhood
    const nearby = new Map();
    for (const box of still) {
      for (let y = Math.floor(box[1] - FREE); y <= Math.floor(box[3] + FREE); y++) {
        for (let x = Math.floor(box[0] - FREE); x <= Math.floor(box[2] + FREE); x++) {
          const key = `${x},${y}`;
          if (!nearby.has(key)) nearby.set(key, []);
          nearby.get(key).push(box);
        }
      }
    }
    const distanceToStill = (x, y) => {
      let best = Infinity;
      for (const [x0, y0, x1, y1] of nearby.get(`${Math.floor(x)},${Math.floor(y)}`) || []) best = Math.min(best, Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1)));
      return best;
    };

    /** The directions of the walls at a corner point, if exactly two meet there, else null. */
    const wallsAt = (x, y) => {
      const ks = [0, 1, 2, 3].filter((k) => hasWall(sideFrom(x, y, k)));
      if (ks.length !== 2) return null;
      // (an opening there is a side between two regions without a wall: the wall ends at it)
      const q = [regionAt(x, y - 1), regionAt(x, y), regionAt(x - 1, y), regionAt(x - 1, y - 1)]; // round the point, from the upper right
      return q.filter((r, i) => r !== q[(i + 1) % 4]).length === 2 ? ks : null;
    };
    const isBend = (ks) => ks !== null && (ks[0] + ks[1]) % 2 === 1;

    // the curve at each corner: which sides it takes in, and how much of them
    const curves = new Map(); // side id -> [{ cx, cy, e, f, r }]
    for (let y = 0; y <= h; y++) {
      for (let x = 0; x <= w; x++) {
        const ks = wallsAt(x, y);
        if (!isBend(ks)) continue;
        /** How much of the wall in direction k this corner may bend: up to a junction or a door, or half way to the next corner. */
        const run = (k) => {
          for (let n = 1; n <= Math.ceil(ROUND * 2); n++) {
            const next = wallsAt(x + STEP[k][0] * n, y + STEP[k][1] * n);
            if (next === null) return n;
            if (isBend(next)) return n / 2;
          }
          return ROUND;
        };
        let r = Math.min(ROUND * (0.6 + 0.4 * DM.placeNoise(0x63617665, x, y, 9)), run(ks[0]), run(ks[1]));
        const [ax, ay] = [x + (STEP[ks[0]][0] + STEP[ks[1]][0]) * 0.5, y + (STEP[ks[0]][1] + STEP[ks[1]][1]) * 0.5];
        r = Math.min(r, distanceToStill(ax, ay)); // stairs in the corner keep the corner
        if (r <= 0.05) continue;
        for (const [k, other] of [ks, [ks[1], ks[0]]]) {
          for (let n = 0; n < r; n++) {
            const id = idOf(sideFrom(x + STEP[k][0] * n, y + STEP[k][1] * n, k));
            if (!curves.has(id)) curves.set(id, []);
            curves.get(id).push({ cx: x, cy: y, e: STEP[k], f: STEP[other], r });
          }
        }
      }
    }

    const push = (x, y) => {
      const d = distanceToStill(x, y);
      const share = d >= FREE ? 1 : d <= STILL ? 0 : smooth((d - STILL) / (FREE - STILL));
      if (share === 0) return [x, y];
      let dx = 0;
      let dy = 0;
      WAVES.forEach(({ size, push: far }, i) => {
        dx += far * field(x / size, y / size, i * 2);
        dy += far * field(x / size, y / size, i * 2 + 1);
      });
      return [x + dx * share, y + dy * share];
    };

    const made = new Map();
    /** The points of a side, from its left or top end. */
    const pointsOf = (s) => {
      const id = idOf(s);
      if (made.has(id)) return made.get(id);
      const bends = curves.get(id) || [];
      const points = [];
      for (let i = 0; i <= PIECES; i++) {
        let x = s.x + (s.flat ? i / PIECES : 0);
        let y = s.y + (s.flat ? 0 : i / PIECES);
        for (const { cx, cy, e, f, r } of bends) {
          const along = Math.abs(x - cx) + Math.abs(y - cy);
          if (along >= r) continue;
          // a quadratic curve from one wall to the other, of which this wall has the near half
          const u = 0.5 * (1 - along / r);
          const a = r * (1 - u) * (1 - u);
          const b = r * u * u;
          x = cx + e[0] * a + f[0] * b;
          y = cy + e[1] * a + f[1] * b;
          break;
        }
        points.push(push(x, y));
      }
      made.set(id, points);
      return points;
    };

    const walls = [];
    for (let y = 0; y <= h; y++) for (let x = 0; x < w; x++) if (wall.h[y * w + x]) walls.push(pointsOf({ flat: true, x, y }));
    for (let y = 0; y < h; y++) for (let x = 0; x <= w; x++) if (wall.v[y * (w + 1) + x]) walls.push(pointsOf({ flat: false, x, y }));

    /** The closed outlines of the squares that `is` accepts, going round with the floor on the right. */
    const outlines = (is) => {
      const from = new Map(); // corner point -> directions of the outline leaving it
      const leave = (x, y, k) => {
        const key = y * (w + 1) + x;
        if (!from.has(key)) from.set(key, []);
        from.get(key).push(k);
      };
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (!is(regionAt(x, y))) continue;
          if (!is(regionAt(x, y - 1))) leave(x, y, 0);
          if (!is(regionAt(x + 1, y))) leave(x + 1, y, 1);
          if (!is(regionAt(x, y + 1))) leave(x + 1, y + 1, 2);
          if (!is(regionAt(x - 1, y))) leave(x, y + 1, 3);
        }
      }
      const loops = [];
      for (const [start, ks] of from) {
        while (ks.length > 0) {
          let x = start % (w + 1);
          let y = Math.floor(start / (w + 1));
          let k = ks.pop();
          const loop = [];
          for (;;) {
            const points = pointsOf(sideFrom(x, y, k));
            for (let i = 0; i < PIECES; i++) loop.push(points[k < 2 ? i : PIECES - i]);
            x += STEP[k][0];
            y += STEP[k][1];
            const next = from.get(y * (w + 1) + x);
            if (next.length === 0) break;
            // (where two squares touch at a corner, stay with the same square)
            const right = next.indexOf((k + 1) % 4);
            k = next.splice(right >= 0 ? right : next.length - 1, 1)[0];
          }
          loops.push(loop);
        }
      }
      return loops;
    };
    return { walls, rooms: outlines((r) => r > 0), halls: outlines((r) => r < 0) };
  }

  DM.caveOutline = caveOutline;
  DM.CAVE_MARGIN = CAVE_MARGIN;
})();
