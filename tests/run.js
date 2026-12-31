/*
 * Headless validation of the dungeon generator. Run with:  node tests/run.js
 *
 * Generates many dungeons across the whole input range and checks, for each:
 *   - requested room count / entrance count are honoured
 *   - rooms are single connected rectilinear shapes (no holes, no bow-ties)
 *   - no two rooms/hallways overlap
 *   - every room can be reached from every other room
 *   - every door/opening joins the two cells it claims to
 *   - hallways are continuous 1-cell-wide paths that touch nothing but their rooms
 *   - entrances sit on exterior walls
 * and prints statistics on room sizes and connection types.
 */
require('../src/rng.js');
require('../src/shapes.js');
require('../src/layout.js');
require('../src/building.js');
require('../src/generator.js');
require('../src/edit.js');
require('../src/history.js');
require('../src/labels.js');
require('../src/palette.js');
require('../src/encounters.js');
require('../src/treasure.js');
require('../src/details.js');
require('../src/share.js');
const DM = globalThis.DM;
const { DX, DY, OPP } = DM.DIRS;

let failures = 0;
function fail(ctx, msg) {
  failures++;
  if (failures <= 25) console.log(`  FAIL [${ctx}] ${msg}`);
}

function checkDungeon(dun, ctx, opts = {}) {
  const W = dun.width + 2; // 1-cell padding around the map
  const H = dun.height + 2;
  const owner = new Int32Array(W * H); // +room+1, -(hall+1)
  const at = (x, y) => (x < -1 || y < -1 || x > dun.width || y > dun.height ? 0 : owner[(y + 1) * W + x + 1]);

  // --- rooms
  const allowedShapes = new Set(dun.params.roomShapes);
  const smallestAllowed = Math.min(...dun.params.roomShapes.map((k) => DM.SHAPE_MIN_AREA[k]));
  const reportedShortfall = opts.allowShortfall && dun.rooms.length < dun.params.roomCount && dun.warnings.some((w) => /^Could only fit/.test(w));
  if (dun.rooms.length !== dun.params.roomCount && !reportedShortfall) {
    fail(ctx, `placed ${dun.rooms.length} rooms, wanted ${dun.params.roomCount} (warnings: ${dun.warnings.join('; ')})`);
  }
  for (const r of dun.rooms) {
    for (const [x, y] of r.cells) {
      if (x < 0 || y < 0 || x >= dun.width || y >= dun.height) {
        fail(ctx, `room ${r.id} cell out of bounds`);
        continue;
      }
      if (owner[(y + 1) * W + x + 1] !== 0) fail(ctx, `cell (${x},${y}) owned twice`);
      owner[(y + 1) * W + x + 1] = r.id + 1;
    }
    // shape validity
    const bw = r.bbox.w;
    const bh = r.bbox.h;
    const g = new Uint8Array(bw * bh);
    for (const [x, y] of r.cells) g[(y - r.bbox.y) * bw + (x - r.bbox.x)] = 1;
    if (!DM.isValidShape(g, bw, bh)) fail(ctx, `room ${r.id} (${r.kind}) is not a valid rectilinear shape`);
    // width is across the map (x), length is up and down it (y); rooms are never turned to fit
    if (bw < dun.params.minRoomWidth || bh < dun.params.minRoomLength) {
      fail(ctx, `room ${r.id} (${r.kind}) is ${bw} wide x ${bh} long, under the ${dun.params.minRoomWidth} x ${dun.params.minRoomLength} minimum`);
    }
    // only shapes that are switched on, except plain rectangles for rooms none of them fit
    if (!allowedShapes.has(r.kind)) {
      const noMinimum = dun.params.minRoomWidth === 1 && dun.params.minRoomLength === 1;
      if (r.kind !== 'rect') fail(ctx, `room ${r.id} is a ${r.kind}, which is switched off`);
      else if (noMinimum && r.area > smallestAllowed + 3) fail(ctx, `room ${r.id} (area ${r.area}) is a rectangle although a switched-on shape fits`);
      else if (!dun.warnings.some((w) => /plain rectangle/.test(w))) fail(ctx, `room ${r.id} fell back to a rectangle without a warning`);
    }
    if (r.area !== r.cells.length) fail(ctx, `room ${r.id} area mismatch`);
    const [lx, ly] = r.labelCell;
    if (at(lx, ly) !== r.id + 1) fail(ctx, `room ${r.id} label cell is not inside the room`);
    // the number goes on a cell with floor on all eight sides whenever the room has one (in an L or T the middle can fall
    // beside a notch), so the number is never drawn over a wall; a very narrow room has none, and its number spills over the walls
    {
      const floor = new Set(r.cells.map((c) => `${c[0]},${c[1]}`));
      const surrounded = ([x, y]) => [-1, 0, 1].every((dy) => [-1, 0, 1].every((dx) => floor.has(`${x + dx},${y + dy}`)));
      if (r.cells.some((c) => surrounded(c) && !DM.labelHitsStair(r, c, dun.stairs || [])) && !surrounded(r.labelCell)) fail(ctx, `room ${r.id} (${r.kind}): the number is beside a wall although the room has a cell with floor all round`);
    }
  }
  const labels = dun.rooms.map((r) => r.label).sort((a, b) => a - b);
  labels.forEach((l, i) => {
    if (l !== i + 1) fail(ctx, 'room labels are not 1..N');
  });

  // --- halls
  for (const h of dun.halls) {
    if (h.cells.length === 0) fail(ctx, `hall ${h.id} has no cells`);
    for (const [x, y] of h.cells) {
      if (owner[(y + 1) * W + x + 1] !== 0) fail(ctx, `hall ${h.id} overlaps something at (${x},${y})`);
      owner[(y + 1) * W + x + 1] = -(h.id + 1);
    }
    // a hallway may branch, but it is one connected piece of passage
    const mine = new Set(h.cells.map(([x, y]) => `${x},${y}`));
    const seenCells = new Set([`${h.cells[0][0]},${h.cells[0][1]}`]);
    const todo = [h.cells[0]];
    while (todo.length) {
      const [x, y] = todo.pop();
      for (let d = 0; d < 4; d++) {
        const key = `${x + DX[d]},${y + DY[d]}`;
        if (mine.has(key) && !seenCells.has(key)) (seenCells.add(key), todo.push([x + DX[d], y + DY[d]]));
      }
    }
    if (seenCells.size !== h.cells.length) fail(ctx, `hall ${h.id} is not one connected piece (${seenCells.size}/${h.cells.length})`);
    // hallways are as wide as asked (1 cell unless a width was set): no 2x2 blocks of passage in a 1-wide one
    for (const [x, y] of h.cells) {
      if (dun.params.hallWidth === 1 && mine.has(`${x + 1},${y}`) && mine.has(`${x},${y + 1}`) && mine.has(`${x + 1},${y + 1}`)) {
        fail(ctx, `hall ${h.id} is wider than one cell at (${x},${y})`);
      }
    }
  }

  // --- connections
  const adj = dun.rooms.map(() => []);
  const linkedPairs = new Set();
  for (const c of dun.connections) {
    // every room served by the same connection can reach every other
    for (const x of c.rooms) for (const y of c.rooms) if (x !== y) adj[x].push(y);
    for (let i = 0; i < c.rooms.length; i++) {
      for (let j = i + 1; j < c.rooms.length; j++) {
        const key = [c.rooms[i], c.rooms[j]].sort((p, q) => p - q).join('-');
        if (linkedPairs.has(key)) fail(ctx, `rooms ${key} are connected more than once`);
        linkedPairs.add(key);
      }
    }
    if (new Set(c.rooms).size !== c.rooms.length) fail(ctx, `connection ${c.id} lists a room twice`);

    if (c.type !== 'door' && c.type !== 'hall') fail(ctx, `connection ${c.id} has type ${c.type}`);
    if (c.type === 'door') {
      if (c.hall !== null) fail(ctx, `door connection ${c.id} has a hallway`);
      // a doorway is through a shared wall, in every spacing
      const [a, b] = c.rooms;
      if (c.rooms.length !== 2) fail(ctx, `door connection ${c.id} should join exactly 2 rooms`);
      if (c.openings.length !== 1) fail(ctx, `door connection ${c.id} should have 1 opening`);
      for (const o of c.openings) {
        const mine = at(o.x, o.y);
        if (mine !== a + 1 && mine !== b + 1) fail(ctx, `door ${c.id}: cell not in a connected room`);
        if (o.room !== mine - 1) fail(ctx, `door ${c.id}: opening.room does not match its cell`);
        const expect = mine === a + 1 ? b + 1 : a + 1;
        if (at(o.x + DX[o.d], o.y + DY[o.d]) !== expect) fail(ctx, `door ${c.id}: does not join rooms ${a} and ${b}`);
        if (o.style !== 'door' && o.style !== 'open') fail(ctx, `door connection ${c.id}: style ${o.style}`);
      }
    } else {
      const hall = dun.halls[c.hall];
      if (!hall) {
        fail(ctx, `hall connection ${c.id} has no hall`);
        continue;
      }
      if (c.rooms.length < 2) fail(ctx, `hall connection ${c.id} joins fewer than 2 rooms`);
      if (JSON.stringify(hall.rooms) !== JSON.stringify(c.rooms)) fail(ctx, `hall ${hall.id}: rooms differ from its connection`);
      if (c.openings.length !== c.rooms.length) fail(ctx, `hall connection ${c.id}: ${c.openings.length} openings for ${c.rooms.length} rooms`);
      // every room served by the hallway has exactly one opening into it
      const served = new Set();
      for (const o of c.openings) {
        if (!c.rooms.includes(o.room)) fail(ctx, `hall ${c.id}: opening for room ${o.room}, which the hall does not serve`);
        if (served.has(o.room)) fail(ctx, `hall ${c.id}: room ${o.room} has two openings`);
        served.add(o.room);
        if (at(o.x, o.y) !== o.room + 1) fail(ctx, `hall ${c.id}: opening cell is not in room ${o.room}`);
        if (at(o.x + DX[o.d], o.y + DY[o.d]) !== -(hall.id + 1)) fail(ctx, `hall ${c.id}: opening for room ${o.room} does not lead into the hall`);
        if (o.style !== 'door' && o.style !== 'open') fail(ctx, `hall ${c.id}: bad opening style ${o.style}`);
      }
      // hall cells may only touch themselves and the rooms the hallway serves
      for (const [x, y] of hall.cells) {
        for (let d = 0; d < 4; d++) {
          const v = at(x + DX[d], y + DY[d]);
          if (v === 0 || v === -(hall.id + 1)) continue;
          if (v < 0 || !c.rooms.includes(v - 1)) fail(ctx, `hall ${hall.id} touches a foreign region at (${x},${y})`);
        }
      }
    }
  }

  // --- room spacing: rooms never closer than the least gap unless a door joins them (which overrides it), and rooms a hallway joins are within the greatest
  const gaps = DM.SPACING_GAPS[dun.params.spacing];
  if (!gaps) {
    fail(ctx, `spacing is ${dun.params.spacing}`);
  } else {
    const perim = dun.rooms.map((r) => r.cells.filter(([x, y]) => [0, 1, 2, 3].some((d) => at(x + DX[d], y + DY[d]) !== r.id + 1)));
    // empty squares between two rooms in a straight line (a room at a corner is 0 apart); exact up to `cap`, else cap + 1
    const gapBetween = (i, j, cap) => {
      const a = dun.rooms[i].bbox;
      const b = dun.rooms[j].bbox;
      const lower = Math.max(0, b.x - (a.x + a.w - 1), a.x - (b.x + b.w - 1), b.y - (a.y + a.h - 1), a.y - (b.y + b.h - 1));
      if (lower - 1 > cap) return cap + 1;
      let best = Infinity;
      for (const [x, y] of perim[i]) for (const [p, q] of perim[j]) best = Math.min(best, Math.max(Math.abs(x - p), Math.abs(y - q)));
      return best - 1;
    };
    for (let i = 0; i < dun.rooms.length; i++) {
      for (let j = i + 1; j < dun.rooms.length; j++) {
        const g = gapBetween(i, j, gaps.min);
        const byDoor = dun.connections.some((c) => c.type === 'door' && c.rooms.includes(i) && c.rooms.includes(j));
        if (g < gaps.min && !byDoor) fail(ctx, `rooms ${i} and ${j} are ${g} apart; ${dun.params.spacing} rooms keep ${gaps.min} unless a door joins them`);
      }
    }
    for (const c of dun.connections) {
      if (c.type !== 'hall') continue;
      // a spine is not held to the spacing's greatest gap: its own length is how far apart its rooms may be
      const hall = dun.halls[c.hall];
      const most = hall.kind === 'spine' ? Math.max(gaps.max, hall.cells.length) : gaps.max;
      for (const r of c.rooms) {
        // every room a hallway serves has another one it serves within that distance
        if (!c.rooms.some((q) => q !== r && gapBetween(r, q, most) <= most)) fail(ctx, `connection ${c.id}: room ${r} is more than ${most} from every room it is joined to (${dun.params.spacing})`);
      }
    }
  }

  // reachability
  const seen = new Set([0]);
  const stack = [0];
  while (stack.length) {
    for (const n of adj[stack.pop()]) if (!seen.has(n)) (seen.add(n), stack.push(n));
  }
  if (seen.size !== dun.rooms.length) fail(ctx, `only ${seen.size}/${dun.rooms.length} rooms are reachable`);

  // --- entrances
  const outside = new Uint8Array(W * H);
  const q = [0];
  outside[0] = 1;
  while (q.length) {
    const k = q.pop();
    const x = k % W;
    const y = (k - x) / W;
    for (let d = 0; d < 4; d++) {
      const nx = x + DX[d];
      const ny = y + DY[d];
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx;
      if (!outside[j] && owner[j] === 0) (outside[j] = 1, q.push(j));
    }
  }
  const want = dun.params.entrances;
  if (dun.entrances.length !== want && dun.warnings.length === 0) fail(ctx, `entrances ${dun.entrances.length}/${want} without a warning`);
  if (dun.entrances.length === 0 && !(dun.level > 1)) fail(ctx, 'no entrances'); // (a floor below the first has none: its stairs are the way in)
  const seenEdges = new Set();
  const stairCells = new Set();
  const doorCells = new Set(); // both cells of every doorway / hallway opening
  for (const c of dun.connections) {
    for (const o of c.openings) {
      doorCells.add(`${o.x},${o.y}`);
      doorCells.add(`${o.x + DX[o.d]},${o.y + DY[o.d]}`);
    }
  }
  const labelsSeen = new Set();
  for (const e of dun.entrances) {
    if (labelsSeen.has(e.label)) fail(ctx, `entrance label ${e.label} used twice`);
    labelsSeen.add(e.label);
    if (e.kind !== 'door' && e.kind !== 'stairs') fail(ctx, `entrance ${e.label} has kind ${e.kind}`);
    if (e.d < 0 || e.d > 3) fail(ctx, `entrance ${e.label} has direction ${e.d}`);
    if (e.kind === 'stairs') {
      // a floor marker inside a room: only allowed when entrances are not limited to the outer edge
      if (dun.params.edgeEntrancesOnly) fail(ctx, `stairs entrance ${e.label} although entrances are edge-only`);
      if (at(e.x, e.y) !== e.room + 1) fail(ctx, `stairs ${e.label} is not on a floor cell of its room`);
      const key = `${e.x},${e.y}`;
      if (stairCells.has(key)) fail(ctx, `stairs ${e.label} shares a cell with another stairs entrance`);
      stairCells.add(key);
      if (dun.rooms[e.room].area >= 6 && doorCells.has(key)) fail(ctx, `stairs ${e.label} blocks a doorway`);
      continue;
    }
    if (at(e.x, e.y) !== e.room + 1) fail(ctx, `entrance ${e.label} is not on a room cell`);
    const nx = e.x + DX[e.d];
    const ny = e.y + DY[e.d];
    if (at(nx, ny) !== 0 || !outside[(ny + 1) * W + nx + 1]) fail(ctx, `entrance ${e.label} does not open to the outside`);
    // a straight line out from the door must not meet any room or hallway
    for (let x = nx, y = ny; x >= 0 && y >= 0 && x < dun.width && y < dun.height; x += DX[e.d], y += DY[e.d]) {
      if (at(x, y) !== 0) {
        fail(ctx, `entrance ${e.label} is shut in: a line out from it hits ${at(x, y) > 0 ? `room ${at(x, y)}` : `hall ${-at(x, y) - 1}`} at (${x},${y})`);
        break;
      }
    }
    const key = `${e.x},${e.y},${e.d}`;
    if (seenEdges.has(key)) fail(ctx, `entrance ${e.label} duplicated`);
    seenEdges.add(key);
  }
  if (dun.entrances[0] && dun.rooms[dun.entrances[0].room].label !== 1) fail(ctx, 'room 1 should be the first entrance room');

  // --- hallway types: nothing that is switched off was used
  const hallTypesOn = new Set(dun.params.hallTypes);
  // (a gauntlet has no spines, so with only spines (and Branching) on it builds short hallways: the one allowed exception)
  if (dun.params.layout === 'gauntlet' && !dun.params.hallTypes.some((k) => k === 'short' || k === 'curly')) hallTypesOn.add('short');
  const hallCounts = dun.stats.hallTypeCounts;
  for (const t of DM.HALL_TYPES) {
    if (typeof hallCounts[t] !== 'number') fail(ctx, `stats.hallTypeCounts has no count for ${t}`);
    else if (!hallTypesOn.has(t) && hallCounts[t] > 0) fail(ctx, `${t} hallways are switched off but ${hallCounts[t]} were built`);
  }
  // --- hallway doors: 'none' means every hallway opening is an open archway, 'all' that every one has a door
  const hallOpenings = dun.connections.filter((c) => c.type === 'hall').flatMap((c) => c.openings);
  if (dun.params.hallDoors === 'none' && hallOpenings.some((o) => o.style !== 'open')) fail(ctx, 'hallway doors are off but a hallway opening has a door');
  if (dun.params.hallDoors === 'all' && hallOpenings.some((o) => o.style !== 'door')) fail(ctx, 'hallway doors are on for all but a hallway opening is open');
  // ... and so for the doorways between rooms (unless the dungeon is from a link made before Doors was about them)
  const doorways = dun.connections.filter((c) => c.type === 'door').flatMap((c) => c.openings);
  if (dun.params.hallDoors === 'none' && !dun.params.closedDoorways && doorways.some((o) => o.style !== 'open')) fail(ctx, 'Doors is None but a doorway between rooms has a door');
  if ((dun.params.hallDoors === 'all' || dun.params.closedDoorways) && doorways.some((o) => o.style !== 'door')) fail(ctx, 'every doorway should have a door but one is open');
  const multiRoom = dun.connections.filter((c) => c.type === 'hall' && c.rooms.length > 2).length;
  // every hallway says how it started, and that is one of the ways that are on
  for (const h of dun.halls) {
    if (!DM.HALL_KINDS.includes(h.kind)) fail(ctx, `hallway ${h.id} has kind ${h.kind}`);
    else if (!hallTypesOn.has(h.kind)) fail(ctx, `hallway ${h.id} is a ${h.kind} hallway but that type is switched off`);
    // a spine always has rooms lined up along it: it joins at least 3 rooms, whatever else is on
    if (h.kind === 'spine' && h.rooms.length < 3) fail(ctx, `spine hallway ${h.id} serves only ${h.rooms.length} rooms`);
    // a spine takes rooms along its sides whatever else is on; without Branching nothing else does
    if (!hallTypesOn.has('branching') && h.kind !== 'spine' && h.rooms.length > 2) fail(ctx, `branching is off but a ${h.kind} hallway serves ${h.rooms.length} rooms`);
  }
  if (hallTypesOn.has('branching') && multiRoom > 0 && hallCounts.branching === 0) fail(ctx, 'a hallway serves 3+ rooms but no branching was counted');
}


function randomParams(rng) {
  return {
    roomCount: rng.int(1, 99),
    avgRoomSize: rng.pick([1, 2, 3, 5, 9, 16, 25, 40, 64, 100, 200, 400, 999, rng.int(1, 999)]),
    minRoomWidth: rng.pick([undefined, 1, 1, 2, 3, 5, 8, 12, rng.int(1, 30)]),
    minRoomLength: rng.pick([undefined, 1, 1, 2, 3, 5, 8, 12, rng.int(1, 30)]),
    sizeVariance: rng.pick([0, 10, 30, 50, 75, 100, rng.int(0, 100)]),
    entrances: rng.pick([1, 2, 3, 5, 10, rng.int(1, 10)]),
    connectionType: rng.pick(['door', 'hall']),
    connectionRandomness: rng.pick([0, 14, 14, 50, 100, rng.int(0, 100)]),
    edgeEntrancesOnly: rng.pick([true, false]),
    // all shapes (omitted) half of the time, otherwise a random non-empty subset
    roomShapes: rng.chance(0.5) ? undefined : randomSubset(rng, DM.SHAPE_KINDS),
    hallTypes: randomHallTypes(rng),
    hallDoors: rng.pick([undefined, 'none', 'less', 'more', 'all']),
    spacing: rng.pick([undefined, ...DM.SPACINGS]),
  };
}

function randomSubset(rng, items) {
  const picked = items.filter(() => rng.chance(0.4));
  return picked.length > 0 ? picked : [rng.pick(items)];
}

/** All hallway types (omitted) half of the time, otherwise a random subset that can still start a hallway. */
function randomHallTypes(rng) {
  if (rng.chance(0.5)) return undefined;
  const picked = randomSubset(rng, DM.HALL_TYPES);
  if (!picked.some((k) => DM.HALL_KINDS.includes(k))) picked.push(rng.pick(DM.HALL_KINDS));
  return picked;
}

// ---------------------------------------------------------------------------

console.log('== parameter validation');
{
  const bad = [
    { roomCount: 0 }, { roomCount: 100 }, { roomCount: 1.5 }, { roomCount: '' },
    { avgRoomSize: 0 }, { avgRoomSize: 1000 }, { entrances: 0 }, { entrances: 11 }, { sizeVariance: 101 }, { sizeVariance: -1 },
    { connectionType: 'cave' },
    { connectionRandomness: -1 }, { connectionRandomness: 101 }, { connectionRandomness: 14.5 }, { connectionRandomness: '' }, { connectionRandomness: 'abc' },
    { edgeEntrancesOnly: 'yes' }, { edgeEntrancesOnly: 1 }, { edgeEntrancesOnly: 'false' },
    { roomShapes: [] }, { roomShapes: ['hexagon'] }, { roomShapes: ['L', 'bogus'] }, { roomShapes: 'L' }, { roomShapes: [1] }, { roomShapes: {} },
    { minRoomWidth: 0 }, { minRoomWidth: 31 }, { minRoomWidth: -2 }, { minRoomWidth: 2.5 }, { minRoomWidth: '' }, { minRoomWidth: 'big' },
    { minRoomLength: 0 }, { minRoomLength: 31 }, { minRoomLength: -2 }, { minRoomLength: 2.5 }, { minRoomLength: '' }, { minRoomLength: 'long' },
    { spacing: 'roomy' }, { spacing: '' }, { spacing: 1 }, { spacing: ['normal'] }, { spacing: 'Normal' }, { spacing: true },
  ];
  const good = { roomCount: 10, avgRoomSize: 25, sizeVariance: 30, entrances: 2, connectionType: 'door', connectionRandomness: 14, edgeEntrancesOnly: true };
  for (const patch of bad) {
    const v = DM.validateParams({ ...good, ...patch });
    if (v.ok) fail('validate', `accepted ${JSON.stringify(patch)}`);
  }
  if (!DM.validateParams(good).ok) fail('validate', 'rejected valid params');
  for (const edge of [{ roomCount: 1 }, { roomCount: 99 }, { avgRoomSize: 1 }, { avgRoomSize: 999 }, { entrances: 1 }, { entrances: 10 }, { sizeVariance: 0 }, { sizeVariance: 100 }, { connectionRandomness: 0 }, { connectionRandomness: 100 }, { connectionRandomness: '37' }]) {
    if (!DM.validateParams({ ...good, ...edge }).ok) fail('validate', `rejected boundary ${JSON.stringify(edge)}`);
  }
  if (!DM.validateParams({ ...good, edgeEntrancesOnly: false }).ok) fail('validate', 'rejected edgeEntrancesOnly=false');
  const { edgeEntrancesOnly: _omitEdge, ...withoutEdge } = good;
  const edgeDefault = DM.validateParams(withoutEdge);
  if (!edgeDefault.ok || edgeDefault.params.edgeEntrancesOnly !== true) fail('validate', 'edgeEntrancesOnly should default to true');
  // omitted -> default of 14 (about 1 in 7)
  const { connectionRandomness: _omit, ...withoutRandomness } = good;
  const defaulted = DM.validateParams(withoutRandomness);
  if (!defaulted.ok || defaulted.params.connectionRandomness !== 14) fail('validate', 'connectionRandomness should default to 14');
  if (DM.generateDungeon({ ...withoutRandomness, seed: 'd' }).params.connectionRandomness !== 14) fail('validate', 'dungeon params should record the default randomness');

  // room spacing: omitted -> compact; the three spacings are accepted, and recorded in the dungeon's params
  if (DM.validateParams(good).params.spacing !== 'compact' || DM.DEFAULT_SPACING !== 'compact') fail('validate', 'room spacing should default to compact');
  if (JSON.stringify(DM.SPACINGS) !== JSON.stringify(['compact', 'normal', 'spaced'])) fail('validate', `the spacings are ${DM.SPACINGS}`);
  for (const [name, min, max] of [['compact', 0, 4], ['normal', 1, 6], ['spaced', 2, 12]]) {
    const v = DM.validateParams({ ...good, spacing: name });
    if (!v.ok || v.params.spacing !== name) fail('validate', `rejected spacing ${name}`);
    if (DM.SPACING_GAPS[name].min !== min || DM.SPACING_GAPS[name].max !== max) fail('validate', `${name} rooms should be ${min} to ${max} apart, not ${JSON.stringify(DM.SPACING_GAPS[name])}`);
    if (DM.generateDungeon({ ...good, spacing: name, seed: 'sp' }).params.spacing !== name) fail('validate', `the dungeon does not record spacing ${name}`);
  }

  // minimum room width and length: omitted -> 1 (no minimum); 1 to 30 accepted, numeric strings too, each on its own
  const noMin = DM.validateParams(good);
  if (!noMin.ok || noMin.params.minRoomWidth !== 1 || noMin.params.minRoomLength !== 1) fail('validate', 'the minimum room width and length should default to 1');
  for (const min of [1, 2, 30, '7']) {
    for (const key of ['minRoomWidth', 'minRoomLength']) {
      const v = DM.validateParams({ ...good, [key]: min });
      if (!v.ok || v.params[key] !== Number(min)) fail('validate', `rejected ${key}=${min}`);
    }
  }
  const both = DM.validateParams({ ...good, minRoomWidth: 3, minRoomLength: 8 });
  if (!both.ok || both.params.minRoomWidth !== 3 || both.params.minRoomLength !== 8) fail('validate', 'width and length are not kept apart');
  if (DM.validateParams({ ...good, minRoomSize: 5 }).params.minRoomSize !== undefined) fail('validate', 'the old single minRoomSize should not be carried through');

  // room shapes: omitted -> all; any non-empty list of known shapes is fine; stored in a fixed order, no repeats
  const allShapes = DM.SHAPE_KINDS;
  const shapesDefault = DM.validateParams(good);
  if (!shapesDefault.ok || JSON.stringify(shapesDefault.params.roomShapes) !== JSON.stringify(allShapes)) fail('validate', 'roomShapes should default to every shape');
  for (const kind of allShapes) {
    const one = DM.validateParams({ ...good, roomShapes: [kind] });
    if (!one.ok || JSON.stringify(one.params.roomShapes) !== JSON.stringify([kind])) fail('validate', `rejected roomShapes=[${kind}]`);
  }
  const tidy = DM.validateParams({ ...good, roomShapes: ['U', 'L', 'U'] });
  if (!tidy.ok || JSON.stringify(tidy.params.roomShapes) !== JSON.stringify(allShapes.filter((k) => k === 'L' || k === 'U'))) fail('validate', 'roomShapes should be de-duplicated and kept in the standard order');
  for (const name of ['rect', 'chamfer', 'L', 'T', 'U', 'H', 'Z', 'plus']) {
    if (!allShapes.includes(name)) fail('validate', `shape "${name}" is missing from DM.SHAPE_KINDS`);
  }

  // hallway types: omitted -> all; unknown names are refused; stored in a fixed order, no repeats
  const allHalls = DM.HALL_TYPES;
  for (const name of ['short', 'spine', 'curly', 'branching']) {
    if (!allHalls.includes(name)) fail('validate', `hallway type "${name}" is missing from DM.HALL_TYPES`);
  }
  // hallways never loop, so there is no loop type to switch on (and asking for one is an error)
  if (allHalls.length !== 4 || allHalls.includes('loop')) fail('validate', `DM.HALL_TYPES is ${JSON.stringify(allHalls)}`);
  if (DM.validateParams({ ...good, connectionType: 'hall', hallTypes: ['short', 'loop'] }).ok) fail('validate', 'accepted the removed hallway type "loop"');
  const hallsDefault = DM.validateParams({ ...good, connectionType: 'hall' });
  if (!hallsDefault.ok || JSON.stringify(hallsDefault.params.hallTypes) !== JSON.stringify(allHalls)) fail('validate', 'hallTypes should default to every type');
  for (const bad of [['bogus'], ['short', 'long'], 'short', [1], {}]) {
    if (DM.validateParams({ ...good, hallTypes: bad }).ok) fail('validate', `accepted hallTypes=${JSON.stringify(bad)}`);
  }
  const hallTidy = DM.validateParams({ ...good, connectionType: 'hall', hallTypes: ['branching', 'short', 'branching'] });
  if (!hallTidy.ok || JSON.stringify(hallTidy.params.hallTypes) !== JSON.stringify(['short', 'branching'])) fail('validate', 'hallTypes should be de-duplicated and kept in the standard order');
  // a hallway has to start as a short, spine or curly one: branching alone is not enough ...
  for (const hallTypes of [[], ['branching']]) {
    for (const patch of [{ connectionType: 'hall', connectionRandomness: 0 }, { connectionType: 'hall', connectionRandomness: 99 }, { connectionType: 'door', connectionRandomness: 1 }, { connectionType: 'door', connectionRandomness: 100 }]) {
      const v = DM.validateParams({ ...good, ...patch, hallTypes });
      if (v.ok || !v.errors.hallTypes) fail('validate', `accepted hallTypes=${JSON.stringify(hallTypes)} with ${JSON.stringify(patch)}`);
    }
    // ... but only where hallways can occur at all
    for (const patch of [{ connectionType: 'door', connectionRandomness: 0 }, { connectionType: 'hall', connectionRandomness: 100 }]) {
      const v = DM.validateParams({ ...good, ...patch, hallTypes });
      if (!v.ok) fail('validate', `refused hallTypes=${JSON.stringify(hallTypes)} although there are no hallways with ${JSON.stringify(patch)}`);
    }
  }
  for (const kind of DM.HALL_KINDS) {
    const v = DM.validateParams({ ...good, connectionType: 'hall', hallTypes: [kind] });
    if (!v.ok || JSON.stringify(v.params.hallTypes) !== JSON.stringify([kind])) fail('validate', `rejected hallTypes=[${kind}]`);
  }

  // hallway doors: omitted -> 'less'; none / less / more / all are accepted; anything else is refused
  if (JSON.stringify(DM.HALL_DOORS) !== JSON.stringify(['none', 'less', 'more', 'all'])) fail('validate', `DM.HALL_DOORS is ${JSON.stringify(DM.HALL_DOORS)}`);
  const doorsDefault = DM.validateParams(good);
  if (!doorsDefault.ok || doorsDefault.params.hallDoors !== 'less') fail('validate', 'hallDoors should default to "less"');
  for (const choice of DM.HALL_DOORS) {
    const v = DM.validateParams({ ...good, hallDoors: choice });
    if (!v.ok || v.params.hallDoors !== choice) fail('validate', `rejected hallDoors=${choice}`);
  }
  for (const bad of ['some', '', 'ALL', 'none ', 1, true, ['all'], {}]) {
    const v = DM.validateParams({ ...good, hallDoors: bad });
    if (v.ok || !v.errors.hallDoors) fail('validate', `accepted hallDoors=${JSON.stringify(bad)}`);
  }
  console.log('  done');
}

console.log('== room shape toggles');
{
  // the page offers exactly the shapes the generator knows
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  const inPage = [...html.matchAll(/name="roomShape"\s+value="([^"]+)"/g)].map((m) => m[1]).sort();
  if (JSON.stringify(inPage) !== JSON.stringify(DM.SHAPE_KINDS.slice().sort())) fail('shapes', `index.html offers [${inPage}] but the generator has [${DM.SHAPE_KINDS}]`);

  const base = { roomCount: 30, avgRoomSize: 40, sizeVariance: 0, entrances: 2, connectionType: 'door' };

  // one shape on: every room is that shape (rooms are big enough for all of them)
  for (const kind of DM.SHAPE_KINDS) {
    let n = 0;
    let area = 0;
    for (let s = 0; s < 6; s++) {
      const dun = DM.generateDungeon({ ...base, roomShapes: [kind], seed: `only${kind}${s}` });
      checkDungeon(dun, `only ${kind} #${s}`);
      for (const r of dun.rooms) {
        n++;
        area += r.area;
        if (r.kind !== kind) fail('shapes', `only ${kind} is on but a room is a ${r.kind}`);
      }
      if (dun.warnings.some((w) => /plain rectangle/.test(w))) fail('shapes', `only ${kind}: unexpected fallback warning`);
    }
    const mean = area / n;
    console.log(`  only ${kind.padEnd(7)} -> ${n} rooms, mean area ${mean.toFixed(1)} (target 40)`);
    if (Math.abs(mean - 40) > 6) fail('shapes', `only ${kind}: mean room area ${mean.toFixed(1)} is far from 40`);
  }

  // everything except rectangles: no rectangles at all
  const noRect = DM.SHAPE_KINDS.filter((k) => k !== 'rect');
  const seen = {};
  for (let s = 0; s < 6; s++) {
    const dun = DM.generateDungeon({ ...base, roomShapes: noRect, seed: `norect${s}` });
    for (const r of dun.rooms) seen[r.kind] = (seen[r.kind] || 0) + 1;
  }
  if (seen.rect) fail('shapes', `rectangles are off but ${seen.rect} rooms are rectangles`);
  for (const kind of noRect) if (!seen[kind]) fail('shapes', `${kind} is on but never appeared in 180 rooms`);
  console.log('  all but rect ->', JSON.stringify(seen));

  // too small for any shape that is on: plain rectangles, with a warning
  const tiny = DM.generateDungeon({ ...base, avgRoomSize: 3, roomShapes: ['plus', 'chamfer'], seed: 'tiny' });
  checkDungeon(tiny, 'tiny rooms, plus/chamfer only');
  if (tiny.rooms.some((r) => r.kind !== 'rect')) fail('shapes', 'rooms of ~3 squares cannot be a plus or chamfer');
  if (!tiny.warnings.some((w) => /plain rectangle/.test(w))) fail('shapes', 'no warning when rooms fall back to rectangles');
  const roomy = DM.generateDungeon({ ...base, roomShapes: ['plus', 'chamfer'], seed: 'roomy' });
  if (roomy.warnings.some((w) => /plain rectangle/.test(w))) fail('shapes', 'fallback warning although every room fits a shape');

  // shapes are recorded in the model, and the order they were switched on in makes no difference
  const a = JSON.stringify(DM.generateDungeon({ ...base, roomShapes: ['U', 'H'], seed: 'order' }));
  const b = JSON.stringify(DM.generateDungeon({ ...base, roomShapes: ['H', 'U'], seed: 'order' }));
  if (a !== b) fail('shapes', 'the order the shapes are listed in changed the dungeon');
  console.log('  done');
}

console.log('== hallway types');
{
  // the page offers exactly the hallway types the generator knows
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  const inPage = [...html.matchAll(/name="hallType"\s+value="([^"]+)"/g)].map((m) => m[1]).sort();
  if (JSON.stringify(inPage) !== JSON.stringify(DM.HALL_TYPES.slice().sort())) fail('hall types', `index.html offers [${inPage}] but the generator has [${DM.HALL_TYPES}]`);

  const base = { roomCount: 20, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: 'hall', connectionRandomness: 0 };
  // (Spread lets hallways run as long as they are meant to: the tighter spacings cut them short, see room spacing below)
  const roomy = { ...base, spacing: 'spaced' };
  const N = 25;
  // bends along a hallway that is a single path (its cells are stored in order)
  const bends = (cells) => {
    let n = 0;
    for (let i = 2; i < cells.length; i++) {
      if (cells[i][0] - cells[i - 1][0] !== cells[i - 1][0] - cells[i - 2][0] || cells[i][1] - cells[i - 1][1] !== cells[i - 1][1] - cells[i - 2][1]) n++;
    }
    return n;
  };

  // each way of starting a hallway on its own: only that kind is built, and it looks like it
  const look = {};
  let spineRooms = 0; // rooms served, over all spines when only spines are on
  let spineMulti = 0; // spines serving 3+ rooms
  let spineDoorRooms = 0; // rooms in spine-only dungeons that had to be reached by a doorway
  for (const kind of DM.HALL_KINDS) {
    let halls = 0;
    let cells = 0;
    let bendSum = 0;
    let fewest = Infinity;
    for (let s = 0; s < N; s++) {
      const dun = DM.generateDungeon({ ...roomy, hallTypes: [kind], seed: `only-${kind}-${s}` });
      checkDungeon(dun, `only ${kind} #${s}`);
      const counts = dun.stats.hallTypeCounts;
      for (const t of DM.HALL_TYPES) if (t !== kind && counts[t] !== 0) fail('hall types', `only ${kind} is on but ${counts[t]} ${t} hallways were built`);
      if (counts[kind] !== dun.halls.length) fail('hall types', `only ${kind} is on: ${counts[kind]} counted for ${dun.halls.length} hallways`);
      // short and curly hallways join two rooms each; a spine is the one that serves several
      if (kind !== 'spine' && dun.stats.maxRoomsPerHall > 2) fail('hall types', `only ${kind} is on but a hallway serves ${dun.stats.maxRoomsPerHall} rooms`);
      // every room is reached by a hallway (a spine needs room to spare, so now and then the very last room can only be reached by a doorway)
      const short = dun.rooms.length - 1 - dun.stats.hallLinks;
      if (kind === 'spine' && short > 0) spineDoorRooms += short;
      else if (short !== 0) fail('hall types', `only ${kind} is on: ${dun.stats.hallLinks} hallway links for ${dun.rooms.length} rooms`);
      if (kind === 'spine' && short > 1) fail('hall types', `only spine is on: ${short} rooms are reached by a doorway instead of a hallway`);
      for (const h of dun.halls) {
        if (h.kind !== kind) fail('hall types', `only ${kind} is on but hallway ${h.id} is a ${h.kind} hallway`);
        if (kind === 'spine') {
          spineRooms += h.rooms.length;
          if (h.rooms.length >= 3) spineMulti++;
        }
        const b = bends(h.cells);
        halls++;
        cells += h.cells.length;
        bendSum += b;
        fewest = Math.min(fewest, b);
      }
    }
    look[kind] = { halls, length: cells / halls, bends: bendSum / halls, fewest };
    console.log(`  only ${kind.padEnd(5)} -> ${halls} hallways, ${look[kind].length.toFixed(1)} squares long, ${look[kind].bends.toFixed(2)} bends each (fewest ${fewest})`);
  }
  // a true spine has rooms lined up along it, even with Branching off: every one serves 3 or more rooms
  console.log(`  only spine -> ${(spineRooms / look.spine.halls).toFixed(2)} rooms per spine, ${((100 * spineMulti) / look.spine.halls).toFixed(0)}% serve 3+ rooms, ${spineDoorRooms} of ${N} dungeons had a room reached by a doorway`);
  if (spineMulti !== look.spine.halls) fail('hall types', `only ${spineMulti} of ${look.spine.halls} spines serve 3+ rooms`);
  // (at most one a dungeon, checked above: the very last room, which cannot start a spine and often has no room left beside one,
  // is reached by a doorway instead)
  if (spineDoorRooms > N) fail('hall types', `${spineDoorRooms} rooms in ${N} spine-only dungeons were reached by a doorway`);
  if (spineRooms < 3 * look.spine.halls) fail('hall types', `spines serve ${(spineRooms / look.spine.halls).toFixed(2)} rooms each on average`);
  if (look.curly.fewest < 4) fail('hall types', `a curly hallway has only ${look.curly.fewest} bends`);
  if (look.curly.bends < look.spine.bends + 3) fail('hall types', 'curly hallways are not noticeably more winding than spines');
  if (look.spine.length < 1.5 * look.short.length) fail('hall types', 'spines are not clearly longer than short hallways');

  // a spine never serves fewer than 3 rooms, however the dungeon is set up (checkDungeon also checks this on every dungeon here)
  {
    let spines = 0;
    let dungeons = 0;
    const sets = [['spine'], ['spine', 'short'], ['spine', 'curly'], ['spine', 'branching'], ['short', 'spine', 'curly', 'branching']];
    for (const hallTypes of sets) {
      for (const roomCount of [2, 3, 4, 5, 8, 20, 60]) {
        for (let s = 0; s < 6; s++) {
          const dun = DM.generateDungeon({ ...base, roomCount, hallTypes, connectionRandomness: s % 3 === 0 ? 30 : 0, seed: `three-${hallTypes}-${roomCount}-${s}` });
          dungeons++;
          if (dun.rooms.length !== roomCount) fail('spine', `${roomCount} rooms asked for, ${dun.rooms.length} built with ${hallTypes}: ${dun.warnings.join(' ')}`);
          for (const h of dun.halls) {
            if (h.kind !== 'spine') continue;
            spines++;
            if (h.rooms.length < 3) fail('spine', `${hallTypes}, ${roomCount} rooms: spine ${h.id} serves ${h.rooms.length} rooms`);
            // the rooms really are lined up along it: each one touches the spine
            const own = new Set(h.cells.map(([x, y]) => `${x},${y}`));
            const conn = dun.connections.find((c) => c.hall === h.id);
            for (const o of conn.openings) if (!own.has(`${o.x + DM.DIRS.DX[o.d]},${o.y + DM.DIRS.DY[o.d]}`)) fail('spine', `spine ${h.id}: an opening at ${o.x},${o.y} does not lead onto the spine`);
          }
        }
      }
    }
    console.log(`  ${spines} spines in ${dungeons} dungeons, every one serving 3+ rooms`);
    if (spines < dungeons) fail('spine', `only ${spines} spines in ${dungeons} dungeons: spines are hardly ever built`);
  }

  // a hallway never wraps round the dungeon to reach a room that is close: a routed (not curly) hallway joining two rooms
  // is at most 1.5 times the direct gap plus 4 cells
  {
    if (DM.hallPathLimit(10, 60) !== 19 || DM.hallPathLimit(1, 60) !== 6 || DM.hallPathLimit(100, 60) !== 60 || DM.hallPathLimit(17, 20) !== 20) fail('detour', 'hallPathLimit gives the wrong limits');
    let checked = 0;
    let worst = 0;
    const rngD = new DM.Rng('detour');
    for (let i = 0; i < 120; i++) {
      const p = { ...base, roomCount: rngD.int(4, 40), avgRoomSize: rngD.pick([9, 16, 30, 60, 150]), connectionRandomness: rngD.pick([0, 14]), seed: i === 0 ? '637555669' : `detour${i}` };
      if (i === 0) Object.assign(p, { roomCount: 12, avgRoomSize: 30, entrances: 1, hallDoors: 'all', connectionRandomness: 14 }); // the dungeon where room 8 sat at the end of a 56-square hallway
      const dun = DM.generateDungeon(p);
      for (const h of dun.halls) {
        if (h.kind === 'curly' || h.rooms.length > 2) continue; // (a hallway that has grown rooms or branches is longer than the one gap)
        const a = h.cells[0];
        const b = h.cells[h.cells.length - 1];
        const direct = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + 1;
        checked++;
        worst = Math.max(worst, h.cells.length / direct);
        if (h.cells.length > Math.ceil(direct * 1.5) + 4) fail('detour', `${h.kind} hallway of ${h.cells.length} cells for a gap of ${direct} (${JSON.stringify(p)})`);
      }
      const spine = dun.halls.filter((h) => h.kind === 'spine');
      if (i === 0 && spine.some((h) => h.cells.length > 40)) fail('detour', `the dungeon with the very long hallway still has one of ${Math.max(...spine.map((h) => h.cells.length))} cells`);
    }
    console.log(`  ${checked} hallways held to the detour limit (worst ${worst.toFixed(2)}x the direct gap)`);
    if (checked < 100) fail('detour', `only ${checked} hallways were checked`);
  }

  // branching: without it only spines take more than two rooms (so with no spine every hallway joins exactly two);
  // with it, short and curly hallways serve 3+ rooms too
  let multi = 0;
  let multiAll = 0;
  let shortMulti = 0;
  for (let s = 0; s < N; s++) {
    const others = DM.HALL_TYPES.filter((t) => t !== 'branching');
    const off = DM.generateDungeon({ ...base, hallTypes: others, seed: `nobranch${s}` });
    checkDungeon(off, `branching off #${s}`);
    const flat = DM.generateDungeon({ ...base, hallTypes: ['short', 'curly'], seed: `nospine${s}` });
    checkDungeon(flat, `no spine, branching off #${s}`);
    if (flat.stats.maxRoomsPerHall > 2 || flat.stats.multiRoomHalls > 0) fail('hall types', 'neither spine nor branching is on but a hallway serves 3+ rooms');
    const on = DM.generateDungeon({ ...base, seed: `branch${s}` });
    checkDungeon(on, `all types #${s}`);
    multi += on.stats.multiRoomHalls;
    multiAll += on.halls.length;
    const viaBranching = DM.generateDungeon({ ...base, hallTypes: ['short', 'curly', 'branching'], seed: `shortbranch${s}` });
    checkDungeon(viaBranching, `short, curly and branching #${s}`);
    shortMulti += viaBranching.stats.multiRoomHalls;
  }
  console.log(`  branching on: ${(multi / N).toFixed(1)} of ${(multiAll / N).toFixed(1)} hallways serve 3+ rooms`);
  if (multi === 0) fail('hall types', 'branching is on but no hallway ever served 3+ rooms');
  if (shortMulti === 0) fail('hall types', 'branching is on but short and curly hallways never served 3+ rooms');

  // hallways never loop: whatever types are on, the hallways alone join the rooms as a tree
  // (one route between any two rooms), and the model never reports a loop type
  for (let s = 0; s < N; s++) {
    for (const hallTypes of [undefined, ['short', 'spine', 'curly', 'branching'], ['curly']]) {
      const dun = DM.generateDungeon({ ...base, hallTypes, seed: `noloop${s}` });
      checkDungeon(dun, `no loops #${s}`);
      if (dun.stats.hallLinks !== dun.rooms.length - 1) fail('hall types', `${dun.stats.hallLinks} hallway links for ${dun.rooms.length} rooms: hallways made a loop`);
      if ('loop' in dun.stats.hallTypeCounts) fail('hall types', 'the model still counts a loop type');
    }
  }
  // a dungeon of doorways and hallways (never hallway-only) can still have extra doorways between rooms that share a wall
  let extraDoors = 0;
  for (let s = 0; s < N; s++) {
    const dun = DM.generateDungeon({ ...base, connectionType: 'door', connectionRandomness: 30, seed: `doorloop${s}` });
    checkDungeon(dun, `doors #${s}`);
    if (dun.stats.hallLinks + dun.stats.doorConnections > dun.rooms.length - 1) extraDoors++;
  }
  console.log(`  ${extraDoors} of ${N} doorway dungeons have an extra doorway that closes a circuit`);
  if (extraDoors === 0) fail('hall types', 'extra doorways between neighbouring rooms never appear');

  // doorways only, with every hallway type off: no hallway anywhere
  for (let s = 0; s < 6; s++) {
    const dun = DM.generateDungeon({ ...base, connectionType: 'door', connectionRandomness: 0, hallTypes: [], seed: `nohalls${s}` });
    checkDungeon(dun, `no hallways #${s}`);
    if (dun.halls.length > 0) fail('hall types', 'doorways only with every hallway type off still built hallways');
  }

  // each type is reported in the model, and the order they are listed in makes no difference
  const x = JSON.stringify(DM.generateDungeon({ ...base, hallTypes: ['branching', 'curly', 'short'], seed: 'order' }));
  const y = JSON.stringify(DM.generateDungeon({ ...base, hallTypes: ['short', 'curly', 'branching'], seed: 'order' }));
  if (x !== y) fail('hall types', 'the order the hallway types are listed in changed the dungeon');
  const model = DM.generateDungeon({ ...base, hallTypes: ['spine'], seed: 'model' });
  if (JSON.stringify(model.params.hallTypes) !== JSON.stringify(['spine'])) fail('hall types', 'the dungeon does not record which hallway types were on');

  // hard cases: every single type still fits all the rooms, in crowded and in tiny dungeons
  const hard = [
    { roomCount: 60, avgRoomSize: 30 }, { roomCount: 60, avgRoomSize: 2 }, { roomCount: 30, avgRoomSize: 200 }, { roomCount: 25, avgRoomSize: 5, minRoomWidth: 4, minRoomLength: 9 },
  ];
  for (const kind of DM.HALL_KINDS) {
    for (const [i, h] of hard.entries()) {
      for (const seed of ['h1', 'h2']) {
        const dun = DM.generateDungeon({ ...base, ...h, sizeVariance: 30, hallTypes: [kind], seed });
        checkDungeon(dun, `only ${kind}, hard case ${i} ${seed}`);
      }
    }
  }
  console.log('  done');
}

console.log('== hallway doors');
{
  // the page offers exactly the choices the generator knows, in the same order
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  const doorsSelect = (html.match(/<select id="hallDoorsSelect" name="hallDoors"[^>]*>([\s\S]*?)<\/select>/) || [])[1];
  if (!doorsSelect) fail('hall doors', 'the hallway doors choice should be a select');
  const inPage = [...(doorsSelect || '').matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  if (JSON.stringify(inPage) !== JSON.stringify(DM.HALL_DOORS)) fail('hall doors', `index.html offers [${inPage}] but the generator has [${DM.HALL_DOORS}]`);

  const base = { roomCount: 20, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: 'hall', connectionRandomness: 0 };
  const expected = { none: [0, 0], less: [0.28, 0.42], more: [0.62, 0.78], all: [1, 1] }; // acceptable share of openings with a door
  for (const choice of DM.HALL_DOORS) {
    let openings = 0;
    let doors = 0;
    for (let s = 0; s < 25; s++) {
      const dun = DM.generateDungeon({ ...base, hallDoors: choice, seed: `doors-${choice}-${s}` });
      checkDungeon(dun, `hallway doors ${choice} #${s}`);
      for (const c of dun.connections) {
        if (c.type !== 'hall') continue;
        for (const o of c.openings) {
          openings++;
          if (o.style === 'door') doors++;
        }
      }
    }
    const share = doors / openings;
    console.log(`  doors ${choice.padEnd(4)} -> ${doors}/${openings} hallway openings have a door (${(share * 100).toFixed(0)}%)`);
    if (share < expected[choice][0] || share > expected[choice][1]) fail('hall doors', `"${choice}": ${(share * 100).toFixed(0)}% of hallway openings have a door`);
  }

  // the doorways between rooms follow it in the same shares
  for (const choice of DM.HALL_DOORS) {
    let all = 0;
    let doors = 0;
    for (let s = 0; s < 25; s++) {
      const raw = { ...base, connectionType: 'door', connectionRandomness: 30, seed: `doorway-${s}` };
      const dun = DM.generateDungeon({ ...raw, hallDoors: choice });
      checkDungeon(dun, `doorways with doors ${choice} #${s}`);
      for (const c of dun.connections) if (c.type === 'door') for (const o of c.openings) (all++, (doors += o.style === 'door' ? 1 : 0));
      // a link from before version 8 has a door in every one, also when shared again
      if (s > 2) continue;
      const old = DM.generateDungeon({ ...DM.formDefaults(), ...DM.decodeShare(`#v=7&conn=door&doors=${choice}&seed=dw-${s}`).form });
      const again = DM.generateDungeon({ ...DM.formDefaults(), ...DM.decodeShare(DM.encodeShare({ params: old.params })).form });
      for (const d of [old, again]) if (d.connections.some((c) => c.type === 'door' && c.openings.some((o) => o.style !== 'door'))) fail('hall doors', `a version 7 link built an open doorway with doors ${choice}`);
    }
    const share = doors / all;
    console.log(`  doors ${choice.padEnd(4)} -> ${doors}/${all} doorways between rooms have a door (${(share * 100).toFixed(0)}%)`);
    if (share < expected[choice][0] || share > expected[choice][1]) fail('hall doors', `"${choice}": ${(share * 100).toFixed(0)}% of doorways have a door`);
  }

  // doors only change how the openings look: with the same seed the rooms and hallways are the same
  // whatever the setting, so switching it just adds or removes doors on the same map
  for (const seed of ['same-layout-1', 'same-layout-2', 'same-layout-3']) {
    const layouts = DM.HALL_DOORS.map((choice) => {
      const d = DM.generateDungeon({ ...base, hallDoors: choice, seed });
      return JSON.stringify({ rooms: d.rooms.map((r) => r.cells), halls: d.halls.map((h) => h.cells), entrances: d.entrances });
    });
    if (new Set(layouts).size !== 1) fail('hall doors', `seed ${seed}: the layout changed with the hallway doors setting`);
  }
  console.log('  done');
}

console.log('== room labels');
{
  // every number is 1.25 squares high, whatever the room (the page and the pictures both draw it that size)
  if (DM.LABEL_SIZE !== 1.25) fail('labels', `the label size is ${DM.LABEL_SIZE}, not 1.25`);
  for (const [w, h] of [[1, 1], [1, 9], [3, 3], [6, 6], [20, 20]]) {
    const cells = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cells.push([x, y]);
    if (DM.labelSize({ bbox: { x: 0, y: 0, w, h }, cells, labelCell: [0, 0] }) !== 1.25) fail('labels', `a ${w} x ${h} room does not get a 1.25 number`);
  }
  for (let s = 0; s < 20; s++) {
    for (const r of DM.generateDungeon({ roomCount: 15, avgRoomSize: 30, sizeVariance: 60, entrances: 1, connectionType: 'hall', roomShapes: ['rect', 'L', 'T', 'plus'], seed: `labsize${s}` }).rooms) {
      if (DM.labelSize(r) !== 1.25) fail('labels', `room ${r.label} has a ${DM.labelSize(r)} number`);
    }
  }
}
{
  // the page offers exactly the label positions the code knows, and loads labels.js before the renderer that uses it
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  const inPage = [...html.matchAll(/name="labelPosition"\s+value="([^"]+)"/g)].map((m) => m[1]);
  if (JSON.stringify(inPage) !== JSON.stringify(DM.LABEL_POSITIONS)) fail('labels', `index.html offers [${inPage}] but the code has [${DM.LABEL_POSITIONS}]`);
  if (!(html.indexOf('src/labels.js') > 0 && html.indexOf('src/labels.js') < html.indexOf('src/render.js'))) fail('labels', 'labels.js must be loaded before render.js');

  // a stand-in for measuring text in the browser: about 0.6 of the height per character
  const measure = (text, size) => text.length * 0.6 * size;
  const gap = (box, cell) => Math.hypot(Math.max(0, cell[0] - box.x1, box.x0 - (cell[0] + 1)), Math.max(0, cell[1] - box.y1, box.y0 - (cell[1] + 1)));

  const cases = [
    { roomCount: 12, avgRoomSize: 30, connectionType: 'hall' },
    { roomCount: 40, avgRoomSize: 30, connectionType: 'hall' },
    { roomCount: 15, avgRoomSize: 3, connectionType: 'hall' },
    { roomCount: 12, avgRoomSize: 30, connectionType: 'door' },
    { roomCount: 40, avgRoomSize: 30, connectionType: 'door' },
    { roomCount: 99, avgRoomSize: 100, connectionType: 'door' },
    { roomCount: 60, avgRoomSize: 400, connectionType: 'hall' },
    { roomCount: 1, avgRoomSize: 1, connectionType: 'door' },
    { roomCount: 30, avgRoomSize: 20, minRoomWidth: 3, minRoomLength: 9, connectionType: 'hall' },
  ];
  let rooms = 0;
  let none = 0;
  let away = 0; // placed with a line back to the wall
  let overlapping = 0;
  for (const [ci, p] of cases.entries()) {
    for (let s = 0; s < 12; s++) {
      const dun = DM.generateDungeon({ sizeVariance: 30, entrances: 3, connectionRandomness: 14, ...p, seed: `lab${ci}-${s}` });
      const out = DM.placeOutsideLabels(dun, measure);
      if (JSON.stringify(out) !== JSON.stringify(DM.placeOutsideLabels(dun, measure))) fail('labels', 'the same dungeon gave different label places');
      if (out.length !== dun.rooms.length) fail('labels', `${out.length} places for ${dun.rooms.length} rooms`);
      const floor = new Set(dun.rooms.flatMap((r) => r.cells.map(([x, y]) => `${x},${y}`)));
      const boxes = [];
      dun.rooms.forEach((room, i) => {
        rooms++;
        const o = out[i];
        if (!o) {
          none++;
          return;
        }
        const box = { x0: o.x - o.w / 2, x1: o.x + o.w / 2, y0: o.y - o.h / 2, y1: o.y + o.h / 2 };
        // never on top of any room
        for (let cy = Math.floor(box.y0); cy < Math.ceil(box.y1); cy++) {
          for (let cx = Math.floor(box.x0); cx < Math.ceil(box.x1); cx++) {
            if (floor.has(`${cx},${cy}`)) fail('labels', `room ${room.label}: the number overlaps a room at (${cx},${cy}) (${JSON.stringify(p)} #${s})`);
          }
        }
        // beside its own room: within reach of one of its walls, and not touching it
        const near = Math.min(...room.cells.map((c) => gap(box, c)));
        if (near > 2.65 || near < 0.09) fail('labels', `room ${room.label}: the number is ${near.toFixed(2)} cells from its room`);
        // and clear of every other room too
        for (const other of dun.rooms) {
          if (other === room) continue;
          for (const c of other.cells) {
            if (gap(box, c) < 0.09) fail('labels', `room ${room.label}: the number touches room ${other.label}`);
          }
        }
        // every number is the same size
        if (Math.abs(o.h - 1.25) > 1e-9) fail('labels', `room ${room.label}: label height ${o.h}, not 1.25`);
        // the line back to the wall is there exactly when the number is set off from it
        const lineLength = Math.hypot(o.lx - o.ax, o.ly - o.ay);
        if (o.leader !== lineLength > 0.45) fail('labels', `room ${room.label}: line back to the wall is ${o.leader ? 'on' : 'off'} at ${lineLength.toFixed(2)} cells`);
        if (o.leader) away++;
        for (const q of boxes) if (box.x0 < q.x1 && q.x0 < box.x1 && box.y0 < q.y1 && q.y0 < box.y1) overlapping++;
        boxes.push(box);
      });
    }
  }
  const share = (n) => `${((100 * n) / rooms).toFixed(1)}%`;
  console.log(`  ${rooms} rooms: ${share(none)} with no free place (number stays inside), ${share(away)} set off from the wall, ${overlapping} pairs of numbers overlap`);
  if (none > 0.06 * rooms) fail('labels', `${share(none)} of rooms found no place outside`);
  if (away > 0.15 * rooms) fail('labels', `${share(away)} of numbers are set off from their wall`);
  if (overlapping > 0.006 * rooms) fail('labels', `${overlapping} pairs of numbers overlap`);
  console.log('  done');
}

console.log('== room details (printed after the map)');
{
  const d = DM.generateDungeon({ ...DM.formDefaults(), seed: 'details', levels: 2 });
  if (DM.roomDetails(d, [1, 2]).length) fail('details', 'a dungeon with nothing noted in its rooms should print no details');
  const [a, b, c] = DM.floorView(d, 1).rooms;
  a.name = 'Gallery';
  a.encounter = { ok: true, theme: 'Rats', text: 'They gnaw.', xp: 100, difficulty: 'Low', creatures: [{ count: 2, name: 'Giant Rat', cr: '1/8', source: 'MM', xp: 50 }], treasure: { summary: '5 GP', list: [{ text: '5 GP coins' }] } };
  a.treasure = [
    { x: a.bbox.x, y: a.bbox.y, options: DM.cleanTreasureOptions(), seed: 'x', check: { skill: 'insight', dc: 12 }, loot: { title: 'Hoard, CR 3', total: 1240, list: [{ text: 'A ruby' }] } },
    { x: a.bbox.x + a.bbox.w - 1, y: a.bbox.y + a.bbox.h - 1, type: 'secret', check: { skill: 'perception', dc: 17 }, text: 'A loose brick.' },
  ];
  const door = DM.floorView(d, 1).connections.find((x) => x.type === 'door' && x.openings.length);
  if (door) door.openings[0].style = 'secret';
  const all = JSON.stringify(DM.roomDetails(d, [1]));
  for (const want of ['Gallery', 'Encounter: Rats', '2× Giant Rat (CR 1/8, MM), 50 XP each', '100 XP, Low.', '5 GP coins', 'Secret treasure (upper left)', 'Insight (WIS) DC 12', '1,240 GP', 'A ruby', 'Secret (lower right)', 'Perception (WIS) DC 17', 'A loose brick.']) if (!all.includes(want)) fail('details', `the details leave out "${want}"`);
  if (door && (all.match(/Secret door to room/g) || []).length < 2) fail('details', 'a secret door should be noted in both its rooms');
  if (DM.roomDetails(d, [1]).length !== DM.floorView(d, 1).rooms.length) fail('details', 'every room should be listed, empty or not');
  if (DM.roomDetails(d, [2]).length) fail('details', "one level's details should not hold another's");
  const app = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'app.js'), 'utf8');
  if (!/forPlayers\(\) \? \[\] : DM\.roomDetails/.test(app) || !app.includes("'Empty room.'")) fail('details', 'the player version should print no room details, and a room with nothing in it should say so');
  console.log('  done');
}

console.log('== colors');
{
  const fs = require('fs');
  const path = require('path');
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const cats = DM.COLOR_CATEGORIES;
  const rgbaOf = (c) => (c.startsWith('#') ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)).concat(1) : c.match(/[\d.]+/g).map(Number));
  const same = (a, b) => JSON.stringify(rgbaOf(a)) === JSON.stringify(rgbaOf(b));
  const isColor = (c) => typeof c === 'string' && (DM.isHexColor(c) || /^rgba\(\d+, \d+, \d+, [\d.]+\)$/.test(c));
  const base = DM.themeFrom(DM.defaultColors());

  // the map's default colors are Duckweed's Aeldara's parchment look: white rooms (#ffffff) and clay hallways (#e2d2ae) on the ivory page of the frames,
  // gold doors (#b0843a) and wine entrances (#6b1f1a). The PNG is drawn from the same theme, so it matches;
  // the printout too, but on bare paper (paperTheme, below).
  const original = {
    background: '#fbf7ec', gridFaint: 'rgba(168, 146, 118, 0.10)', gridFloor: 'rgba(168, 146, 118, 0.38)', roomFloor: '#ffffff', hallFloor: '#e2d2ae',
    wall: '#2a211b', doorFill: '#b0843a', doorStroke: '#312510', entranceFill: '#864743', entranceStroke: '#1b0807', arrow: '#6b1f1a',
    stairsTint: 'rgba(107, 31, 26, 0.10)', label: '#2a211b', labelHalo: 'rgba(255, 255, 255, 0.85)', outside: '#2a211b',
  };
  for (const [key, want] of Object.entries(original)) if (!base[key] || !same(base[key], want)) fail('colors', `default ${key} is ${base[key]}, the brand's parchment map uses ${want}`);
  for (const key of Object.keys(base)) if (!(key in original)) fail('colors', `theme has ${key}, which the renderer did not have before`);
  // printed: white behind the dungeon in either theme, the floors as they are, and pale lines in ink where they lie on the paper
  for (const name of ['parchment', 'dark']) {
    const screen = DM.themeFrom(DM.themeColors(name));
    const paper = DM.paperTheme(screen);
    if (paper.background !== '#ffffff' || paper.gridFaint) fail('colors', `${name}: the printout has something behind the dungeon`);
    if (paper.outside !== '#2a211b') fail('colors', `${name}: lines on the paper are printed in ${paper.outside}, not ink`);
    for (const key of ['roomFloor', 'hallFloor', 'wall', 'label', 'arrow']) if (paper[key] !== screen[key]) fail('colors', `${name}: the printout changes ${key}`);
  }
  // the ready-made colors are all the brand's own: paper, ink, wine and gold, and the tints between them
  const brand = new Set(['#f4ecd9', '#ffffff', '#e9dcbf', '#1a1614', '#fbf7ec', '#efe4cb', '#3d2d22', '#e2d2ae', '#d4c3a3', '#30261f', '#2a211b', '#000000', '#5b4a3a', '#a89276', '#7d6a55', '#c2b29a', '#b0843a', '#80602a', '#6b1f1a', '#b5503f', '#d98f80']);
  for (const cat of cats) for (const p of cat.presets) if (!brand.has(p.hex)) fail('colors', `${cat.id}/${p.name} is ${p.hex}, which is not one of the brand's colors`);

  // the categories the page asks for, each with 3 or 4 ready-made colors and the original first
  const ids = cats.map((c) => c.id);
  for (const want of ['background', 'rooms', 'hallways', 'lines', 'doors', 'entrances']) if (!ids.includes(want)) fail('colors', `no ${want} category`);
  if (new Set(ids).size !== ids.length) fail('colors', 'two categories share an id');
  for (const cat of cats) {
    if (!cat.title) fail('colors', `${cat.id} has no title`);
    if (cat.presets.length < 3 || cat.presets.length > 4) fail('colors', `${cat.id} has ${cat.presets.length} ready-made colors, not 3 or 4`);
    const hexes = cat.presets.map((p) => p.hex);
    if (new Set(hexes).size !== hexes.length) fail('colors', `${cat.id} repeats a color`);
    if (new Set(cat.presets.map((p) => p.name)).size !== cat.presets.length || cat.presets.some((p) => !p.name)) fail('colors', `${cat.id} has missing or repeated color names`);
    for (const p of cat.presets) if (!DM.isHexColor(p.hex) || p.hex !== p.hex.toLowerCase()) fail('colors', `${cat.id}/${p.name}: ${p.hex} is not a lower-case #rrggbb`);
    if (DM.defaultColors()[cat.id] !== cat.presets[0].hex) fail('colors', `${cat.id}: the default is not the first ready-made color`);
  }

  // each theme entry belongs to one category (so the order of the categories never matters),
  // every entry is a real color, and a category changes only its own entries
  const owner = {};
  for (const cat of cats) {
    for (const p of cat.presets) {
      const own = new Set([...Object.keys(cat.derive(p.hex)), ...Object.keys(p.extra || {})]);
      for (const key of own) {
        if (owner[key] && owner[key] !== cat.id) fail('colors', `${key} is set by both ${owner[key]} and ${cat.id}`);
        owner[key] = cat.id;
      }
      const theme = DM.themeFrom({ ...DM.defaultColors(), [cat.id]: p.hex });
      for (const [key, value] of Object.entries(theme)) {
        if (!isColor(value)) fail('colors', `${cat.id}/${p.name}: ${key} is "${value}"`);
        if (owner[key] !== cat.id && !same(value, base[key])) fail('colors', `${cat.id}/${p.name} changed ${key}, which belongs to ${owner[key]}`);
      }
      if (p.hex !== cat.presets[0].hex && [...own].every((key) => same(theme[key], base[key]))) fail('colors', `${cat.id}/${p.name} looks just like the default`);
    }
  }
  for (const key of Object.keys(base)) if (!owner[key]) fail('colors', `no category sets ${key}`);

  // anything the picker returns works; nonsense falls back to the default
  const custom = DM.themeFrom({ ...DM.defaultColors(), doors: '#336699', entrances: '#AA00CC', rooms: '#102030' });
  if (custom.doorFill !== '#336699') fail('colors', `a picked door color gave ${custom.doorFill}`);
  const dark = (c) => rgbaOf(c).slice(0, 3).reduce((a, b) => a + b, 0);
  if (!(dark(custom.doorStroke) < dark(custom.doorFill))) fail('colors', 'a door outline should be darker than its fill');
  if (custom.arrow !== '#aa00cc' || !same(custom.stairsTint, 'rgba(170, 0, 204, 0.1)')) fail('colors', `a picked entrance color gave ${custom.arrow} / ${custom.stairsTint}`);
  if (!(dark(custom.entranceStroke) < dark(custom.entranceFill))) fail('colors', 'an entrance outline should be darker than its fill');
  if (!same(custom.labelHalo, 'rgba(16, 32, 48, 0.85)') || custom.roomFloor !== '#102030') fail('colors', 'the room number halo should follow the room color');
  for (const bad of [undefined, null, {}, { background: 'red' }, { background: '#fff' }, { background: 12 }, { background: '#gggggg' }]) {
    if (JSON.stringify(DM.themeFrom(bad)) !== JSON.stringify(base)) fail('colors', `${JSON.stringify(bad)} should fall back to the defaults`);
  }
  for (const [value, ok] of [['#a1B2c3', true], ['#abc', false], ['abcdef', false], ['#abcdeg', false], ['', false], [null, false], [255, false]]) {
    if (DM.isHexColor(value) !== ok) fail('colors', `isHexColor(${JSON.stringify(value)}) should be ${ok}`);
  }

  // the legend and the page behind the map follow the colors through CSS variables
  const vars = DM.themeCssVars(base);
  const css = read('styles.css');
  for (const [name, value] of Object.entries(vars)) {
    if (!DM.isHexColor(value)) fail('colors', `${name} is ${value}`);
    if (name !== '--map-bg' && !css.includes(`var(${name},`)) fail('colors', `styles.css never uses ${name}`);
  }

  // the page: palette.js before the renderer; the renderer draws only in theme colors
  const html = read('index.html');
  const at = (s) => html.indexOf(`src/${s}.js`);
  if (!(at('palette') > 0 && at('palette') < at('render'))) fail('colors', 'palette.js must be loaded before render.js');
  const render = read('src', 'render.js');
  const literal = render.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) || [];
  if (literal.filter((c) => c.toLowerCase() !== '#fff').length > 0 || literal.length > 1) fail('colors', `render.js draws in colors that are not from the theme: ${literal}`);
  const app = read('src', 'app.js');
  if (!app.includes('DM.COLOR_CATEGORIES') || !app.includes('renderer.setTheme')) fail('colors', 'app.js does not build the pickers from the categories');
  console.log(`  ${cats.length} categories, ${cats.reduce((n, c) => n + c.presets.length, 0)} ready-made colors`);
  console.log('  done');
}

console.log('== hatched edges');
{
  require('../src/hatch.js');
  const fs = require('fs');
  const path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  if (!(html.indexOf('src/hatch.js') > 0 && html.indexOf('src/hatch.js') < html.indexOf('src/render.js'))) fail('hatch', 'hatch.js must be loaded before render.js');
  const inputs = { roomCount: 14, avgRoomSize: 25, sizeVariance: 40, entrances: 3, connectionType: 'hall' };
  for (const extra of [{}, { building: true, footprint: 'courtyard', circulation: 'mix' }, { spacing: 'spaced', layout: 'ring' }, { levels: 2 }]) {
    for (const seed of ['h1', 'h2', 'h3']) {
      const made = DM.generateDungeon({ ...inputs, ...extra, seed });
      for (let level = 1; level <= DM.levelCount(made); level++) {
        const d = DM.floorView(made, level);
        const before = JSON.stringify(d);
        const strokes = DM.hatchStrokes(d);
        const id = `${JSON.stringify(extra)} ${seed} level ${level}`;
        if (JSON.stringify(d) !== before) fail('hatch', `${id}: the dungeon was changed`);
        if (JSON.stringify(DM.hatchStrokes(d)) !== JSON.stringify(strokes)) fail('hatch', `${id}: the same map has other strokes the second time`);
        const cells = [...d.rooms, ...d.halls].flatMap((r) => r.cells);
        const floor = new Set(cells.map(([x, y]) => `${x},${y}`));
        // the middles of the strokes, by the square they are in
        const inSquare = new Map();
        for (const [x0, y0, x1, y1] of strokes) {
          if (![x0, y0, x1, y1].every(Number.isFinite)) fail('hatch', `${id}: a stroke has no place`);
          for (const [x, y] of [[x0, y0], [x1, y1]]) {
            if (!cells.some(([cx, cy]) => Math.hypot(Math.max(cx - x, 0, x - cx - 1), Math.max(cy - y, 0, y - cy - 1)) <= DM.HATCH_MARGIN)) fail('hatch', `${id}: a stroke at ${x}, ${y} is further out than the view makes room for`);
          }
          const key = `${Math.floor((x0 + x1) / 2)},${Math.floor((y0 + y1) / 2)}`;
          inSquare.set(key, (inSquare.get(key) || 0) + 1);
        }
        // every square of rock beside a floor has strokes, but for the way in to an entrance, which has none on its middle line
        const { DX, DY } = DM.DIRS;
        const doors = d.entrances.filter((e) => e.kind !== 'stairs');
        const wayIn = (x, y) => doors.some((e) => (x - e.x) * DX[e.d] + (y - e.y) * DY[e.d] > 0 && Math.abs((x - e.x) * DY[e.d]) + Math.abs((y - e.y) * DX[e.d]) <= 1);
        for (const [cx, cy] of cells) {
          for (let k = 0; k < 4; k++) {
            const x = cx + DX[k];
            const y = cy + DY[k];
            if (!floor.has(`${x},${y}`) && !wayIn(x, y) && !inSquare.get(`${x},${y}`)) fail('hatch', `${id}: the rock at ${x}, ${y} beside a floor is bare`);
          }
        }
        for (const e of doors) {
          for (const [x0, y0, x1, y1] of strokes) {
            const x = (x0 + x1) / 2 - e.x - 0.5;
            const y = (y0 + y1) / 2 - e.y - 0.5;
            if (x * DX[e.d] + y * DY[e.d] > 0.5 && Math.abs(x * DY[e.d]) + Math.abs(y * DX[e.d]) < 0.5) fail('hatch', `${id}: a stroke lies in the way of entrance ${e.label}`);
          }
        }
      }
    }
  }
  console.log('  done');
}

console.log('== cave walls');
{
  require('../src/cave.js');
  const fs = require('fs');
  const path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  if (!(html.indexOf('src/cave.js') > 0 && html.indexOf('src/cave.js') < html.indexOf('src/render.js'))) fail('cave', 'cave.js must be loaded before render.js');
  const { DX, DY } = DM.DIRS;
  for (const extra of [{}, { building: true, footprint: 'courtyard', circulation: 'mix' }, { roomShapes: ['L', 'plus', 'chamfer', 'U'], hallTypes: ['curly', 'branching'], hallWidth: 1 }]) {
    for (const seed of ['c1', 'c2', 'c3', 'c4']) {
      const d = DM.generateDungeon({ roomCount: 14, avgRoomSize: 25, sizeVariance: 40, entrances: 3, connectionType: 'hall', ...extra, seed });
      const id = `${JSON.stringify(extra)} ${seed}`;
      const { width: w, height: h } = d;
      const region = new Int32Array(w * h);
      for (const r of d.rooms) for (const [x, y] of r.cells) region[y * w + x] = r.id + 1;
      for (const r of d.halls) for (const [x, y] of r.cells) region[y * w + x] = -(r.id + 1);
      const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : region[y * w + x]);
      const wall = { h: new Uint8Array((h + 1) * w), v: new Uint8Array(h * (w + 1)) };
      for (let y = 0; y <= h; y++) for (let x = 0; x < w; x++) if (at(x, y) !== at(x, y - 1)) wall.h[y * w + x] = 1;
      for (let y = 0; y < h; y++) for (let x = 0; x <= w; x++) if (at(x, y) !== at(x - 1, y)) wall.v[y * (w + 1) + x] = 1;
      const still = [];
      for (const o of [...d.connections.flatMap((c) => c.openings), ...d.entrances.filter((e) => e.kind !== 'stairs')]) {
        const x0 = o.d === 1 ? o.x + 1 : o.x;
        const y0 = o.d === 2 ? o.y + 1 : o.y;
        still.push([x0, y0, x0 + (DX[o.d] === 0 ? 1 : 0), y0 + (DY[o.d] === 0 ? 1 : 0)]);
        (DX[o.d] === 0 ? wall.h : wall.v)[DX[o.d] === 0 ? y0 * w + x0 : y0 * (w + 1) + x0] = 0;
      }
      const make = () => DM.caveOutline({ w, h, region, wall, still });
      const cave = make();
      if (JSON.stringify(make()) !== JSON.stringify(cave)) fail('cave', `${id}: the same map has other walls the second time`);
      const count = wall.h.reduce((a, b) => a + b, 0) + wall.v.reduce((a, b) => a + b, 0);
      if (cave.walls.length !== count) fail('cave', `${id}: ${cave.walls.length} sides with a wall, not ${count}`);
      const known = new Set(cave.walls.flat().map(String));
      // every opening has its two ends on the outline of a floor exactly where they were, so a door fits its gap
      const onFloor = new Set([...cave.rooms, ...cave.halls].flat().map(String));
      for (const [x0, y0, x1, y1] of still) for (const p of [`${x0},${y0}`, `${x1},${y1}`]) if (!onFloor.has(p) && !known.has(p)) fail('cave', `${id}: the wall moved at the opening by ${p}`);
      // the floors keep about their size, and the middle of every square of a room but its corners is still in it
      const area = (loops) => loops.reduce((sum, l) => sum + l.reduce((a, [x, y], i) => a + x * l[(i + 1) % l.length][1] - l[(i + 1) % l.length][0] * y, 0) / 2, 0);
      const cells = d.rooms.reduce((n, r) => n + r.cells.length, 0);
      if (Math.abs(area(cave.rooms) / cells - 1) > 0.12) fail('cave', `${id}: the rooms went from ${cells} squares to ${area(cave.rooms).toFixed(1)}`);
      const within = (px, py) => {
        let n = 0;
        for (const l of cave.rooms) for (let i = 0, j = l.length - 1; i < l.length; j = i++) if (l[i][1] > py !== l[j][1] > py && px < ((l[j][0] - l[i][0]) * (py - l[i][1])) / (l[j][1] - l[i][1]) + l[i][0]) n++;
        return n % 2 === 1;
      };
      for (const r of d.rooms) if (!within(r.labelCell[0] + 0.5, r.labelCell[1] + 0.5) && r.cells.length > 4) fail('cave', `${id}: the number of room ${r.id} is not on its floor`);
      // it does look like a cave: hardly any wall away from the doors is still straight
      const straight = cave.walls.filter((l) => l.every((p) => p[0] === l[0][0]) || l.every((p) => p[1] === l[0][1])).length;
      if (straight > still.length * 3) fail('cave', `${id}: ${straight} of ${count} sides are still straight`);
    }
  }
  console.log('  done');
}

console.log('== share and export');
{
  const fs = require('fs');
  const path = require('path');
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const usual = { labelPosition: 'inside', showGrid: true, showLabels: true, hatching: true, caveWalls: false, colors: DM.defaultColors() };
  // a look that differs from the usual in every way a link can carry
  const odd = { labelPosition: 'outside', showGrid: false, showLabels: false, hatching: false, caveWalls: true, colors: Object.fromEntries(DM.COLOR_CATEGORIES.map((c) => [c.id, c.presets[1].hex])) };

  // a link brings back the very same dungeon: from the inputs the dungeon was really built with (a blank seed box included)
  const samples = [
    { roomCount: 12, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: 'hall', seed: 'abc' },
    { roomCount: 12, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: 'hall', spacing: 'normal', seed: '' }, // random seed
    { roomCount: 40, avgRoomSize: 9, minRoomWidth: 2, minRoomLength: 3, sizeVariance: 80, entrances: 5, connectionType: 'door', connectionRandomness: 37, roomShapes: ['rect', 'L'], hallTypes: ['spine'], hallDoors: 'all', spacing: 'spaced', edgeEntrancesOnly: false, seed: 'a b/c#d&e=f%g é 日本' },
    { roomCount: 1, avgRoomSize: 1, sizeVariance: 0, entrances: 10, connectionType: 'door', edgeEntrancesOnly: false, seed: '0' },
    { roomCount: 99, avgRoomSize: 999, sizeVariance: 100, entrances: 10, connectionType: 'door', connectionRandomness: 0, hallTypes: [], seed: 'big' },
    { roomCount: 10, avgRoomSize: 20, sizeVariance: 30, entrances: 1, levels: 4, levelStairs: 3, connectionType: 'hall', seed: 'deep' },
  ];
  samples.push({ roomCount: 11, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: 'door', layout: 'ring', spacing: 'spaced', building: true, footprint: 'courtyard', circulation: 'mix', levels: 2, seed: 'bld' });
  samples.push({ roomCount: 14, avgRoomSize: 25, sizeVariance: 60, entrances: 1, building: true, circulation: 'rooms', seed: 'bld-2' });
  // a link made with Tile mode (removed December 2026) opens as an ordinary dungeon, flagged so the page can say so
  {
    const old = DM.decodeShare('#v=6&rooms=9&tile=1&tsz=4x6,5x8&tdoor=m&seed=tiles');
    if (!old.hasSettings || !old.tileMode) fail('share', 'a Tile mode link should be read, and flagged');
    const plain = DM.decodeShare('#v=6&rooms=9&seed=tiles');
    if (plain.tileMode) fail('share', 'an ordinary link is flagged as a Tile mode one');
    if (JSON.stringify(old.form) !== JSON.stringify(plain.form)) fail('share', `a Tile mode link should give the same inputs as one without it: ${JSON.stringify(old.form)}`);
  }
  let longest = 0;
  for (const [i, p] of samples.entries()) {
    const dun = DM.generateDungeon(p);
    for (const look of [usual, odd]) {
      const text = DM.encodeShare({ params: dun.params, display: look });
      longest = Math.max(longest, text.length);
      for (const withHash of [text, `#${text}`]) {
        const link = DM.decodeShare(withHash);
        if (!link.hasSettings) fail('share', `sample ${i}: the link was not recognised`);
        const again = DM.generateDungeon({ ...DM.formDefaults(), ...link.form });
        if (JSON.stringify(again) !== JSON.stringify(dun)) fail('share', `sample ${i}: the link did not bring back the same dungeon`);
        // (the link names only what differs from the page's usual values; the rest is the usual)
        // (a building link leaves out the settings building mode sets itself, so compare what those inputs make)
        const want = { ...dun.params };
        // (Double doors is not among the links' starting values: a link leaves it out when it is the usual, Less)
        const got = dun.params.building ? DM.validateParams({ ...DM.formDefaults(), ...link.form }).params : { doubleDoors: DM.DEFAULT_DOUBLE_DOORS, ...DM.formDefaults(), ...link.form };
        if (JSON.stringify(Object.entries(got).sort()) !== JSON.stringify(Object.entries(want).sort())) fail('share', `sample ${i}: the link gave back other inputs: ${JSON.stringify(link.form)}`);
        for (const [k, v] of Object.entries(link.form)) if (k !== 'seed' && JSON.stringify(v) === JSON.stringify(DM.FORM_DEFAULTS[k])) fail('share', `sample ${i}: the link names ${k}, which has its usual value`);
        const gotLook = { labelPosition: link.display.labelPosition || 'inside', showGrid: link.display.showGrid !== false, showLabels: link.display.showLabels !== false, hatching: link.display.hatching !== false, caveWalls: link.display.caveWalls === true, colors: { ...DM.defaultColors(), ...link.display.colors } };
        if (JSON.stringify(gotLook) !== JSON.stringify(look)) fail('share', `sample ${i}: the look did not survive: ${JSON.stringify(gotLook)}`);
      }
    }
  }
  if (longest > 700) fail('share', `a link can be ${longest} characters long: too long to paste around`);

  // a link holds only what differs from the usual: dungeon inputs with their usual values, and the usual look, add nothing
  {
    const usualOnly = DM.generateDungeon({ ...DM.formDefaults(), seed: 'abc' });
    const usualText = DM.encodeShare({ params: usualOnly.params, display: usual });
    // (every link starts with the version of the starting values it leaves out; see share.js)
    if (usualText !== `v=${DM.LINK_VERSION}&seed=abc`) fail('share', `a dungeon from the usual inputs should have a link that is just its version and seed, not "${usualText}"`);
    const oneChange = DM.encodeShare({ params: DM.generateDungeon({ ...DM.formDefaults(), entrances: 3, roomShapes: ['rect', 'L'], seed: 'abc' }).params, display: usual });
    if (oneChange !== `v=${DM.LINK_VERSION}&ent=3&shapes=rect,L&seed=abc`) fail('share', `a link should name only what was changed, not "${oneChange}"`);
    // the same shapes in another order are the usual shapes
    if (DM.encodeShare({ params: { ...usualOnly.params, roomShapes: ['chamfer', 'rect'] } }) !== `v=${DM.LINK_VERSION}&seed=abc`) fail('share', 'the usual shapes in another order should still be left out');
    // typed text counts too (the kept settings are the form as typed)
    if (DM.encodeShare({ params: { roomCount: '12', avgRoomSize: '30', entrances: '2' } }) !== `v=${DM.LINK_VERSION}&ent=2`) fail('share', 'typed text with the usual value should be left out');
  }
  const plain = DM.encodeShare({ params: DM.generateDungeon(samples[0]).params, display: usual });
  if (/label=|grid=|nums=|hatch=|cave=|color\./.test(plain)) fail('share', `the usual look should add nothing to a link: ${plain}`);
  const fancy = DM.encodeShare({ params: DM.generateDungeon(samples[0]).params, display: odd });
  for (const want of ['label=outside', 'grid=0', 'nums=0', 'hatch=0', 'cave=1', ...DM.COLOR_CATEGORIES.map((c) => `color.${c.id}=${odd.colors[c.id].slice(1)}`)]) if (!fancy.includes(want)) fail('share', `the link lacks ${want}`);
  if (DM.encodeShare({ params: samples[0], display: { colors: { rooms: 'red', nonsense: '#ffffff', doors: '#FFAA00' } } }).match(/color\.[a-z]+=[^&]*/g).join() !== 'color.doors=ffaa00') fail('share', 'only real colors of real categories belong in a link');

  // the names of the keys are the format: a link written with them must keep decoding (a leading "v=1", from the first links, is ignored)
  const pinned = DM.decodeShare('#v=1&rooms=7&size=25&minw=2&minl=3&var=10&ent=3&rand=50&conn=door&edge=0&shapes=rect,L&halls=spine,curly&doors=more&seed=castle&label=outside&grid=0&nums=0&color.rooms=aabbcc');
  const pinnedWant = { roomCount: 7, avgRoomSize: 25, minRoomWidth: 2, minRoomLength: 3, sizeVariance: 10, entrances: 3, connectionRandomness: 50, connectionType: 'door', edgeEntrancesOnly: false, roomShapes: ['rect', 'L'], hallTypes: ['spine', 'curly'], hallDoors: 'more', seed: 'castle' };
  for (const [k, v] of Object.entries(pinnedWant)) if (JSON.stringify(pinned.form[k]) !== JSON.stringify(v)) fail('share', `an old link now gives ${k} = ${JSON.stringify(pinned.form[k])}, not ${JSON.stringify(v)}`);
  // (an old link names no hallway width, which means 1: the page started at 1 then)
  if (pinned.form.hallWidth !== 1) fail('share', `an old link without a hallway width should give 1, not ${pinned.form.hallWidth}`);
  // (and short hallways that may bend, as they did before version 3)
  if (pinned.form.shortBends !== true) fail('share', 'an old link should build short hallways that may bend, as it did');
  // (and no double doors, as there were none before version 4)
  if (pinned.form.doubleDoors !== 'none') fail('share', `an old link should build no double doors, not ${pinned.form.doubleDoors}`);
  // (and a door in every doorway between rooms, as there was before version 8)
  if (pinned.form.closedDoorways !== true) fail('share', 'an old link should have a door in every doorway, as it did');
  if (Object.keys(pinned.form).length !== Object.keys(pinnedWant).length + 4) fail('share', 'an old link gives extra inputs');
  if (JSON.stringify(pinned.display) !== JSON.stringify({ colors: { rooms: '#aabbcc' }, labelPosition: 'outside', showGrid: false, showLabels: false, hatching: false })) fail('share', `an old link gives the look ${JSON.stringify(pinned.display)}`);
  // a link from before room spacing leaves it out (the page keeps its usual choice); one that names it brings it back
  if ('spacing' in pinned.form) fail('share', 'a link from before room spacing should not set it');
  for (const name of DM.SPACINGS) {
    const withSpacing = DM.decodeShare(`#v=1&rooms=7&spacing=${name}&seed=castle`);
    if (withSpacing.form.spacing !== name || Object.keys(withSpacing.form).length !== 6) fail('share', `a link with spacing=${name} gave ${JSON.stringify(withSpacing.form)}`);
    const spacingLink = DM.encodeShare({ params: { ...DM.generateDungeon({ ...samples[0], spacing: name }).params } });
    if (name === 'compact' ? /spacing=/.test(spacingLink) : !spacingLink.includes(`spacing=${name}&seed=`)) fail('share', `a link for ${name} spacing should say so only if it is not the usual one, just before the seed: ${spacingLink}`);
  }

  // the same for the overall layout: a link without it leaves it out, one for another layout names it, and nonsense is dropped
  if ('layout' in pinned.form) fail('share', 'a link from before the overall layout should not set it');
  for (const name of DM.LAYOUTS) {
    const withLayout = DM.decodeShare(`#v=1&rooms=7&layout=${name}&seed=castle`);
    if (withLayout.form.layout !== name || Object.keys(withLayout.form).length !== 6) fail('share', `a link with layout=${name} gave ${JSON.stringify(withLayout.form)}`);
    const layoutLink = DM.encodeShare({ params: { ...DM.generateDungeon({ ...samples[0], layout: name }).params } });
    if (name === 'random' ? /layout=/.test(layoutLink) : !layoutLink.includes(`layout=${name}&seed=`)) fail('share', `a link for the ${name} layout should say so only if it is not the usual one, just before the seed: ${layoutLink}`);
  }
  for (const bad of ['roomy', 'Ring', '', 'ring,long', '0']) {
    if ('layout' in DM.decodeShare(`#v=1&rooms=7&layout=${bad}&seed=castle`).form) fail('share', `layout=${bad} should be dropped`);
  }

  // nonsense is dropped, key by key, and never throws
  const dropped = [
    'rooms=abc', 'rooms=0', 'rooms=100', 'rooms=-1', 'rooms=12.5', 'rooms=1e1', 'rooms=', 'rooms=%20', 'rooms=0x10', 'rooms=99999', 'rooms=+5',
    'size=0', 'size=1000', 'minw=31', 'minl=0', 'var=101', 'ent=0', 'ent=11', 'rand=101',
    'conn=teleport', 'conn=', 'doors=sometimes', 'spacing=roomy', 'spacing=', 'spacing=Normal', 'spacing=normal,spaced', 'spacing=0', 'halls=loop', 'halls=short,loop', 'shapes=hexagon', 'shapes=rect,hexagon', 'shapes=', 'shapes=,,',
    'edge=2', 'edge=true', 'seed=', 'seed=%20%20', `seed=${'x'.repeat(101)}`,
    'label=sideways', 'label=', 'grid=2', 'grid=off', 'nums=yes', 'hatch=2', 'hatch=yes', 'cave=0', 'cave=yes', 'color.rooms=red', 'color.rooms=fff', 'color.rooms=%23ffffff', 'color.rooms=gggggg', 'color.rooms=ffffffff', 'color.nonsense=ffffff', 'color.=ffffff',
    'v=1', 'v=99', 'x=1', '__proto__=1', 'constructor=1', 'rooms[]=5', '<script>alert(1)</script>', '%E0%A4%A', '&&&', '===', '', '#', '?', 'rooms=5%', '%00', 'seed',
  ];
  for (const text of dropped) {
    let link;
    try {
      link = DM.decodeShare(text);
    } catch (err) {
      fail('share', `"${text}" made decodeShare throw: ${err.message}`);
      continue;
    }
    // (a lone version number or an unknown key says nothing about the dungeon)
    if (link.hasSettings || Object.keys(link.form).length > 0 || Object.keys(link.display).some((k) => k !== 'colors') || Object.keys(link.display.colors).length > 0) fail('share', `"${text}" should give nothing, it gave ${JSON.stringify(link)}`);
  }
  for (const junk of [undefined, null, 0, 7, {}, [], true, () => 1, { toString() { throw new Error('boom'); } }]) {
    try {
      if (DM.decodeShare(junk).hasSettings) fail('share', `a ${typeof junk} should not make a link`);
    } catch (err) {
      fail('share', `decodeShare(${typeof junk}) threw: ${err.message}`);
    }
  }
  // a good key survives a bad one next to it, and the dungeon it describes can be built
  const mixed = DM.decodeShare('rooms=7&size=abc&seed=xyz&halls=zigzag&conn=door&label=up&grid=0');
  if (JSON.stringify(mixed.form) !== JSON.stringify({ roomCount: 7, connectionType: 'door', seed: 'xyz', shortBends: true, doubleDoors: 'none', hallWidth: 1 })) fail('share', `a half-good link gave ${JSON.stringify(mixed.form)}`);
  if (JSON.stringify(mixed.display) !== JSON.stringify({ colors: {}, showGrid: false, hatching: false })) fail('share', `a half-good link gave the look ${JSON.stringify(mixed.display)}`);
  const built = DM.validateParams({ roomCount: 12, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: 'hall', seed: '', ...mixed.form });
  if (!built.ok) fail('share', `the good parts of a half-good link do not build: ${JSON.stringify(built.errors)}`);
  // a link cannot reach past the keys it is allowed to set
  const sneaky = DM.decodeShare('rooms=7&__proto__=x&constructor=y&toString=z&seed=ok');
  if (({}).x !== undefined || Object.keys(sneaky.form).sort().join() !== 'doubleDoors,hallWidth,roomCount,seed,shortBends') fail('share', `an odd link set ${Object.keys(sneaky.form)}`);

  // ---- versions: a link is read with the starting values it was made with -----------------------------------------------
  {
    // the history is fixed: version 1 is what links used before versions were added, and no version may ever be edited
    const V1 = { roomCount: 12, avgRoomSize: 30, minRoomWidth: 3, minRoomLength: 3, sizeVariance: 30, spacing: 'compact', layout: 'random', roomShapes: ['rect', 'chamfer'],
      connectionType: 'hall', connectionRandomness: 14, hallTypes: ['short', 'spine', 'branching'], hallDoors: 'all', hallWidth: 1, levels: 1, levelStairs: 1, entrances: 1, edgeEntrancesOnly: true };
    const PINNED = { 1: V1, 2: { ...V1, hallWidth: 2 }, 3: { ...V1, hallWidth: 2 }, 4: { ...V1, hallWidth: 2 }, 5: { ...V1, hallWidth: 2 }, 6: { ...V1, hallWidth: 2 }, 7: { ...V1, hallWidth: 2 }, 8: { ...V1, hallWidth: 2 }, 9: { ...V1, hallWidth: 2 } };
    const vs = DM.LINK_VERSIONS;
    if (vs.map((x) => x.v).join() !== vs.map((x, i) => i + 1).join()) fail('versions', `versions should count up from 1: ${vs.map((x) => x.v)}`);
    for (const [v, want] of Object.entries(PINNED)) if (JSON.stringify(DM.startingValues(Number(v))) !== JSON.stringify(want)) fail('versions', `version ${v}'s starting values have changed: ${JSON.stringify(DM.startingValues(Number(v)))}`);
    if (DM.LINK_VERSION !== vs.length) fail('versions', 'the link version should be the last version');
    if (DM.LINK_VERSION > Object.keys(PINNED).length) fail('versions', `version ${DM.LINK_VERSION} is not pinned here: add its starting values to PINNED`);
    for (const step of vs.slice(1)) {
      if (step.values) fail('versions', `version ${step.v} should name only what changed`);
      for (const [k, val] of Object.entries(step.changes || {})) {
        if (!(k in V1)) fail('versions', `version ${step.v} changes ${k}, which no version starts with`);
        if (JSON.stringify(DM.startingValues(step.v - 1)[k]) === JSON.stringify(val)) fail('versions', `version ${step.v} "changes" ${k} to what it already was`);
      }
    }
    if (JSON.stringify(DM.formDefaults()) !== JSON.stringify(DM.startingValues())) fail('versions', 'the page should start with the latest version');
    if (DM.formDefaults().hallWidth !== 2) fail('versions', `the page should start at a hallway width of 2, not ${DM.formDefaults().hallWidth}`);
    const later = DM.startingValues(DM.LINK_VERSION + 5);
    if (JSON.stringify(later) !== JSON.stringify(DM.startingValues())) fail('versions', 'an unknown later version should read as the latest');
    later.roomShapes.push('L');
    if (DM.formDefaults().roomShapes.includes('L')) fail('versions', 'starting values handed out can change the page\'s own');

    // every link names its version first; a link names only what differs from the latest version
    const build = (text) => DM.generateDungeon({ ...DM.formDefaults(), ...DM.decodeShare(text).form });
    for (const raw of [{}, { roomCount: 20 }, { building: true }, { hallWidth: 1 }, { levels: 2 }]) {
      const text = DM.encodeShare({ params: DM.generateDungeon({ ...DM.formDefaults(), ...raw, seed: 'v-first' }).params });
      if (!text.startsWith(`v=${DM.LINK_VERSION}&`)) fail('versions', `a link should start with its version: ${text}`);
    }

    // old links: with no version, or v=1 (the first links had it), every input left out means its version 1 value
    for (const text of ['#rooms=9&seed=from-before', '#v=1&rooms=9&seed=from-before', 'rooms=9&seed=from-before']) {
      const r = DM.decodeShare(text);
      if (r.version !== 1 || r.newer) fail('versions', `${text} should read as version 1`);
      if (r.form.hallWidth !== 1) fail('versions', `${text} should mean a hallway width of 1, not ${r.form.hallWidth}`);
      if (build(text).params.hallWidth !== 1) fail('versions', `${text} built hallways wider than 1`);
    }
    // an old link that named a width keeps it, and a new link that names 1 means 1
    if (DM.decodeShare('#hallw=3&seed=x').form.hallWidth !== 3) fail('versions', 'an old link that names a hallway width should keep it');
    if (DM.decodeShare(`#v=${DM.LINK_VERSION}&hallw=1&seed=x`).form.hallWidth !== 1) fail('versions', 'a new link that names a width of 1 should keep it');
    if ('hallWidth' in DM.decodeShare(`#v=${DM.LINK_VERSION}&seed=x`).form) fail('versions', 'a new link that leaves the width out should leave it to the page');
    // nothing but a version, or junk for a version
    if (DM.decodeShare(`#v=${DM.LINK_VERSION}`).hasSettings) fail('versions', 'a version alone is not a link');
    for (const junk of ['v=0', 'v=-1', 'v=abc', 'v=2.5', 'v=99999']) if (DM.decodeShare(`#${junk}&rooms=9`).version !== 1) fail('versions', `${junk} should read as version 1`);
    // a link from a later page than this one is read as this page's latest, and flagged
    const fut = DM.decodeShare(`#v=${DM.LINK_VERSION + 1}&rooms=9&seed=x`);
    if (!fut.newer || fut.form.roomCount !== 9) fail('versions', 'a link from a later version should be read, and flagged as newer');
    if (DM.decodeShare(`#v=${DM.LINK_VERSION}&seed=x`).newer) fail('versions', 'a link from this version is not newer');

    // every setting round-trips at every width, in and out of building mode
    for (const w of [1, 2, 3, 6]) for (const mode of [{}, { building: true }]) {
      const d = DM.generateDungeon({ ...DM.formDefaults(), hallWidth: w, ...mode, seed: `hw-${w}` });
      const text = DM.encodeShare({ params: d.params });
      if (JSON.stringify(build(text)) !== JSON.stringify(d)) fail('versions', `hallway width ${w} ${JSON.stringify(mode)}: the link did not build the same dungeon (${text})`);
      if (/hallw=/.test(text) !== (w !== 2)) fail('versions', `a link for width ${w} ${JSON.stringify(mode)} should ${w !== 2 ? 'name' : 'leave out'} the width: ${text}`);
    }

    // kept settings are what the page was set to: what was changed is kept, what was left at its starting value takes today's
    if ('hallWidth' in DM.decodeShare('rooms=15&ent=2', { kept: true }).form) fail('settings', 'kept settings from before versions should take the page\'s hallway width');
    for (const w of [1, 3]) {
      const kept = DM.encodeShare({ params: { ...DM.formDefaults(), hallWidth: w } });
      if (DM.decodeShare(kept, { kept: true }).form.hallWidth !== w) fail('settings', `a kept hallway width of ${w} did not come back: ${kept}`);
    }
    if ('hallWidth' in DM.decodeShare(DM.encodeShare({ params: DM.formDefaults() }), { kept: true }).form) fail('settings', 'kept settings at the starting width should not pin it');

    // the look: hatched edges start on (cave walls off), a link from before version 9 that does not name them has them off, and
    // kept settings that never changed them take today's
    {
      if (!/id="hatching"[^>]*\schecked/.test(read('index.html')) || /id="caveWalls"[^>]*\schecked/.test(read('index.html'))) fail('versions', 'the page should start with hatched edges on and cave walls off');
      const hatching = (text, options) => DM.decodeShare(text, options).display.hatching;
      for (const [text, want] of [['v=8&seed=x', false], ['seed=x', false], ['v=8&seed=x&hatch=1', true], ['v=9&seed=x', undefined], ['v=9&seed=x&hatch=0', false]]) if (hatching(text) !== want) fail('versions', `${text} should give hatched edges ${want}, not ${hatching(text)}`);
      if (hatching('v=8&rooms=15', { kept: true }) !== undefined || hatching('v=9&hatch=0', { kept: true }) !== false) fail('settings', 'kept settings should hold hatched edges only when they were changed');
    }

    // a future version: load a copy of share.js with a made-up version 10 that changes more starting values, and check that links
    // made today read the same under it, that its own links read back, and that today's page flags its links as newer
    const vm = require('vm');
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'share.js'), 'utf8');
    const marker = "    { v: 9, date: '2026-12', changes: {}, note: 'hatched edges start on' },\n";
    if (!src.includes(marker)) fail('versions', 'could not find version 9 in share.js to add a made-up version 10 after it');
    else {
      const nextSrc = src.replace(marker, marker + "    { v: 10, changes: { roomCount: 16, roomShapes: ['rect'], hallDoors: 'less', edgeEntrancesOnly: false } },\n");
      const box = { DM: Object.assign({}, DM), URLSearchParams, console };
      box.globalThis = box;
      vm.runInNewContext(nextSrc, box);
      const F = box.DM;
      if (F.LINK_VERSION !== 10 || F.formDefaults().roomCount !== 16 || F.formDefaults().hallWidth !== 2) fail('versions', 'the made-up version 10 did not load');
      if (F.decodeShare('#v=2&rooms=9&seed=s').form.seed !== 's') fail('versions', 'the made-up version 10 cannot read links (the test sandbox is missing something)');
      const futureBuild = (text) => DM.generateDungeon({ ...F.formDefaults(), ...F.decodeShare(text).form });
      const checks = [
        { seed: 'today-1' },
        { roomCount: 20, seed: 'today-2' },
        { hallWidth: 1, roomShapes: ['rect', 'L'], seed: 'today-3' },
        { building: true, footprint: 'courtyard', circulation: 'mix', levels: 2, seed: 'today-5' },
        { hallDoors: 'none', edgeEntrancesOnly: false, entrances: 3, seed: 'today-6' },
      ];
      for (const raw of checks) {
        const today = DM.generateDungeon({ ...DM.formDefaults(), ...raw });
        const text = DM.encodeShare({ params: today.params });
        if (JSON.stringify(futureBuild(text)) !== JSON.stringify(today)) fail('versions', `a link made today built something else under version 10: ${text}`);
      }
      // and a link from before versions, through two changes of starting value
      const oldText = '#rooms=8&seed=very-old';
      const oldToday = build(oldText);
      if (JSON.stringify(futureBuild(oldText)) !== JSON.stringify(oldToday)) fail('versions', 'a link from before versions built something else under version 10');
      // version 10's own links: read back by version 10, and flagged as newer by today's page
      const nextDun = DM.generateDungeon({ ...F.formDefaults(), seed: 'v10' });
      const nextText = F.encodeShare({ params: nextDun.params });
      if (!nextText.startsWith('v=10&')) fail('versions', `a version 10 link should say so: ${nextText}`);
      if (JSON.stringify(futureBuild(nextText)) !== JSON.stringify(nextDun)) fail('versions', 'a version 10 link did not build its own dungeon');
      if (!DM.decodeShare(nextText).newer) fail('versions', 'today\'s page should flag a version 10 link as newer');
    }
  }

  // ---- pinned links: real links with a fingerprint of the dungeon each built when it was pinned (tests/pinned-links.json) -------
  {
    const pin = require('../tools/pin-links.js');
    const { pinned, failures, count } = pin.check(DM);
    for (const f of failures) fail('pinned links', `${f.group}: ${f.link} now builds a different dungeon (${f.want} became ${f.got})`);
    // every version has its group, so a new version cannot go out without its links pinned (node tools/pin-links.js --add)
    for (let v = 1; v <= DM.LINK_VERSION; v++) if (!pinned.groups.some((g) => g.version === v)) fail('pinned links', `version ${v} has no pinned links: run node tools/pin-links.js --add`);
    // the version 1 links really are old ones: no version in them, and the 5 ft ones name no width
    const v1 = pinned.groups.find((g) => g.version === 1);
    if (v1 && v1.links.some((p) => /(^|&)v=/.test(p.link))) fail('pinned links', 'the version 1 links should have no version in them');
    if (v1 && !v1.links.some((p) => !/hallw=/.test(p.link) && pin.build(DM, p.link).params.hallWidth === 1)) fail('pinned links', 'no version 1 link relies on the old starting width');
    // and the check can fail: the same link with another seed is another dungeon
    const one = pinned.groups[0].links[0];
    if (pin.fingerprint(pin.build(DM, one.link.replace(/seed=[^&]*/, 'seed=something-else'))) === one.fingerprint) fail('pinned links', 'the fingerprint does not tell dungeons apart');
    console.log(`  ${count - failures.length} of ${count} pinned links build the same dungeon (${pinned.groups.map((g) => `${g.links.length} from ${g.name}`).join(', ')})`);
  }

  // file names are safe to save, whatever the seed
  const named = (seed, ext = 'png') => DM.exportFileName({ seed }, ext);
  const names = [
    ['482910337', 'dungeon-482910337.png'], ['my castle', 'dungeon-my-castle.png'], ['../../etc/passwd', 'dungeon-etc-passwd.png'], ['a:b*c?d"e<f>g|h\\i/j', 'dungeon-a-b-c-d-e-f-g-h-i-j.png'],
    ['', 'dungeon-map.png'], ['///', 'dungeon-map.png'], ['日本語', 'dungeon-map.png'], ['x'.repeat(200), `dungeon-${'x'.repeat(40)}.png`], ['Ünï', 'dungeon-n.png'],
  ];
  for (const [seed, want] of names) if (named(seed) !== want) fail('share', `file name for seed "${seed}" is ${named(seed)}, not ${want}`);
  if (DM.exportFileName({}, 'json') !== 'dungeon-map.json' || DM.exportFileName(null, 'json') !== 'dungeon-map.json') fail('share', 'a missing dungeon should still give a file name');

  // a dungeon's name: tidied, in the file names, and in a link without changing what the link builds
  {
    const file = (name, ...rest) => DM.exportFileName({ name, seed: 7 }, ...rest);
    for (const [got, want] of [
      [DM.cleanName('  The\n Sunken   Crypt '), 'The Sunken Crypt'], [DM.cleanName(7), ''], [DM.cleanName('x'.repeat(90)).length, 60],
      [file('The Sunken Crypt', 'png'), 'The-Sunken-Crypt.png'], [file("Rocko\u2019s Château", 'png', 'player'), 'Rockos-Chateau-player.png'],
      [file('Crypt', 'md', 'treasure'), 'Crypt-treasure.md'], [file('', 'md', 'treasure'), 'treasure-7.md'], [file('../..', 'png'), 'dungeon-7.png'],
      [file('', 'png', 'player'), 'dungeon-player.png'], [file('日本語', 'png', 'player'), 'dungeon-player.png'],
    ]) if (got !== want) fail('share', `a named dungeon gives "${got}", not "${want}"`);
    const params = DM.generateDungeon(samples[0]).params;
    const text = DM.encodeShare({ params, name: ' Rocko & Sons = 100%, "Crypt" #2 ' });
    const back = DM.decodeShare(`#${text}`);
    if (back.name !== 'Rocko & Sons = 100%, "Crypt" #2') fail('share', `the name comes back from a link as "${back.name}"`);
    if (text.replace(/&name=[^&]*/, '') !== DM.encodeShare({ params }) || DM.decodeShare(DM.encodeShare({ params })).name !== '') fail('share', 'a name should be all that a named link adds');
    const d = DM.generateDungeon(samples[0]);
    const state = DM.editState(d);
    d.name = 'The Sunken Crypt';
    if (DM.editState(d) !== state) fail('share', 'a name should not count as an edit');
    if (DM.playerVersion(d).name !== d.name) fail('share', 'the player version should keep the name');
    if (!DM.treasureMarkdown(d).includes('dungeon: "The Sunken Crypt"') || !DM.encounterMarkdown(d).includes('# Encounters, The Sunken Crypt')) fail('share', 'the notes do not have the name');
  }

  // the data file is the dungeon, whole, one part to a line
  for (const p of samples.slice(0, 3)) {
    const dun = DM.generateDungeon(p);
    const text = DM.dungeonJson(dun);
    if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(dun)) fail('share', 'the JSON file does not hold the whole dungeon');
    if (text.split('\n').length !== Object.keys(dun).length + 3) fail('share', `the JSON file has ${text.split('\n').length} lines for ${Object.keys(dun).length} parts`);
    if (!text.endsWith('}\n')) fail('share', 'the JSON file should end with a closing brace and a newline');
  }

  // the line under a picture
  const one = DM.generateDungeon({ roomCount: 1, avgRoomSize: 9, sizeVariance: 0, entrances: 1, connectionType: 'door', seed: 'solo' });
  const many = DM.generateDungeon(samples[0]);
  const capOne = DM.exportCaption(one);
  const capMany = DM.exportCaption(many);
  if (!capOne.startsWith('Seed solo · 1 room · ') || capOne.includes('1 rooms')) fail('share', `caption "${capOne}"`);
  if (!capMany.startsWith('Seed abc · 12 rooms · ') || !capMany.endsWith(`${many.width}×${many.height} squares (${many.width * 5}×${many.height * 5} ft)`)) fail('share', `caption "${capMany}"`);

  // the page: buttons in the export column, the script loaded in order, a print layout, and nothing sent anywhere
  const html = read('index.html');
  const css = read('styles.css');
  const appJs = read('src', 'app.js');
  const at = (s) => html.indexOf(`src/${s}.js`);
  if (!(at('palette') > 0 && at('palette') < at('share') && at('share') < at('app'))) fail('share', 'share.js must be loaded after palette.js and before app.js');
  const blade = (name) => html.slice(html.indexOf(`data-blade="${name}"`), html.indexOf('<main class="stage">'));
  const generateColumn = html.slice(html.indexOf('data-blade="export"'), html.indexOf('data-blade="display"'));
  for (const id of ['copyLink', 'downloadPng', 'downloadJson', 'printMap', 'exportLegend', 'exportStatus', 'shareUrl']) {
    if (!generateColumn.includes(`id="${id}"`)) fail('share', `#${id} should be in the export column`);
  }
  if (!/id="exportLegend"[^>]*\schecked/.test(generateColumn)) fail('share', 'the legend should be on the picture unless it is switched off');
  if (!/<label class="switch" for="exportLegend">[^]*?role="switch"[^]*?id="exportLegendState"/.test(generateColumn)) fail('share', 'the legend choice should be a switch like the others, with its On or Off');
  if (/class="check"/.test(html)) fail('share', 'no checkbox should be left: choices are switches');
  if (!/<input[^>]*id="shareUrl"[^>]*readonly/.test(generateColumn)) fail('share', 'the link box should be read-only');
  if (!/id="exportStatus"[^>]*aria-live="polite"/.test(generateColumn)) fail('share', 'the export status should be announced to screen readers');
  for (const id of ['copyLink', 'downloadPng', 'downloadJson', 'printMap']) {
    if (!new RegExp(`<button[^>]*type="button"[^>]*id="${id}"`).test(generateColumn)) fail('share', `#${id} should be a type="button" (the page is one form: a submit button would generate a new dungeon)`);
  }
  // the Share button: icon only, a type="button" just left of Generate Dungeon, copying the link and opening Export
  const mapActions = html.slice(html.indexOf('id="mapActions"'), html.indexOf('id="blockedTip"'));
  if (!/<button[^>]*type="button"[^>]*id="shareButton"[^>]*aria-label="[^"]+"[^>]*><svg[^]*?<\/svg><\/button>/.test(mapActions)) fail('share', '#shareButton should be an icon-only type="button" with an aria-label, among the build buttons');
  if (!(mapActions.indexOf('id="shareButton"') >= 0 && mapActions.indexOf('id="shareButton"') < mapActions.indexOf('id="generate"'))) fail('share', '#shareButton should sit left of Generate Dungeon');
  if (!/\$\('shareButton'\)\.addEventListener\('click'[^]*?data-blade="export"[^]*?setBlade\(exportBlade, true\)[^]*?copyLink\(\)/.test(appJs)) fail('share', '#shareButton should open the Export column and copy the link');
  if (!/id="shareToast"[^>]*>Link has been copied to the clipboard</.test(html) || !/\.share-toast\.fading\s*\{[^}]*animation:[^;]*\b4s\b/.test(css) || !appJs.includes('showShareToast()')) fail('share', 'Share should show "Link has been copied to the clipboard", fading over four seconds');
  if (html.indexOf('id="printPages"') < html.indexOf('<main class="stage">')) fail('share', 'the print picture should be inside the map area');
  if (blade('display').includes('id="copyLink"')) fail('share', 'the share buttons are in the display column');
  const printCss = css.slice(css.indexOf('@media print'));
  if (!printCss.startsWith('@media print')) fail('share', 'styles.css has no print layout');
  for (const hidden of ['.panel', '.toolbar', '.legend', '#map']) if (!printCss.includes(hidden)) fail('share', `the print layout does not hide ${hidden}`);
  if (!/#printPages\s*\{\s*display:\s*contents/.test(printCss) || !/#printPages, #printDetails\s*\{\s*display:\s*none/.test(css.slice(0, css.indexOf('@media print')))) fail('share', 'the printed pages should show only when printing');
  if (!/\.print-strip\s*\{[^}]*width:\s*100%/.test(printCss)) fail('share', 'the strip under the printed map should be as wide as the page');
  if (/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|new Image\(|\.src\s*=\s*['"`]http/.test(appJs + read('src', 'share.js'))) fail('share', 'a dungeon should never be sent anywhere: the page must not make requests');
  if (!appJs.includes('hashchange') || !appJs.includes('fromLink')) fail('share', 'app.js does not open links');
  console.log(`  ${samples.length} dungeons through the link both ways, ${dropped.length} bad links, longest link ${longest} characters`);
  console.log('  done');
}

console.log('== remembered settings');
{
  const fs = require('fs');
  const path = require('path');
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

  // what is kept is the form as typed, in the text of a share link, and never the seed
  const typed = {
    roomCount: '25', avgRoomSize: '14', minRoomWidth: '2', minRoomLength: '3', sizeVariance: '10', entrances: '4', connectionRandomness: '40',
    connectionType: 'door', edgeEntrancesOnly: false, roomShapes: ['rect', 'T'], hallTypes: ['spine', 'curly'], hallDoors: 'all', spacing: 'spaced',
  };
  const look = { labelPosition: 'outside', showGrid: false, showLabels: true, colors: { ...DM.defaultColors(), rooms: DM.COLOR_CATEGORIES[1].presets[2].hex } };
  const back = DM.decodeShare(DM.encodeShare({ params: typed, display: look }), { kept: true });
  const want = { ...typed, roomCount: 25, avgRoomSize: 14, minRoomWidth: 2, minRoomLength: 3, sizeVariance: 10, entrances: 4, connectionRandomness: 40 };
  // (only what differs from the usual is kept; the rest is the usual)
  if (JSON.stringify(Object.entries({ ...DM.formDefaults(), ...back.form }).sort()) !== JSON.stringify(Object.entries({ ...DM.formDefaults(), ...want }).sort())) fail('settings', `kept inputs came back as ${JSON.stringify(back.form)}`);
  if ('seed' in back.form) fail('settings', 'a kept form should not hold a seed');
  if (back.display.labelPosition !== 'outside' || back.display.showGrid !== false || back.display.colors.rooms !== look.colors.rooms) fail('settings', 'the kept look did not come back');

  // a half-typed form (blank or nonsense fields, no shape on) keeps what is valid and leaves the rest at the usual value
  const messy = { ...typed, roomCount: '', avgRoomSize: 'abc', minRoomWidth: ' 2', sizeVariance: '999', entrances: '4', roomShapes: [], hallTypes: [], connectionType: 'door' };
  let half;
  try {
    half = DM.decodeShare(DM.encodeShare({ params: messy, display: look }));
  } catch (err) {
    fail('settings', `a half-typed form made the kept settings unreadable: ${err.message}`);
  }
  if (half) {
    for (const k of ['roomCount', 'avgRoomSize', 'minRoomWidth', 'sizeVariance', 'roomShapes']) if (k in half.form) fail('settings', `a bad ${k} was kept: ${JSON.stringify(half.form[k])}`);
    const whole = { ...DM.formDefaults(), ...half.form };
    if (whole.entrances !== 4 || whole.minRoomLength !== 3 || whole.hallDoors !== 'all') fail('settings', `the good fields of a half-typed form were lost: ${JSON.stringify(half.form)}`);
  }
  // what a damaged store holds never throws and keeps nothing
  for (const junk of [null, '', 'garbage', '{"a":1}', '%%%', 'v=1', 'rooms=abc']) {
    if (DM.decodeShare(junk).hasSettings) fail('settings', `"${junk}" in storage should keep nothing`);
  }

  // the page: what is kept, when, and what wins
  const app = read('src', 'app.js');
  const html = read('index.html');
  if (!app.includes("const SETTINGS_KEY = 'dungeonMaker.settings'") || app.includes("'dungeonMaker.collapsedColumns'") === false || SETTINGS_KEY_CLASH(app)) fail('settings', 'the kept settings need their own storage key, apart from the collapsed columns');
  if (!/function settingsText\(\) \{[^}]*delete params\.seed;/.test(app)) fail('settings', 'the seed must not be kept');
  if (!/function restoreSettings\(\) \{[\s\S]*?delete kept\.form\.seed;/.test(app)) fail('settings', 'a kept seed must never be restored');
  if (!/\$\('params'\)\.addEventListener\('input', saveSettings\);/.test(app) || !/\$\('params'\)\.addEventListener\('change', saveSettings\);/.test(app)) fail('settings', 'changes in the form are not all kept');
  for (const id of ['shapesAll', 'shapesNone', 'hallTypesAll', 'hallTypesNone', 'resetColors']) {
    let at = app.indexOf(`$('${id}').addEventListener('click'`);
    if (at < 0) at = Math.max(app.indexOf(`['${id}', true]`), app.indexOf(`['${id}', false]`)); // (All / None links wired up in one loop)
    if (at < 0 || !app.slice(at, app.indexOf('\n  });', at)).includes('saveSettings();')) fail('settings', `#${id} changes the form without events, so it must keep the settings itself`);
  }
  const linkFn = app.slice(app.indexOf('function openLink()'), app.indexOf('\n  }\n', app.indexOf('function openLink()')));
  if (!/generate\(\{ fromLink: true[ ,}]/.test(linkFn) || linkFn.includes('saveSettings')) fail('settings', 'opening a link must not overwrite the kept settings');
  const resetAt = app.indexOf("$('resetSettings').addEventListener");
  const resetBody = app.slice(resetAt, app.indexOf('\n  });', resetAt));
  for (const need of ['applyForm(', 'applyDisplay(', 'localStorage.removeItem(SETTINGS_KEY)', 'generate()']) if (!resetBody.includes(need)) fail('settings', `Reset all does not do ${need}`);
  if (!/id="resetSettings"/.test(html.slice(html.indexOf('data-blade="export"'), html.indexOf('data-blade="display"')))) fail('settings', 'Reset all belongs in the export column');
  console.log('  done');
}

function SETTINGS_KEY_CLASH(app) {
  const key = (app.match(/const SETTINGS_KEY = '([^']+)'/) || [])[1];
  const other = (app.match(/const BLADES_KEY = '([^']+)'/) || [])[1];
  return !key || key === other;
}

console.log('== minimum room size');
{
  const base = { roomCount: 20, entrances: 2, connectionType: 'hall', connectionRandomness: 14 };
  console.log('  avg  min W x L  var% -> base  mean area  sd   narrowest W x L  (20 rooms x 25 dungeons)');
  // [average, min width, min length, variance %]
  const cases = [
    [30, 1, 1, 30], [5, 5, 5, 0], [5, 5, 5, 30], [5, 5, 5, 100], [25, 5, 5, 30], [30, 5, 5, 30], [30, 5, 5, 60], [100, 8, 8, 50],
    [3, 3, 3, 30], [1, 10, 10, 30], [400, 20, 20, 30], [999, 30, 30, 30], [1, 30, 30, 0],
    // width and length apart
    [5, 3, 8, 30], [5, 8, 3, 30], [40, 4, 12, 30], [40, 12, 4, 30], [100, 2, 20, 40], [10, 1, 15, 30], [10, 15, 1, 30],
  ];
  for (const [avg, minW, minL, variance] of cases) {
    const areas = [];
    let narrowW = Infinity;
    let narrowL = Infinity;
    let model = null;
    for (let s = 0; s < 25; s++) {
      const dun = DM.generateDungeon({ ...base, avgRoomSize: avg, minRoomWidth: minW, minRoomLength: minL, sizeVariance: variance, connectionType: s % 2 ? 'hall' : 'door', seed: `mn${avg}-${minW}x${minL}-${variance}-${s}` });
      if (s < 4) checkDungeon(dun, `min ${minW}x${minL} avg ${avg} #${s}`);
      model = dun;
      for (const r of dun.rooms) {
        areas.push(r.area);
        narrowW = Math.min(narrowW, r.bbox.w);
        narrowL = Math.min(narrowL, r.bbox.h);
      }
    }
    const mean = areas.reduce((a, b) => a + b, 0) / areas.length;
    const sd = Math.sqrt(areas.reduce((a, b) => a + (b - mean) ** 2, 0) / areas.length);
    const expectBase = Math.max(avg, minW * minL);
    console.log(`  ${String(avg).padStart(3)} ${String(minW).padStart(4)} x ${String(minL).padEnd(3)} ${String(variance).padStart(4)} -> ${String(expectBase).padStart(4)} ${mean.toFixed(1).padStart(10)} ${sd.toFixed(1).padStart(5)} ${String(narrowW).padStart(7)} x ${narrowL}`);
    if (narrowW < minW) fail('min size', `avg ${avg}, min ${minW}x${minL}: a room is only ${narrowW} wide`);
    if (narrowL < minL) fail('min size', `avg ${avg}, min ${minW}x${minL}: a room is only ${narrowL} long`);
    if (model.stats.baseRoomArea !== expectBase) fail('min size', `avg ${avg}, min ${minW}x${minL}: base area ${model.stats.baseRoomArea}, expected ${expectBase}`);
    // Above the minimum the average is held; at the minimum rooms can only be bigger, so it sits a little above.
    // (Lopsided minimums leave little choice of room dimensions: a room 1 wide can only be a strip, and
    // any other shape needs a wider box than the area calls for. So allow more slack the more lopsided.)
    const raised = avg <= minW * minL;
    const slack = 1 + Math.abs(Math.log(minW / minL)) * 0.15;
    const lo = expectBase * 0.92 / slack;
    const hi = expectBase * (raised ? 1.2 + variance / 250 : 1.08) * slack;
    if (mean < lo || mean > hi) fail('min size', `avg ${avg}, min ${minW}x${minL}, var ${variance}%: mean room area ${mean.toFixed(1)} is outside ${lo.toFixed(1)}-${hi.toFixed(1)}`);
  }

  // Width and length are separate and rooms are never turned to fit: 2 wide x 9 long is not 9 wide x 2 long.
  for (const [minW, minL] of [[2, 9], [9, 2], [1, 12], [12, 1], [4, 7]]) {
    let tall = 0;
    let wide = 0;
    for (let s = 0; s < 12; s++) {
      const dun = DM.generateDungeon({ ...base, avgRoomSize: 40, minRoomWidth: minW, minRoomLength: minL, sizeVariance: 30, seed: `ax${minW}x${minL}-${s}` });
      for (const r of dun.rooms) {
        if (r.bbox.w < minW || r.bbox.h < minL) fail('min size', `min ${minW} wide x ${minL} long: a room is ${r.bbox.w} wide x ${r.bbox.h} long`);
        if (r.bbox.h > r.bbox.w) tall++;
        else if (r.bbox.w > r.bbox.h) wide++;
      }
    }
    console.log(`  min ${minW} wide x ${minL} long: ${tall} rooms taller than wide, ${wide} wider than tall`);
    if (minL >= 2 * minW && wide > tall) fail('min size', `min ${minW} x ${minL} should favour tall rooms but ${wide} are wide and ${tall} tall`);
    if (minW >= 2 * minL && tall > wide) fail('min size', `min ${minW} x ${minL} should favour wide rooms but ${tall} are tall and ${wide} wide`);
  }

  // minimum 1 x 1 changes nothing; the minimum can only raise the size rooms are built around
  const p = { ...base, avgRoomSize: 20, sizeVariance: 30, seed: 'same' };
  if (JSON.stringify(DM.generateDungeon(p)) !== JSON.stringify(DM.generateDungeon({ ...p, minRoomWidth: 1, minRoomLength: 1 }))) fail('min size', 'a 1 x 1 minimum is not the same as leaving it out');
  const lowAvg = JSON.stringify(DM.generateDungeon({ ...p, avgRoomSize: 5, minRoomWidth: 5, minRoomLength: 5, seed: 'b' }).rooms);
  const atMin = JSON.stringify(DM.generateDungeon({ ...p, avgRoomSize: 25, minRoomWidth: 5, minRoomLength: 5, seed: 'b' }).rooms);
  if (lowAvg !== atMin) fail('min size', 'an average below the minimum should build the same dungeon as an average equal to it');
  const lowAvgWide = JSON.stringify(DM.generateDungeon({ ...p, avgRoomSize: 5, minRoomWidth: 3, minRoomLength: 8, seed: 'c' }).rooms);
  const atMinWide = JSON.stringify(DM.generateDungeon({ ...p, avgRoomSize: 24, minRoomWidth: 3, minRoomLength: 8, seed: 'c' }).rooms);
  if (lowAvgWide !== atMinWide) fail('min size', 'an average below width x length should build the same dungeon as an average equal to it');

  // hallways follow the size rooms are built around, not the (smaller) average
  const hallsPerRoom = (avg, minW, minL) => {
    let sum = 0;
    for (let s = 0; s < 12; s++) {
      const dun = DM.generateDungeon({ ...base, connectionRandomness: 0, avgRoomSize: avg, minRoomWidth: minW, minRoomLength: minL, sizeVariance: 30, seed: `hm${avg}-${minW}x${minL}-${s}` });
      sum += dun.stats.floorCells - dun.rooms.reduce((n, r) => n + r.area, 0);
    }
    return sum / 12 / 20;
  };
  const small = hallsPerRoom(1, 1, 1);
  const bigMin = hallsPerRoom(1, 10, 14);
  console.log(`  hallway squares per room: 1-square rooms -> ${small.toFixed(1)}, rooms of at least 10 x 14 -> ${bigMin.toFixed(1)}`);
  if (bigMin < 2 * small) fail('min size', 'hallways did not lengthen with the minimum room size');
}

console.log('== room spacing');
{
  // Every dungeon here goes through checkDungeon, which holds each spacing to its rules: no two rooms closer than the least
  // gap (a room at a corner counts as touching) unless a door joins them, and every room a hallway serves within the
  // greatest gap of another it serves.
  const base = { roomCount: 16, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionRandomness: 14 };
  const roomGap = (a, b) => {
    let best = Infinity;
    for (const [x, y] of a.cells) for (const [p, q] of b.cells) best = Math.min(best, Math.max(Math.abs(x - p), Math.abs(y - q)));
    return best - 1;
  };
  const N = 30;
  const seen = {};
  for (const spacing of DM.SPACINGS) {
    const { min, max } = DM.SPACING_GAPS[spacing];
    for (const connectionType of ['door', 'hall']) {
      const row = { dungeons: 0, touching: 0, doors: 0, strays: 0, tightest: Infinity, widest: 0 };
      for (const avgRoomSize of [3, 12, 30, 90]) {
        for (let s = 0; s < N / 2; s++) {
          const dun = DM.generateDungeon({ ...base, avgRoomSize, spacing, connectionType, seed: `spacing-${spacing}-${connectionType}-${avgRoomSize}-${s}` });
          checkDungeon(dun, `${spacing} ${connectionType} avg ${avgRoomSize} #${s}`);
          row.dungeons++;
          if (dun.warnings.length > 0) fail('spacing', `${spacing} ${connectionType} avg ${avgRoomSize} #${s}: ${dun.warnings.join(' ')}`);
          row.doors += dun.connections.filter((c) => c.type === 'door').length;
          if (dun.halls.some((h) => h.kind !== 'short' && h.kind !== 'spine' && h.kind !== 'curly')) fail('spacing', 'a hallway has a kind of its own that is not one of the types');
          for (let i = 0; i < dun.rooms.length; i++) {
            for (let j = i + 1; j < dun.rooms.length; j++) {
              const g = roomGap(dun.rooms[i], dun.rooms[j]);
              const byDoor = dun.connections.some((c) => c.type === 'door' && c.rooms.includes(i) && c.rooms.includes(j));
              if (g === 0) row.touching++;
              // rooms closer than the spacing allows are there because a door joins them
              if (g < min) byDoor ? row.strays++ : fail('spacing', `${spacing}: rooms ${i} and ${j} are ${g} apart with no door between them`);
              else row.tightest = Math.min(row.tightest, g);
            }
          }
          for (const c of dun.connections) {
            const g = roomGap(dun.rooms[c.rooms[0]], dun.rooms[c.rooms[1]]);
            if (c.type === 'door' && g !== 0) fail('spacing', `${spacing}: a door joins rooms that are ${g} apart`);
            // (a spine is not held to the spacing's greatest gap, so only the other hallways count here)
            if (c.type === 'hall' && dun.halls[c.hall].kind !== 'spine') row.widest = Math.max(row.widest, g);
          }
        }
      }
      seen[`${spacing}/${connectionType}`] = row;
      console.log(`  ${spacing.padEnd(7)} ${connectionType}: ${row.dungeons} dungeons, ${row.doors} doorways, ${row.strays} pairs closer than ${min} (all joined by a door), other rooms never closer than ${row.tightest}, rooms a hallway joins up to ${row.widest} apart`);
      if (row.widest > max) fail('spacing', `${spacing} ${connectionType}: joined rooms ${row.widest} apart, over ${max}`);
      if (min > 0 && connectionType === 'door' && row.strays === 0) fail('spacing', `${spacing}: a door never overrides the closest gap`);
    }
  }
  // the settings really differ: the wider the spacing the further apart rooms get, and doors still put rooms against each other
  if (seen['compact/door'].touching === 0) fail('spacing', 'compact rooms never touch');
  for (const key of ['normal/door', 'spaced/door']) if (seen[key].doors === 0 || seen[key].touching === 0) fail('spacing', `${key}: doorways should join rooms that touch`);
  if (seen['normal/hall'].widest <= 4 || seen['spaced/hall'].widest <= 6) fail('spacing', `the gaps do not use the room they are allowed: normal up to ${seen['normal/hall'].widest}, spaced up to ${seen['spaced/hall'].widest}`);
  if (seen['normal/door'].tightest !== 1 || seen['spaced/door'].tightest !== 2) fail('spacing', 'rooms never come as close as the spacing allows');

  // hallway kinds in each spacing: spines still serve 3+ rooms, curly hallways keep their bends
  const bends = (cells) => {
    let n = 0;
    for (let i = 2; i < cells.length; i++) {
      if (cells[i][0] - cells[i - 1][0] !== cells[i - 1][0] - cells[i - 2][0] || cells[i][1] - cells[i - 1][1] !== cells[i - 1][1] - cells[i - 2][1]) n++;
    }
    return n;
  };
  for (const spacing of DM.SPACINGS) {
    const { min } = DM.SPACING_GAPS[spacing];
    let spines = 0;
    let curlies = 0;
    let fewest = Infinity;
    let longest = { spine: 0, short: 0 };
    for (let s = 0; s < 12; s++) {
      for (const hallTypes of [['spine'], ['curly'], ['short'], ['short', 'spine', 'curly', 'branching']]) {
        const dun = DM.generateDungeon({ ...base, roomCount: 20, spacing, connectionType: 'hall', connectionRandomness: s % 3 === 0 ? 20 : 0, hallTypes, seed: `kinds-${spacing}-${hallTypes}-${s}` });
        checkDungeon(dun, `${spacing} ${hallTypes} #${s}`);
        if (dun.rooms.length !== 20) fail('spacing', `${spacing} ${hallTypes}: ${dun.rooms.length} of 20 rooms`);
        for (const h of dun.halls) {
          if (h.kind === 'spine') {
            spines++;
            if (h.rooms.length < 3) fail('spacing', `${spacing}: a spine serves ${h.rooms.length} rooms`);
            if (hallTypes.length === 1) longest.spine = Math.max(longest.spine, h.cells.length);
          }
          if (h.kind === 'short' && hallTypes.length === 1) longest.short = Math.max(longest.short, h.cells.length);
          if (h.kind === 'curly') {
            curlies++;
            fewest = Math.min(fewest, bends(h.cells));
          }
        }
        // a spine is a long straight line that ignores the spacing's greatest gap: 8 to 20 squares for rooms of 30
        // squares (up to half as long again when the dungeon is crowded), and never under the spacing's least gap
        if (hallTypes.length === 1 && hallTypes[0] === 'spine') {
          for (const h of dun.halls) {
            if (h.kind === 'spine' && (h.cells.length > 30 || h.cells.length < Math.max(8, min))) fail('spacing', `${spacing}: a spine of ${h.cells.length} squares, outside 8 to 30`);
          }
        }
      }
    }
    console.log(`  ${spacing.padEnd(7)} ${spines} spines (longest ${longest.spine}), ${curlies} curly hallways with at least ${fewest} bends, longest short hallway ${longest.short}`);
    if (spines === 0 || curlies === 0) fail('spacing', `${spacing}: spines or curly hallways are never built`);
    if (fewest < 4) fail('spacing', `${spacing}: a curly hallway has only ${fewest} bends`);
  }

  // spines and branching only, hallways always: a doorway is the very last resort, and spines are long enough that it is
  // almost never needed, whatever the spacing (spines used to be cut down to the spacing's greatest gap, which sent most
  // Normal dungeons to the doorway fallback)
  for (const spacing of DM.SPACINGS) {
    let withDoors = 0;
    const N2 = 60;
    for (let s = 0; s < N2; s++) {
      const dun = DM.generateDungeon({ ...base, roomCount: 12, spacing, connectionType: 'hall', connectionRandomness: 0, hallTypes: ['spine', 'branching'], seed: `spine-only-${spacing}-${s}` });
      if (dun.connections.some((c) => c.type === 'door')) withDoors++;
    }
    console.log(`  ${spacing.padEnd(7)} spines and branching only, 0% doorways: ${withDoors} of ${N2} dungeons have a doorway`);
    if (withDoors > N2 * 0.1) fail('spacing', `${spacing}: ${withDoors} of ${N2} spine-only dungeons fell back to a doorway`);
  }

  // doorways only, with every hallway type off: no hallway anywhere, and the rooms they join touch, whatever the spacing
  for (const spacing of DM.SPACINGS) {
    const dun = DM.generateDungeon({ ...base, spacing, connectionType: 'door', connectionRandomness: 0, hallTypes: [], seed: `doors-${spacing}` });
    checkDungeon(dun, `${spacing} doorways only`);
    if (dun.halls.length !== 0 || dun.connections.length < dun.rooms.length - 1) fail('spacing', `${spacing}: doorways only should be at least ${dun.rooms.length - 1} doorways and no halls`);
  }

  // the same inputs give the same dungeon, and the spacing is one of the inputs
  const a = JSON.stringify(DM.generateDungeon({ ...base, spacing: 'spaced', connectionType: 'hall', seed: 'again' }));
  const b = JSON.stringify(DM.generateDungeon({ ...base, spacing: 'spaced', connectionType: 'hall', seed: 'again' }));
  const c = JSON.stringify(DM.generateDungeon({ ...base, spacing: 'normal', connectionType: 'hall', seed: 'again' }));
  if (a !== b) fail('spacing', 'the same spacing and seed gave different dungeons');
  if (a === c) fail('spacing', 'the spacing made no difference to the dungeon');
  // leaving the spacing out is the same as asking for compact
  const d = JSON.stringify(DM.generateDungeon({ ...base, connectionType: 'hall', seed: 'again' }).rooms);
  const e = JSON.stringify(DM.generateDungeon({ ...base, spacing: 'compact', connectionType: 'hall', seed: 'again' }).rooms);
  if (d !== e) fail('spacing', 'leaving spacing out should mean compact');

  // the extremes: a pile of tiny rooms, a few huge ones, the most rooms there can be, a lone room
  for (const spacing of DM.SPACINGS) {
    for (const p of [
      { roomCount: 99, avgRoomSize: 1, sizeVariance: 100 },
      { roomCount: 99, avgRoomSize: 9, sizeVariance: 50, entrances: 4 },
      { roomCount: 12, avgRoomSize: 999, sizeVariance: 30 },
      { roomCount: 1, avgRoomSize: 20, sizeVariance: 0 },
      { roomCount: 2, avgRoomSize: 4, sizeVariance: 0 },
    ]) {
      for (const connectionType of ['door', 'hall']) {
        const t0 = Date.now();
        const dun = DM.generateDungeon({ ...base, ...p, spacing, connectionType, seed: `extreme-${spacing}` });
        checkDungeon(dun, `${spacing} ${connectionType} ${JSON.stringify(p)}`);
        if (Date.now() - t0 > 20000) fail('spacing', `${spacing} ${connectionType} ${JSON.stringify(p)} took ${Date.now() - t0} ms`);
      }
    }
  }
  console.log('  done');
}

console.log('== overall layout');
{
  // The layout is a lean towards a shape, so it is judged on how a batch of dungeons come out, and every one of them
  // still has to be a good dungeon (checkDungeon holds each to all the rules: rooms, hallways, spacing).
  const base = { roomCount: 12, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: 'hall', connectionRandomness: 14 };
  const LAYOUT_NAMES = ['random', 'cathedral', 'ring', 'spiral', 'gauntlet', 'radial', 'mainst', 'square', 'long', 'wide'];
  if (JSON.stringify(DM.LAYOUTS) !== JSON.stringify(LAYOUT_NAMES)) fail('layout', `the layouts are ${DM.LAYOUTS}`);
  if (DM.DEFAULT_LAYOUT !== 'random') fail('layout', 'the default layout is not random');

  // settings: random when left out, and anything else is refused
  if (DM.validateParams({ ...base }).params.layout !== 'random') fail('layout', 'leaving the layout out should mean random');
  for (const name of LAYOUT_NAMES) if (DM.validateParams({ ...base, layout: name }).params.layout !== name) fail('layout', `${name} was not accepted`);
  for (const bad of ['roomy', 'Ring', '', 0, 'ring,long', [], true]) {
    if (DM.validateParams({ ...base, layout: bad }).errors.layout === undefined) fail('layout', `layout ${JSON.stringify(bad)} should be refused`);
  }
  if (DM.validateParams({ ...base, layout: null }).params.layout !== 'random') fail('layout', 'a null layout should mean random');

  // random is no layout at all: the same dungeon as with the setting left out; and every layout repeats and makes a difference
  const same = (a, b) => JSON.stringify([a.rooms, a.halls, a.connections]) === JSON.stringify([b.rooms, b.halls, b.connections]);
  for (let s = 0; s < 6; s++) {
    if (!same(DM.generateDungeon({ ...base, seed: `lay${s}` }), DM.generateDungeon({ ...base, layout: 'random', seed: `lay${s}` }))) fail('layout', 'random is not the same as no layout');
  }
  for (const name of LAYOUT_NAMES.slice(1)) {
    const a = JSON.stringify(DM.generateDungeon({ ...base, layout: name, seed: 'lay-det' }).rooms);
    if (a !== JSON.stringify(DM.generateDungeon({ ...base, layout: name, seed: 'lay-det' }).rooms)) fail('layout', `${name} is not repeatable`);
    if (a === JSON.stringify(DM.generateDungeon({ ...base, layout: 'random', seed: 'lay-det' }).rooms)) fail('layout', `${name} made no difference to the dungeon`);
  }

  // every layout, every spacing, from one room up to a big dungeon: all the rooms placed, and every rule kept
  for (const name of LAYOUT_NAMES) {
    for (const spacing of DM.SPACINGS) {
      for (const [roomCount, avgRoomSize] of [[1, 30], [2, 30], [3, 30], [5, 4], [12, 30], [25, 60], [60, 12]]) {
        for (let s = 0; s < 6; s++) {
          const dun = DM.generateDungeon({ ...base, roomCount, avgRoomSize, spacing, layout: name, seed: `lay-${name}${s}` });
          checkDungeon(dun, `${name} ${spacing} ${roomCount} rooms #${s}`);
          if (dun.params.layout !== name) fail('layout', 'the dungeon does not record its layout');
          if (dun.warnings.length > 0) fail('layout', `${name} ${spacing} ${roomCount} rooms: ${dun.warnings.join(' ')}`);
        }
      }
    }
    // doorways only, spines only, and the others on their own: the settings with the fewest ways to place a room
    for (const extra of [{ connectionType: 'door', connectionRandomness: 0 }, { hallTypes: ['spine'], connectionRandomness: 0 }, { hallTypes: ['curly'] }, { hallTypes: ['short'] }]) {
      for (let s = 0; s < 4; s++) checkDungeon(DM.generateDungeon({ ...base, roomCount: 16, ...extra, layout: name, seed: `lay-x-${name}${s}` }), `${name} ${JSON.stringify(extra)} #${s}`);
    }
  }

  // the shapes: measured over a batch for each spacing
  const N = 30;
  const centre = (r) => [r.bbox.x + r.bbox.w / 2, r.bbox.y + r.bbox.h / 2];
  const batch = (layout, spacing, count = 12) => Array.from({ length: N }, (_, s) => DM.generateDungeon({ ...base, roomCount: count, spacing, layout, seed: `shape-${layout}${s}` }));
  const share = (list, test) => list.filter(test).length / list.length;
  const aspect = (d) => d.height / d.width;
  // how far from round the ring of rooms is: the spread of their distances from the middle of them all, over the average
  const raggedness = (d) => {
    const mids = d.rooms.map(centre);
    const cx = mids.reduce((n, p) => n + p[0], 0) / mids.length;
    const cy = mids.reduce((n, p) => n + p[1], 0) / mids.length;
    const rs = mids.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
    const mean = rs.reduce((n, v) => n + v, 0) / rs.length;
    return Math.sqrt(rs.reduce((n, v) => n + (v - mean) * (v - mean), 0) / rs.length) / mean;
  };
  // the share of rooms on the cross through the first room (a column or a row of its width)
  const onCross = (d) => {
    const [x0, y0] = centre(d.rooms[0]);
    const side = Math.sqrt(d.rooms.reduce((n, r) => n + r.area, 0) / d.rooms.length);
    return d.rooms.filter((r) => Math.abs(centre(r)[0] - x0) < 0.9 * side || Math.abs(centre(r)[1] - y0) < 0.9 * side).length / d.rooms.length;
  };
  // whether the connections go round in a circle somewhere
  const hasLoop = (d) => {
    const root = d.rooms.map((_, i) => i);
    const find = (x) => (root[x] === x ? x : (root[x] = find(root[x])));
    for (const c of d.connections) {
      for (let i = 1; i < c.rooms.length; i++) {
        const a = find(c.rooms[0]);
        const b = find(c.rooms[i]);
        if (a === b) return true;
        root[a] = b;
      }
    }
    return false;
  };
  const rows = [];
  for (const spacing of DM.SPACINGS) {
    const random = batch('random', spacing);
    const randomRound = share(random, (d) => raggedness(d) < 0.3);
    const randomCross = random.reduce((n, d) => n + onCross(d), 0) / N;
    const randomLong = share(random, (d) => aspect(d) >= 1.6);
    const found = { long: batch('long', spacing), wide: batch('wide', spacing), ring: batch('ring', spacing), cathedral: batch('cathedral', spacing) };
    // long and wide: a good deal more of one than the other, the right way round
    const longShare = share(found.long, (d) => aspect(d) >= 1.6);
    const wideShare = share(found.wide, (d) => aspect(d) <= 0.625);
    const ringShare = share(found.ring, (d) => raggedness(d) < 0.3);
    const ringLoops = share(found.ring, hasLoop);
    const crossShare = found.cathedral.reduce((n, d) => n + onCross(d), 0) / N;
    const crossTall = found.cathedral.reduce((n, d) => n + aspect(d), 0) / N;
    rows.push(`${spacing}: long ${longShare.toFixed(2)}, wide ${wideShare.toFixed(2)}, ring round ${ringShare.toFixed(2)} closed ${ringLoops.toFixed(2)} (random round ${randomRound.toFixed(2)}), cathedral on the cross ${crossShare.toFixed(2)} (random ${randomCross.toFixed(2)}) tall ${crossTall.toFixed(2)}`);
    if (longShare < 0.9) fail('layout', `${spacing}: only ${longShare} of long dungeons are long`);
    if (wideShare < 0.9) fail('layout', `${spacing}: only ${wideShare} of wide dungeons are wide`);
    if (randomLong > 0.3) fail('layout', `${spacing}: random dungeons are long as often as ${randomLong}`);
    if (ringShare < 0.9 || randomRound > 0.1) fail('layout', `${spacing}: ring dungeons are round ${ringShare} of the time, random ones ${randomRound}`);
    if (ringLoops < 0.6) fail('layout', `${spacing}: only ${ringLoops} of rings close into a loop`);
    if (crossShare < 0.8 || crossShare - randomCross < 0.2) fail('layout', `${spacing}: cathedral rooms are on the cross ${crossShare} of the time, random ones ${randomCross}`);
    // (1.2: with Spread spacing, short hallways kept under a Long Straight one's length make a slightly squatter cathedral)
    if (crossTall < 1.2) fail('layout', `${spacing}: cathedrals are only ${crossTall} times as long as they are broad`);
  }
  console.log(`  ${rows.join('\n  ')}`);

  // square: nearer to as broad as it is long than random is (random dungeons are rounded blobs and often nearly square too, so this
  // takes a bigger batch), and packed more tightly into its box
  for (const spacing of DM.SPACINGS) {
    const measure = (layout) => {
      let off = 0;
      let fill = 0;
      for (let s = 0; s < 80; s++) {
        const d = DM.generateDungeon({ ...base, spacing, layout, seed: `sq-${layout}${s}` });
        off += Math.abs(Math.log(aspect(d))) / 80;
        fill += d.rooms.reduce((n, r) => n + r.area, 0) / (d.width * d.height) / 80;
      }
      return { off, fill };
    };
    const sq = measure('square');
    const rnd = measure('random');
    console.log(`  ${spacing}: square is ${sq.off.toFixed(3)} off square and ${sq.fill.toFixed(2)} full, random ${rnd.off.toFixed(3)} and ${rnd.fill.toFixed(2)}`);
    if (sq.off > 0.8 * rnd.off) fail('layout', `${spacing}: square dungeons are ${sq.off} off square, random ones ${rnd.off}`);
    if (sq.fill < rnd.fill + 0.02) fail('layout', `${spacing}: square dungeons are ${sq.fill} full, random ones ${rnd.fill}`);
  }

  // radial: the biggest room is the hub, every room is on a hallway, every hallway starts at the hub, and there are no other doorways
  for (const spacing of DM.SPACINGS) {
    for (const count of [5, 12, 25]) {
      let rooted = 0;
      const tries = 30;
      for (let s = 0; s < tries; s++) {
        const dun = DM.generateDungeon({ ...base, roomCount: count, spacing, layout: 'radial', seed: `radial-${spacing}${count}-${s}` });
        const hub = dun.rooms[0];
        if (dun.rooms.some((r) => r.area > hub.area)) fail('layout', `radial ${spacing} ${count}: room ${hub.label} is the hub but is not the biggest`);
        if (dun.connections.some((c) => c.type !== 'hall')) fail('layout', `radial ${spacing} ${count}: a doorway between rooms`);
        const halls = dun.connections.filter((c) => c.type === 'hall');
        const reached = new Set(halls.flatMap((c) => c.rooms));
        if (dun.rooms.some((r) => r.id !== 0 && !reached.has(r.id))) fail('layout', `radial ${spacing} ${count}: a room with no hallway`);
        if (halls.every((c) => c.rooms.includes(0))) rooted++;
      }
      if (rooted / tries < 0.85) fail('layout', `radial ${spacing} ${count}: only ${rooted} of ${tries} dungeons have every hallway starting at the hub`);
    }
  }
  // where the settings allow no hallway at all, a radial dungeon is doorways off the hub; with doorways asked for but hallways possible it is still all hallways
  {
    const doors = DM.generateDungeon({ ...base, roomCount: 8, layout: 'radial', connectionType: 'door', connectionRandomness: 0, hallTypes: [], seed: 'radial-doors' });
    checkDungeon(doors, 'radial, no hallways possible');
    if (doors.halls.length > 0) fail('layout', 'radial built a hallway where none is possible');
    const halls = DM.generateDungeon({ ...base, roomCount: 8, layout: 'radial', connectionType: 'door', connectionRandomness: 30, seed: 'radial-halls' });
    if (halls.connections.some((c) => c.type !== 'hall')) fail('layout', 'radial made a doorway where hallways are possible');
  }

  // Main St.: one long straight hallway with the rooms along its sides and branching off it, running up and down the map
  {
    const run = (d) => {
      let best = 0;
      let vertical = false;
      for (const h of d.halls) {
        const xs = new Map();
        const ys = new Map();
        for (const [x, y] of h.cells) {
          xs.set(x, (xs.get(x) || 0) + 1);
          ys.set(y, (ys.get(y) || 0) + 1);
        }
        const mx = Math.max(...xs.values());
        const my = Math.max(...ys.values());
        if (Math.max(mx, my) > best) {
          best = Math.max(mx, my);
          vertical = mx > my;
        }
      }
      return { best, vertical };
    };
    for (const spacing of DM.SPACINGS) {
      for (const count of [5, 12, 25]) {
        let single = 0;
        let across = 0;
        const tries = 30;
        for (let s = 0; s < tries; s++) {
          const dun = DM.generateDungeon({ ...base, roomCount: count, spacing, layout: 'mainst', seed: `mainst-${spacing}${count}-${s}` });
          if (dun.connections.some((c) => c.type !== 'hall')) fail('layout', `mainst ${spacing} ${count}: a doorway between rooms`);
          const reached = new Set(dun.connections.flatMap((c) => c.rooms));
          if (dun.rooms.some((r) => !reached.has(r.id))) fail('layout', `mainst ${spacing} ${count}: a room with no hallway`);
          const { best, vertical } = run(dun);
          if (best < Math.min(14, 2 * count)) fail('layout', `mainst ${spacing} ${count}: the longest straight hallway is only ${best} squares`);
          if (dun.halls.length === 1) single++;
          if (!vertical) across++;
        }
        if (single / tries < 0.85) fail('layout', `mainst ${spacing} ${count}: only ${single} of ${tries} dungeons are a single hallway`);
        if (across > 0) fail('layout', `mainst ${spacing} ${count}: the street ran across the map in ${across} of ${tries} dungeons`);
      }
    }
    // the street is longer for more rooms
    const len = (count) => run(DM.generateDungeon({ ...base, roomCount: count, layout: 'mainst', spacing: 'normal', seed: 'mainst-len' })).best;
    if (!(len(30) > len(8))) fail('layout', 'a bigger Main St. dungeon should have a longer street');
    // where the settings allow no hallway, the rooms come in a row of doorways
    const rows = DM.generateDungeon({ ...base, roomCount: 8, layout: 'mainst', connectionType: 'door', connectionRandomness: 0, hallTypes: [], seed: 'mainst-doors' });
    checkDungeon(rows, 'mainst, no hallways possible');
    if (rows.halls.length > 0) fail('layout', 'Main St. built a hallway where none is possible');
  }

  // hallway width: wide hallways are real bands, and the whole dungeon still checks out
  {
    for (const width of [2, 3, 5, 10]) {
      for (const layout of ['random', 'radial', 'mainst', 'ring']) {
        if (layout === 'radial' && width === 10) continue; // (ten squares wide, the spokes leave room for fewer rooms: the generator says so)
        for (const count of [4, 12]) {
          for (let s = 0; s < 6; s++) {
            const dun = DM.generateDungeon({ ...base, roomCount: count, layout, hallWidth: width, connectionType: 'hall', connectionRandomness: 0, seed: `wide-${width}-${layout}-${count}-${s}` });
            checkDungeon(dun, `hall width ${width}, ${layout}, ${count} rooms`);
            if (dun.params.hallWidth !== width) fail('width', 'the width is not kept in the dungeon\'s inputs');
            // some stretch of passage is a full width across: a line of that many squares (a 1-wide hallway has none)
            const cells = new Set(dun.halls.flatMap((h) => h.cells.map(([x, y]) => `${x},${y}`)));
            let block = false;
            for (const key of cells) {
              const [x, y] = key.split(',').map(Number);
              for (const [dx, dy] of [[1, 0], [0, 1]]) {
                let n = 0;
                while (n < width && cells.has(`${x + dx * n},${y + dy * n}`)) n++;
                if (n === width) block = true;
              }
              if (block) break;
            }
            if (cells.size > 0 && !block) fail('width', `${layout} ${count} rooms, width ${width}: no hallway is ${width} squares across`);
          }
        }
      }
    }
    // width 1 is what was always built; anything not a whole number from 1 to 10 is refused
    const plain = DM.generateDungeon({ ...base, seed: 'wide-same' });
    const one = DM.generateDungeon({ ...base, hallWidth: 1, seed: 'wide-same' });
    if (JSON.stringify(plain.halls) !== JSON.stringify(one.halls)) fail('width', 'width 1 changed the dungeon');
    for (const bad of [0, 11, 2.5, 'x', -1]) {
      if (DM.validateParams({ ...base, hallWidth: bad }).ok) fail('width', `hall width ${bad} was accepted`);
    }
    // a wider hallway means more passage, and so a bigger dungeon
    const area = (w) => {
      let total = 0;
      for (let s = 0; s < 10; s++) total += DM.generateDungeon({ ...base, hallWidth: w, connectionType: 'hall', connectionRandomness: 0, seed: `wide-area-${s}` }).halls.reduce((n, h) => n + h.cells.length, 0);
      return total;
    };
    if (!(area(4) > 2 * area(1))) fail('width', 'a width of 4 should give far more hallway than a width of 1');
  }

  // a spiral puts its first two entrances at its two ends: the tip (the last room) and where it began (the first room)
  {
    for (const count of [6, 14, 25]) {
      let tip = 0;
      let both = 0;
      const tries = 20;
      for (let s = 0; s < tries; s++) {
        const dun = DM.generateDungeon({ ...base, roomCount: count, layout: 'spiral', entrances: 3, edgeEntrancesOnly: false, seed: `spiral-${count}-${s}` });
        checkDungeon(dun, `spiral ${count}`);
        const rooms = dun.entrances.map((e) => e.room);
        if (rooms.includes(count - 1)) tip++;
        if (rooms.slice(0, 2).sort().join() === [0, count - 1].sort().join()) both++;
      }
      if (both < tries) fail('layout', `spiral ${count}: entrances anywhere, but only ${both} of ${tries} have the first two at the two ends`);
      let edgeTip = 0;
      for (let s = 0; s < tries; s++) {
        const dun = DM.generateDungeon({ ...base, roomCount: count, layout: 'spiral', entrances: 2, edgeEntrancesOnly: true, seed: `spiral-edge-${count}-${s}` });
        checkDungeon(dun, `spiral edge ${count}`);
        if (dun.entrances.some((e) => e.room === count - 1)) edgeTip++;
      }
      if (edgeTip / tries < 0.85) fail('layout', `spiral ${count}: only ${edgeTip} of ${tries} have an entrance at the tip`);
    }
  }

  // a ring is the one place hallways run in a circle, and its closing hallway is a short one: with Short switched off it closes by doorway or not at all
  for (let s = 0; s < 20; s++) {
    const dun = DM.generateDungeon({ ...base, roomCount: 14, layout: 'ring', hallTypes: ['spine'], connectionRandomness: 0, seed: `ring-nohall${s}` });
    checkDungeon(dun, `ring, spines only #${s}`);
    for (const h of dun.halls) if (h.kind !== 'spine') fail('layout', 'a closing hallway of a kind that is switched off');
  }
  // only a ring runs its hallways in a circle: with every other layout the hallways alone join the rooms as a tree
  for (const name of ['cathedral', 'spiral', 'gauntlet', 'radial', 'mainst', 'square', 'long', 'wide']) {
    for (let s = 0; s < 10; s++) {
      const dun = DM.generateDungeon({ ...base, layout: name, seed: `noloop-${name}${s}` });
      if (dun.stats.hallLinks > dun.rooms.length - 1) fail('layout', `${name}: hallways made a loop`);
    }
  }
  // a gauntlet is a single chain: every room joined to the next, no hallway serving three rooms, no room with more than two links
  // (with Branching off: it is Branching that lets a hallway fork to a side room, see below)
  for (const count of [3, 8, 20]) {
    for (let s = 0; s < 15; s++) {
      const dun = DM.generateDungeon({ ...base, roomCount: count, layout: 'gauntlet', hallTypes: ['short', 'curly'], seed: `gauntlet-${count}-${s}` });
      checkDungeon(dun, `gauntlet ${count}`);
      if (dun.connections.length !== count - 1) fail('layout', `gauntlet ${count}: ${dun.connections.length} connections`);
      if (dun.connections.some((c) => c.rooms.length !== 2)) fail('layout', `gauntlet ${count}: a connection serves more than two rooms`);
      // the first two entrances are in the first and the last room
      const gEnds = dun.entrances.slice(0, 2).map((e) => e.room).sort();
      if (count > 3 && dun.entrances.length >= 2 && dun.warnings.length === 0) {
        const anywhere = DM.generateDungeon({ ...base, roomCount: count, layout: 'gauntlet', hallTypes: ['short', 'curly'], edgeEntrancesOnly: false, seed: `gauntlet-${count}-${s}` });
        if (anywhere.entrances.slice(0, 2).map((e) => e.room).sort().join() !== [0, count - 1].join()) fail('layout', `gauntlet ${count}: with entrances anywhere, the first two are not in the first and last rooms`);
      }
      if (gEnds.length !== new Set(gEnds).size) fail('layout', 'gauntlet: two entrances in one room at the ends');
      const degree = new Map();
      for (const c of dun.connections) for (const r of c.rooms) degree.set(r, (degree.get(r) || 0) + 1);
      if ([...degree.values()].some((n) => n > 2)) fail('layout', `gauntlet ${count}: a room has more than two links`);
    }
  }
  // a gauntlet with Branching on: a hallway can fork to a side room that is a dead end (one room, no more) while the path goes on,
  // and the last room is still the end of the path
  let forks = 0;
  for (const count of [4, 8, 20]) {
    for (let s = 0; s < 15; s++) {
      const dun = DM.generateDungeon({ ...base, roomCount: count, layout: 'gauntlet', hallTypes: ['short', 'curly', 'branching'], seed: `gauntlet-branch-${count}-${s}` });
      checkDungeon(dun, `gauntlet with branches ${count}`);
      const links = new Map();
      for (const c of dun.connections) for (const r of c.rooms) links.set(r, (links.get(r) || 0) + 1);
      for (const c of dun.connections) {
        if (c.rooms.length > 3) fail('layout', `gauntlet ${count}: a hallway serves ${c.rooms.length} rooms`);
        if (c.rooms.length === 3) {
          forks++;
          const side = c.rooms[2];
          if (links.get(side) !== 1) fail('layout', `gauntlet ${count}: a side room is not a dead end`);
          if (side === count - 1) fail('layout', `gauntlet ${count}: the last room is a side room`);
        }
      }
      if (dun.connections.length < count - 1 - dun.connections.filter((c) => c.rooms.length === 3).length) fail('layout', `gauntlet ${count}: rooms are left out of the chain`);
    }
  }
  if (forks === 0) fail('layout', 'gauntlet: Branching on never made a side room');

  // whatever is switched on turns up: every room shape that is on has a room, and every hallway type that is on has a hallway (with
  // rooms and hallways enough for that, and for a gauntlet without spines, which it has none of)
  {
    const lay = ['random', 'cathedral', 'ring', 'spiral', 'gauntlet', 'square', 'long', 'wide'];
    let runs = 0;
    let gaps = 0;
    for (const layout of lay) {
      for (let s = 0; s < 25; s++) {
        const r = new DM.Rng(`turns-up-${layout}${s}`);
        const pick = (all) => {
          const chosen = all.filter(() => r.next() < 0.5);
          return chosen.length > 0 ? chosen : [r.pick(all)];
        };
        const p = { ...base, roomCount: r.int(15, 30), avgRoomSize: 30, layout, connectionType: r.pick(['hall', 'door']), connectionRandomness: r.pick([0, 25]), roomShapes: pick(DM.SHAPE_KINDS), hallTypes: pick(DM.HALL_TYPES).concat(r.pick(DM.HALL_KINDS)).filter((k, i, all) => all.indexOf(k) === i), seed: `turns-up-${layout}${s}` };
        const dun = DM.generateDungeon(p);
        if (dun.warnings.some((w) => /Could only fit/.test(w))) continue;
        runs++;
        for (const k of p.roomShapes) if (!dun.stats.shapeCounts[k]) { gaps++; fail('layout', `${layout}: room shape ${k} is on but no room has it (${p.roomShapes})`); }
        for (const k of p.hallTypes) {
          if (!DM.hallwaysPossible(p) || (layout === 'gauntlet' && k === 'spine')) continue;
          if (!dun.stats.hallTypeCounts[k]) { gaps++; fail('layout', `${layout}: hallway type ${k} is on but none was used (${p.hallTypes}, ${p.connectionType} ${p.connectionRandomness}%)`); }
        }
      }
    }
    console.log(`  every shape and hallway type that is on turns up: ${runs} dungeons, ${gaps} missing`);
  }
  // (a gauntlet with Branching on and mostly doorways: still a hallway forks to a side room)
  for (let s = 0; s < 30; s++) {
    const dun = DM.generateDungeon({ ...base, roomCount: 20, layout: 'gauntlet', hallTypes: ['short', 'branching'], connectionType: 'door', connectionRandomness: 25, roomShapes: ['rect', 'chamfer'], seed: `gauntlet-forks-${s}` });
    if (!dun.connections.some((c) => c.rooms.length === 3)) fail('layout', 'gauntlet with Branching on has no fork');
    if (!dun.stats.shapeCounts.chamfer) fail('layout', 'gauntlet with Chamfered on has no chamfered room');
  }

  // several levels: floors in one box, joined by stairs that are in the same square (a room square, away from doors) on both floors
  {
    const lvBase = { ...base, roomCount: 10 };
    let made = 0;
    for (const [levels, stairs] of [[2, 1], [3, 1], [4, 3], [6, 2], [3, 10]]) {
      for (const layout of ['random', 'gauntlet', 'ring', 'radial', 'cathedral']) {
        for (let s = 0; s < 3; s++) {
          const ctx = `levels ${levels}x${stairs} ${layout} ${s}`;
          const seedText = `lv-${levels}-${stairs}-${layout}-${s}`;
          const dun = DM.generateDungeon({ ...lvBase, layout, levels, levelStairs: stairs, seed: seedText });
          made++;
          if (DM.levelCount(dun) !== levels || dun.floors.length !== levels - 1) fail('levels', `${ctx}: the floors are not all there`);
          const views = [];
          for (let n = 1; n <= levels; n++) views.push(DM.floorView(dun, n));
          // each floor on its own is a dungeon: rooms, hallways, doors; only the first has entrances
          views.forEach((v, n) => {
            if (v.width !== dun.width || v.height !== dun.height) fail('levels', `${ctx}: level ${n + 1} is not in the one box`);
            if (v.rooms.length !== lvBase.roomCount) fail('levels', `${ctx}: level ${n + 1} has ${v.rooms.length} rooms`);
            if ((n === 0) !== (v.entrances.length > 0)) fail('levels', `${ctx}: level ${n + 1} has ${v.entrances.length} entrances`);
            if (v.rooms.some((r) => r.level !== n + 1)) fail('levels', `${ctx}: a room on level ${n + 1} is not marked with its level`);
            checkDungeon({ ...v, params: { ...v.params, entrances: v.entrances.length } }, `${ctx} level ${n + 1}`);
          });
          // every stair: a room square on both floors, at the same place, clear of doors, hallway openings and entrances
          const owner = views.map((v) => {
            const m = new Map();
            for (const r of v.rooms) for (const [x, y] of r.cells) m.set(`${x},${y}`, r.id);
            return m;
          });
          const near = views.map((v) => {
            const set = new Set();
            const add = (x, y) => {
              for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) set.add(`${x + i},${y + j}`);
            };
            for (const c of v.connections) {
              for (const o of c.openings) {
                add(o.x, o.y);
                add(o.x + DX[o.d], o.y + DY[o.d]);
              }
            }
            for (const e of v.entrances) {
              add(e.x, e.y);
              add(e.x + DX[e.d], e.y + DY[e.d]);
            }
            return set;
          });
          const seen = new Set();
          const perPair = {};
          for (const st of dun.stairs) {
            const key = `${st.x},${st.y}`;
            if (st.lower !== st.upper + 1 || st.upper < 1 || st.lower > levels) fail('levels', `${ctx}: stair ${st.letter} joins levels ${st.upper} and ${st.lower}`);
            if (owner[st.upper - 1].get(key) !== st.upperRoom) fail('levels', `${ctx}: stair ${st.letter} is not in room ${st.upperRoom} of level ${st.upper}`);
            if (owner[st.lower - 1].get(key) !== st.lowerRoom) fail('levels', `${ctx}: stair ${st.letter} is not in room ${st.lowerRoom} of level ${st.lower}`);
            if (near[st.upper - 1].has(key) || near[st.lower - 1].has(key)) fail('levels', `${ctx}: stair ${st.letter} is by a door or an entrance`);
            if (seen.has(`${st.upper}:${key}`) || seen.has(`${st.lower}:${key}`)) fail('levels', `${ctx}: two stairs share a square on a level`);
            seen.add(`${st.upper}:${key}`);
            seen.add(`${st.lower}:${key}`);
            perPair[st.upper] = (perPair[st.upper] || 0) + 1;
          }
          if (new Set(dun.stairs.map((st) => st.letter)).size !== dun.stairs.length) fail('levels', `${ctx}: stair letters repeat`);
          for (let n = 1; n < levels; n++) {
            if (!perPair[n]) fail('levels', `${ctx}: no stair between level ${n} and level ${n + 1}`);
            else if (perPair[n] < stairs && !dun.warnings.some((w) => w.includes(`Levels ${n} and ${n + 1} could only get`))) fail('levels', `${ctx}: ${perPair[n]} of ${stairs} stairs between level ${n} and level ${n + 1}, with no warning`);
          }
          // a floor's stairs as the page will draw them
          for (let n = 1; n <= levels; n++) {
            const list = DM.floorStairs(dun, n);
            const down = list.filter((x) => x.dir === 'down').length;
            const up = list.filter((x) => x.dir === 'up').length;
            if (down !== (perPair[n] || 0) || up !== (perPair[n - 1] || 0)) fail('levels', `${ctx}: level ${n} lists ${down} down and ${up} up stairs`);
          }
          // the same seed, the same dungeon; the first floor is the dungeon a single level would be (but in the box)
          if (s === 0) {
            const again = DM.generateDungeon({ ...lvBase, layout, levels, levelStairs: stairs, seed: seedText });
            if (JSON.stringify(again) !== JSON.stringify(dun)) fail('levels', `${ctx}: the same seed gave another dungeon`);
            const alone = DM.generateDungeon({ ...lvBase, layout, seed: seedText });
            const strip = (rooms) => JSON.stringify(rooms.map((r) => ({ ...r, level: undefined, labelCell: undefined })));
            if (strip(alone.rooms) !== strip(dun.rooms)) fail('levels', `${ctx}: level 1 is not the dungeon of one level`);
          }
        }
      }
    }
    console.log(`  levels: ${made} dungeons of 2-6 levels made`);
    // one level is the dungeon as it always was
    const single = DM.generateDungeon({ ...base, seed: 'one-level' });
    if (single.levels !== undefined || single.floors !== undefined || single.stairs !== undefined || DM.levelCount(single) !== 1 || DM.floorView(single, 1) !== single) fail('levels', 'a dungeon of one level has level fields');
    for (const bad of [0, 21, 1.5, 'x']) if (DM.validateParams({ ...base, levels: bad }).ok) fail('levels', `${bad} levels was accepted`);
    for (const bad of [0, 11, 2.5]) if (DM.validateParams({ ...base, levelStairs: bad }).ok) fail('levels', `${bad} stairs was accepted`);
    if (DM.stairLetter(0) !== 'A' || DM.stairLetter(25) !== 'Z' || DM.stairLetter(26) !== 'AA' || DM.stairLetter(27) !== 'AB' || DM.stairLetter(701) !== 'ZZ' || DM.stairLetter(702) !== 'AAA') fail('levels', 'stair letters are not A..Z, AA, ..');
    // twenty floors
    const deep = DM.generateDungeon({ ...base, roomCount: 8, levels: 20, levelStairs: 2, seed: 'deep' });
    if (DM.levelCount(deep) !== 20 || deep.stairs.length < 19) fail('levels', 'twenty levels did not all get stairs');
  }

  // the shapes themselves (layout.js on its own): the start is inside, far away is not, and each is the shape it says
  let n = 0.3;
  const info = { rooms: 12, area: 360, side: 5.5, gap: 2, spacing: 'compact', random: () => (n = (n * 9301 + 0.49297) % 1) };
  if (DM.makeLayout('random', info) !== null) fail('layout', 'random should have no shape');
  for (const name of LAYOUT_NAMES.slice(1)) {
    const lay = DM.makeLayout(name, info);
    if (!lay) {
      fail('layout', `${name} has no shape`);
      continue;
    }
    if (lay.outside(lay.start.x, lay.start.y, 0) !== 0) fail('layout', `${name}: the first room starts outside the shape`);
    if (!(lay.outside(5000, 5000, 3) > 1000)) fail('layout', `${name}: far away is not outside the shape`);
    if (!(lay.tolerance(0) > 0 && lay.tolerance(10) <= lay.tolerance(30) && lay.tolerance(60) === Infinity)) fail('layout', `${name}: tolerance does not open up to anything`);
    if (!(lay.score(lay.start.x, lay.start.y, null, 0) < lay.score(lay.start.x + 400, lay.start.y, null, 0))) fail('layout', `${name}: a far-off place scores better than the start`);
  }
  const ring = DM.makeLayout('ring', info);
  if (!ring.closes || !(ring.outside(0, 0, 0) > 5)) fail('layout', 'a ring should close and have an empty middle');
  const cross = DM.makeLayout('cathedral', info);
  if (cross.outside(0, 0) !== 0 || cross.outside(30, 30) === 0) fail('layout', 'the cross should include its crossing and not its corners');
}

console.log('== hallway scaling');
{
  const cfg = DM.GENERATOR_CONFIG;
  // at the reference room size the hallway settings are exactly the configured ones
  const ref = DM.hallSettings(cfg.hallScaleSize);
  if (ref.scale !== 1 || JSON.stringify(ref.length) !== JSON.stringify(cfg.hallLength) || JSON.stringify(ref.spine) !== JSON.stringify(cfg.spineLength) || JSON.stringify(ref.curly) !== JSON.stringify(cfg.curlySegment)
      || ref.lateral !== cfg.hallLateral || ref.maxPath !== cfg.maxHallPath || ref.margin !== cfg.pathMargin) {
    fail('hall scale', `settings at the reference size differ from the configured ones: ${JSON.stringify(ref)}`);
  }
  // bigger rooms never get shorter hallways; every range stays usable
  let prev = null;
  for (let avg = 1; avg <= 999; avg++) {
    const h = DM.hallSettings(avg);
    const ok = h.length[0] >= 1 && h.length[0] <= h.length[1] && h.spine[0] >= h.length[1] && h.spine[0] < h.spine[1] && h.curly[0] >= 1 && h.curly[0] < h.curly[1] && h.lateral >= 1 && h.maxPath >= 20 && h.margin >= 5;
    if (!ok) fail('hall scale', `unusable hallway settings for avg ${avg}: ${JSON.stringify(h)}`);
    if (prev && (h.length[1] < prev.length[1] || h.spine[1] < prev.spine[1] || h.maxPath < prev.maxPath)) fail('hall scale', `hallway settings shrink between avg ${avg - 1} and ${avg}`);
    prev = h;
  }
  const tinyRooms = DM.hallSettings(3);
  const bigRooms = DM.hallSettings(400);
  if (tinyRooms.length[1] > 3 || tinyRooms.spine[1] > 8) fail('hall scale', `3-square rooms still get long hallways: ${JSON.stringify(tinyRooms)}`);
  if (bigRooms.length[1] < 2 * cfg.hallLength[1]) fail('hall scale', `400-square rooms get short hallways: ${JSON.stringify(bigRooms)}`);
  if (tinyRooms.curly[1] > 3 || bigRooms.curly[1] < 2 * cfg.curlySegment[1]) fail('hall scale', `curly hallways do not scale with room size: ${JSON.stringify([tinyRooms.curly, bigRooms.curly])}`);

  // the dungeons themselves: hallway length per room grows with room size, and tiny rooms are not drowned in hallway
  const perRoom = {};
  const share = {};
  for (const avg of [3, 30, 400]) {
    let hall = 0;
    let room = 0;
    for (let s = 0; s < 12; s++) {
      const dun = DM.generateDungeon({ roomCount: 12, avgRoomSize: avg, sizeVariance: 30, entrances: 2, connectionType: 'hall', connectionRandomness: 0, seed: `hs${avg}-${s}` });
      const roomCells = dun.rooms.reduce((n, r) => n + r.area, 0);
      room += roomCells;
      hall += dun.stats.floorCells - roomCells;
    }
    perRoom[avg] = hall / 12 / 12;
    share[avg] = hall / (hall + room);
  }
  console.log(`  hallway squares per room: ${[3, 30, 400].map((a) => `avg ${a} -> ${perRoom[a].toFixed(1)}`).join(', ')}`);
  console.log(`  hallway share of the floor: ${[3, 30, 400].map((a) => `avg ${a} -> ${(share[a] * 100).toFixed(0)}%`).join(', ')}`);
  if (!(perRoom[3] < perRoom[30] && perRoom[30] < perRoom[400])) fail('hall scale', 'hallway length per room does not grow with room size');
  if (share[3] > 0.45) fail('hall scale', `hallways are ${(share[3] * 100).toFixed(0)}% of the floor with 3-square rooms`);
}

console.log('== entrance spread');
{
  // In a compact dungeon of tiny rooms there are few mid-wall edges; entrances must not bunch up on them.
  const mid = (e) => [e.x + 0.5 + DX[e.d] * 0.5, e.y + 0.5 + DY[e.d] * 0.5];
  for (const entrances of [2, 3]) {
    let tested = 0;
    let bunched = 0;
    for (let s = 0; s < 60; s++) {
      const dun = DM.generateDungeon({ roomCount: 12, avgRoomSize: 3, sizeVariance: 30, entrances, connectionType: s % 2 ? 'hall' : 'door', seed: `spread${entrances}-${s}` });
      const doors = dun.entrances;
      if (doors.length < 2) continue;
      tested++;
      let closest = Infinity;
      for (let i = 0; i < doors.length; i++) {
        for (let j = i + 1; j < doors.length; j++) {
          const a = mid(doors[i]);
          const b = mid(doors[j]);
          closest = Math.min(closest, Math.hypot(a[0] - b[0], a[1] - b[1]));
        }
      }
      if (closest < 3) bunched++;
    }
    console.log(`  ${entrances} entrances, 3-square rooms: ${bunched} of ${tested} dungeons have two entrances within 3 squares`);
    if (bunched > 0) fail('entrance spread', `${bunched}/${tested} dungeons of tiny rooms put two of ${entrances} entrances within 3 squares of each other`);
  }
}

console.log('== page layout');
{
  const fs = require('fs');
  const path = require('path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

  // no id is used twice, and every id the script looks up is on the page
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const dupes = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  if (dupes.length > 0) fail('layout', `ids used twice: ${dupes}`);
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  const used = new Set([...appJs.matchAll(/\$\('([A-Za-z-]+)'\)/g)].map((m) => m[1]));
  for (const f of ['roomCount', 'avgRoomSize', 'minRoomWidth', 'minRoomLength', 'sizeVariance', 'entrances', 'connectionRandomness']) used.add(`err-${f}`).add(f);
  for (const id of used) if (!ids.includes(id)) fail('layout', `app.js looks up #${id}, which is not on the page`);

  // the inputs are split into seven collapsible columns: layout (with room spacing), rooms, hallways (with entrances), encounters, seed / generation / results, then display
  const blades = [...html.matchAll(/<section class="blade" id="blade-([a-z]+)" data-blade="([a-z]+)"/g)];
  if (JSON.stringify(blades.map((m) => m[2])) !== JSON.stringify(['layout', 'rooms', 'hallways', 'encounters', 'treasure', 'export', 'display'])) fail('layout', `columns are [${blades.map((m) => m[2])}]`);
  // on a first visit Encounters, Export and Display start collapsed (the three columns that shape the dungeon are open)
  if (!/let closed = \['rooms', 'encounters', 'treasure', 'export', 'display'\];/.test(appJs)) fail('layout', 'a first visit should start with only Layout and Hallways open');
  for (const [, id, name] of blades) {
    if (id !== name) fail('layout', `column ${name} has id blade-${id}`);
    if (!html.includes(`aria-controls="blade-${name}-body"`) || !html.includes(`id="blade-${name}-body"`)) fail('layout', `the toggle of column ${name} does not control its body`);
  }
  const stageAt = html.indexOf('<main class="stage">');
  const columnOf = (needle) => {
    const at = html.indexOf(needle);
    if (at < 0 || at > stageAt) return null;
    let col = null;
    for (const m of blades) if (m.index < at) col = m[2];
    return col;
  };
  const expected = {
    layout: ['id="building"', 'name="footprint"', 'name="circulation"', 'name="layout"', 'name="spacing"', 'id="levels"', 'id="levelStairs"', 'id="entrances"', 'id="edgeEntrancesOnly"', 'id="seed"'],
    rooms: ['id="roomCount"', 'id="avgRoomSize"', 'id="minRoomWidth"', 'id="minRoomLength"', 'id="sizeVariance"', 'name="roomShape"'],
    hallways: ['name="connectionType"', 'id="connectionRandomness"', 'name="hallType"', 'id="hallWidth"', 'name="hallDoors"'],
    export: ['id="summary"'],
    display: ['name="labelPosition"', 'id="showGrid"', 'id="showLabels"', 'id="hatching"', 'id="caveWalls"', 'id="colorPickers"', 'id="resetColors"'],
  };
  for (const [col, needles] of Object.entries(expected)) {
    for (const needle of needles) if (columnOf(needle) !== col) fail('layout', `${needle} should be in the ${col} column, not ${columnOf(needle)}`);
  }
  // the buttons that build a dungeon sit above the map, beside the level tabs, with Generate Level; Re-generate still submits the form
  {
    // (on the title's line, at its right; the level tabs in the bar under it)
    const bar = html.slice(html.indexOf('<header class="map-head">'), html.indexOf('<div class="map-frame">'));
    if (bar.length < 20 || html.indexOf('<header class="map-head">') < stageAt) fail('layout', 'the build buttons are not beside the title above the map');
    const head = bar.slice(0, bar.indexOf('</header>'));
    const order = ['class="map-title"', 'id="regenLevel"', 'id="generate"', 'id="generateRandom"'].map((x) => head.indexOf(x));
    if (order.some((x, i) => x < 0 || (i > 0 && x < order[i - 1]))) fail('layout', 'the title line should hold the title, then Generate Level, Generate Dungeon and, last, Random Seed');
    if (bar.indexOf('id="levelTabs"') < bar.indexOf('</header>')) fail('layout', 'the level tabs belong in the bar under the title');
    if (!/<button type="submit" form="params" id="generate"/.test(bar)) fail('layout', 'Generate Dungeon must submit the form from outside it');
    if (!/id="regenLevel"[^>]*hidden/.test(bar)) fail('layout', 'Generate Level should start hidden (a single level has nothing to regenerate)');
  }
  // room spacing: a choice of exactly the spacings the generator knows, compact on first, with a hint that gives its real distances
  {
    const spacingSelect = (html.match(/<select id="spacingSelect" name="spacing"[^>]*>([\s\S]*?)<\/select>/) || [])[1];
    if (!spacingSelect) fail('layout', 'room spacing should be a select');
    const radios = [...(spacingSelect || '').matchAll(/<option value="([a-z]+)"([^>]*)>([^<]*)<\/option>/g)];
    if (JSON.stringify(radios.map((m) => m[1])) !== JSON.stringify(DM.SPACINGS)) fail('layout', `the page offers spacings [${radios.map((m) => m[1])}], the generator has [${DM.SPACINGS}]`);
    if (radios.filter((m) => /\sselected/.test(m[2])).map((m) => m[1]).join() !== DM.DEFAULT_SPACING) fail('layout', `the page should start on ${DM.DEFAULT_SPACING} spacing`);
    if (radios.map((m) => m[3]).join() !== 'Compact,Normal,Spread' || !html.includes('<label for="spacingSelect">Room spacing</label>')) fail('layout', 'the spacing choice should read Compact / Normal / Spread under "Room spacing"');
    if (!html.includes('<label for="hallDoorsSelect">Doors</label>') || [...(html.match(/<select id="hallDoorsSelect"[\s\S]*?<\/select>/) || [''])[0].matchAll(/<option value="[a-z]+"[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]).join() !== 'None,Less,More,All') fail('layout', 'the Doors choice should read None / Less / More / All');
    if (/type="radio" id="(spacing|doors)-/.test(html)) fail('layout', 'room spacing and hallway doors are still rows of segments');
    if (!html.includes('id="spacingHint"') || !html.includes('id="err-spacing"')) fail('layout', 'the spacing choice needs a hint and an error line');
    const hints = (appJs.match(/const SPACING_HINTS = \{[\s\S]*?\n  \};/) || [''])[0];
    for (const name of DM.SPACINGS) {
      const { min, max } = DM.SPACING_GAPS[name];
      const line = (hints.match(new RegExp(`${name}: '([^']*)'`)) || [])[1] || '';
      if (min === 0 ? !(/can touch/.test(line) && line.includes(`up to ${max} squares`)) : !(line.includes(`${min}–${max} squares`) && /rooms joined by a door, which touch/.test(line))) fail('layout', `the ${name} hint does not give its distances: "${line}"`);
    }
    // the other two-way choices that are dropdowns too: how rooms join, and what the picture holds on a dungeon of several levels
    for (const [name, id, wanted] of [['connectionType', 'connectionTypeSelect', 'Hallways,Doorways'], ['exportScope', 'exportScopeSelect', 'All levels,This level']]) {
      const sel = (html.match(new RegExp(`<select id="${id}" name="${name}"[^>]*>([\\s\\S]*?)<\\/select>`)) || [])[1];
      if (!sel || [...sel.matchAll(/<option value="[a-z]+"[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]).join() !== wanted) fail('layout', `${name} should be a dropdown of ${wanted}`);
      if (new RegExp(`type="radio"[^>]*name="${name}"`).test(html)) fail('layout', `${name} is still a row of segments`);
      if (!appJs.includes(`$('${id}')`)) fail('layout', `app.js does not use the ${name} dropdown`);
    }
    if (!/id="exportScope" hidden/.test(html)) fail('layout', 'the picture choice should start hidden, for a dungeon of one level');
    if (!/params\.spacing = \$\('spacingSelect'\)\.value/.test(appJs) || !/params\.hallDoors = \$\('hallDoorsSelect'\)\.value/.test(appJs)) fail('layout', 'app.js does not read the spacing and the hallway doors');
    if (!/if \(form\.spacing !== undefined\) setSelect\('spacingSelect', form\.spacing\)/.test(appJs) || !/if \(form\.hallDoors !== undefined\) setSelect\('hallDoorsSelect', form\.hallDoors\)/.test(appJs)) fail('layout', 'opening a link or restoring settings does not set the spacing and the hallway doors');
    if (!/\$\('spacingSelect'\)\.addEventListener\('change', updateSpacingHint\)/.test(appJs) || !/\$\('hallDoorsSelect'\)\.addEventListener\('change', updateDoorsHint\)/.test(appJs)) fail('layout', 'choosing a spacing or hallway doors does not update its hint');
    if (!/showGroupError\('spacing'/.test(appJs)) fail('layout', 'a spacing error would not be shown');
  }
  // overall layout: a choice of exactly the layouts the generator knows, random on first, each with a hint, in the Layout column ahead of Rooms
  {
    // a dropdown (a select), not a row of chips
    const select = (html.match(/<select id="layoutSelect" name="layout"[^>]*>([\s\S]*?)<\/select>/) || [])[1];
    if (!select) fail('layout', 'the overall layout should be a select');
    const radios = [...(select || '').matchAll(/<option value="([a-z]+)"([^>]*)>([^<]*)<\/option>/g)];
    if (JSON.stringify(radios.map((m) => m[1])) !== JSON.stringify(DM.LAYOUTS)) fail('layout', `the page offers layouts [${radios.map((m) => m[1])}], the generator has [${DM.LAYOUTS}]`);
    if (radios.filter((m) => /\sselected/.test(m[2])).map((m) => m[1]).join() !== DM.DEFAULT_LAYOUT) fail('layout', `the page should start on the ${DM.DEFAULT_LAYOUT} layout`);
    for (const m of radios) {
      const name = m[1];
      if (m[3] !== (name === 'mainst' ? 'Main St.' : name[0].toUpperCase() + name.slice(1))) fail('layout', `the ${name} layout is called "${m[3]}"`);
    }
    if (/name="layout" value=|class="chip"[^>]*><input type="radio" name="layout"/.test(html)) fail('layout', 'the overall layout is still a row of chips');
    if (!html.includes('<label for="layoutSelect">Overall layout</label>') || !html.includes('id="layoutHint"') || !html.includes('id="err-layout"')) fail('layout', 'the layout choice needs a label, a hint and an error line');
    const hints = (appJs.match(/const LAYOUT_HINTS = \{[\s\S]*?\n  \};/) || [''])[0];
    for (const name of DM.LAYOUTS) if (!new RegExp(`${name}: '[^']{10,}'`).test(hints)) fail('layout', `the ${name} layout has no hint`);
    if (html.indexOf('name="layout"') > html.indexOf('name="spacing"')) fail('layout', 'the layout choice should come before room spacing');
    if (!/params\.layout = \$\('layoutSelect'\)\.value/.test(appJs)) fail('layout', 'app.js does not read the layout');
    if (!/if \(form\.layout !== undefined\) setSelect\('layoutSelect', form\.layout\)/.test(appJs)) fail('layout', 'opening a link or restoring settings does not set the layout');
    if (!/\$\('layoutSelect'\)\.addEventListener\('change', updateLayoutHint\)/.test(appJs)) fail('layout', 'choosing a layout does not update its hint');
    if (!/showGroupError\('layout'/.test(appJs)) fail('layout', 'a layout error would not be shown');
    if (!/updateLayoutHint\(\);/.test(appJs)) fail('layout', 'the layout hint is never updated');
    // src/layout.js is loaded before the generator, which uses it
    if (!(html.indexOf('src/layout.js') > 0 && html.indexOf('src/layout.js') < html.indexOf('src/generator.js'))) fail('layout', 'the page does not load layout.js before generator.js');
  }
  // the legend is on the map, not in a column, so it stays in view when the columns are collapsed
  const legendAt = html.indexOf('id="legend"');
  if (legendAt < stageAt || stageAt < 0) fail('layout', 'the legend should be inside the map area (<main class="stage">), not in a column');
  if (columnOf('id="legend"') !== null) fail('layout', `the legend is in the ${columnOf('id="legend"')} column`);
  const legendHtml = html.slice(legendAt, html.indexOf('</section>', legendAt));
  for (const sw of ['sw-room', 'sw-hall', 'sw-wall', 'sw-door', 'sw-entrance', 'sw-stairs', 'sw-encounter']) {
    if (!legendHtml.includes(sw)) fail('layout', `the legend has no ${sw} swatch`);
  }
  if (!legendHtml.includes('id="legendToggle"') || !legendHtml.includes('aria-controls="legendList"') || !legendHtml.includes('id="legendList"')) fail('layout', 'the legend has no working fold-away toggle');
  // a blank seed box is filled in with the seed used by Generate Dungeon; the random button always shows its new seed (the page cannot be run here, so this reads the source)
  const submitHandler = (appJs.match(/\$\('params'\)\.addEventListener\('submit',[\s\S]*?\n  \}\);/) || [''])[0];
  if (!/generate\(\{\s*fillSeed:\s*true\s*\}\)/.test(submitHandler)) fail('layout', 'Generate Dungeon (the form submit) should fill a blank seed box');
  // a chip group with nothing on greys out both Generate buttons, with the Encounter Roller's warning mark and wording
  for (const [grp, word] of [['roomShapes', 'room shape'], ['hallTypes', 'hallway type']]) {
    if (!html.includes(`id="need-${grp}" hidden>At least 1 ${word} must be selected.</p>`)) fail('layout', `${grp} needs its "At least 1 ${word} must be selected." note`);
    if (!appJs.includes(`'At least 1 ${word} must be selected.'`)) fail('layout', `the Generate tooltip should say "At least 1 ${word} must be selected."`);
  }
  for (const id of ['generate', 'generateRandom']) if (!new RegExp(`id="${id}"[^>]*><svg class="warn-mark"`).test(html)) fail('layout', `#${id} needs the warning mark`);
  for (const id of ['shapesAll', 'shapesNone', 'hallTypesAll', 'hallTypesNone']) if (!html.includes(`id="${id}"`)) fail('layout', `#${id} link is missing`);
  // the Encounters column works like the roller's Single encounter mode: no Theme, and Difficulty, Habitats and Creature types as chips
  if (/id="encTable"|id="encDifficulty"|id="encEnv"/.test(html)) fail('layout', 'the Encounters column should have no Theme, Difficulty or Environment dropdowns');
  for (const [grp, word] of [['encDiffs', 'difficulty'], ['encEnvs', 'habitat'], ['encTypes', 'creature type']]) {
    if (!html.includes(`id="need-${grp}" hidden>At least 1 ${word} must be selected.</p>`)) fail('layout', `${grp} needs its "At least 1 ${word} must be selected." note`);
  }
  for (const id of ['encDiffAll', 'encDiffNone', 'encEnvAll', 'encEnvNone', 'encTypesAll', 'encTypesNone']) if (!html.includes(`id="${id}"`)) fail('layout', `#${id} link is missing`);
  // Habitats, Creature types and Sources are folded to start; a fold's warning is outside it, so it shows while folded
  for (const id of ['encEnvGroup', 'encTypesGroup', 'encSources']) {
    const fold = (html.match(new RegExp(`<details[^>]*id="${id}"[^>]*>[\\s\\S]*?</details>`)) || [''])[0];
    if (!fold || /^<details[^>]*\sopen/.test(fold)) fail('layout', `#${id} should be a fold that starts closed`);
    if (/need-one|info-tip/.test(fold)) fail('layout', `the warning and tip of #${id} should be outside the fold`);
  }
  if (/The Encounter Roller is loaded|The Loot Generator is loaded/.test(appJs)) fail('layout', 'the Encounters column should not say the roller and Loot Generator are loaded');
  if (/\$\('(shapesAll|hallTypesAll)'\)\.hidden/.test(appJs)) fail('layout', 'the All links stay shown when everything is on');
  if (!/\$\('generateRandom'\)\.addEventListener\('click', \(\) => !missingChoices\(\)\.length && ifEditsDiscarded\(\(\) => generate\(\{ randomSeed: true \}\)\)\)/.test(appJs)) fail('layout', 'Random Seed should ask for a random seed (after the edits warning)');
  if (!/if \(!openLink\(\)\) \{\s*restoreSettings\(\);\s*if \(!restoreDungeon\(\)\) generate\(\);\s*\}/.test(appJs)) fail('layout', 'the first dungeon (page opening) should not fill the seed box, and kept settings and a kept dungeon come after a link');
  if (!/fillSeed && !randomSeed && check\.params\.seed === null/.test(appJs)) fail('layout', 'only a blank seed should be filled in, never one that was typed');
  if (!/if \(randomSeed \|\| \(fillBlankSeed && \$\('seed'\)\.value\.trim\(\) === ''\)\) \$\('seed'\)\.value = dungeon\.seed/.test(appJs)) fail('layout', 'the seed box should get the seed the dungeon was built from (always for the random button, only if blank otherwise)');
  // the name of the app is across the top of the map, not in the columns, and the map sits under it
  const NAME = 'Dungeon Drafter'; // the tools carry no "Duckweed's": only the top bar does
  const titleAt = html.indexOf('<h1');
  if (html.indexOf('<h1', titleAt + 1) !== -1) fail('layout', 'the page has more than one <h1>');
  if (titleAt < stageAt || stageAt < 0) fail('layout', 'the title should be inside the map area (<main class="stage">), not in a column');
  if (!new RegExp(`<h1 class="map-title">${NAME}</h1>`).test(html)) fail('layout', `the title should read "${NAME}"`);
  if (!(titleAt < html.indexOf('id="map"'))) fail('layout', 'the title should come before the map');
  if (html.includes('<title>') && !html.includes(`<title>${NAME}</title>`)) fail('layout', `the browser tab should read "${NAME}"`);
  if (/Dungeon Maker/.test(html)) fail('layout', 'the old name "Dungeon Maker" is still on the page');
  if (html.includes('class="app-title"') || html.includes('class="sub"')) fail('layout', 'the old header (title and subtitle) is still in the column panel');
  // the map (with its buttons and legend) fills what is left under the title, so the title never covers the dungeon
  const mapAreaAt = html.indexOf('class="map-area"');
  for (const needle of ['id="map"', 'class="canvas-hint"']) {
    if (!(html.indexOf(needle) > mapAreaAt && mapAreaAt > titleAt)) fail('layout', `${needle} should be inside the map area, under the title`);
  }
  // the buttons are above the framed map and the legend below it (on a computer they lie over its corners, on a phone they are beside it, not on it)
  {
    const stackAt = html.indexOf('class="map-stack"');
    const frameAt = html.indexOf('<div class="map-frame">');
    const toolbarAt = html.indexOf('<div class="toolbar">');
    const legendAt2 = html.indexOf('id="legend"');
    const frameEnd = html.indexOf('</div></div>', frameAt);
    if (!(titleAt < stackAt && stackAt < toolbarAt && toolbarAt < frameAt && frameEnd < legendAt2 && legendAt2 < html.indexOf('class="canvas-hint"'))) fail('layout', 'the buttons should come before the framed map, and the legend after it, all inside the map stack under the title');
    const scss = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
    const hasCss = (re) => re.test(scss.replace(/\/\*[^]*?\*\//g, ''));
    if (!hasCss(/\.toolbar \{[^}]*position:\s*absolute/) || !hasCss(/\.legend \{[^}]*position:\s*absolute/)) fail('layout', 'on a computer the buttons and legend should lie over the map');
    const phone = (scss.replace(/\/\*[^]*?\*\//g, '').match(/@media \(max-width: 760px\) \{([^]*?)\n\}\n/) || [])[1] || '';
    if (!/\.toolbar \{[^}]*position:\s*static/.test(phone) || !/\.legend \{[^}]*position:\s*static/.test(phone)) fail('layout', 'on a phone the buttons and legend should be above and below the map, not over it');
    if (!/\.map-frame \{[^}]*height:\s*60vh/.test(phone)) fail('layout', 'on a phone the map is a small picture, 60% of the screen high');
    if (!/\.toolbar-row, \.edit-tools \{[^}]*flex-flow:\s*row wrap/.test(phone)) fail('layout', 'on a phone the buttons above the map are a wrapping row');
    if (!/showing-all', all\)/.test(appJs) || !/mapStack/.test(appJs)) fail('layout', 'the All view should hide the buttons and legend, which are around the map');
  }
  const stageCss = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
  if (!/\.stage\s*\{[^}]*flex-direction:\s*column/.test(stageCss) || !/\.map-area\s*\{[^}]*position:\s*relative/.test(stageCss)) fail('layout', 'styles.css does not stack the title above the map area');
  if (!/@media print[\s\S]*\.map-title/.test(stageCss)) fail('layout', 'the title is not hidden when printing (the printed page is the picture alone)');
  // one form wraps all four columns, so Enter in any field generates
  const formAt = html.indexOf('<form id="params"');
  if (formAt < 0 || blades.some((m) => m.index < formAt) || html.indexOf('</form>') < blades[blades.length - 1].index) fail('layout', 'the seven columns are not all inside the one form');
  console.log('  done');
}

console.log('== helper text as tooltips');
{
  const fs = require('fs');
  const path = require('path');
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const html = read('index.html');
  const css = read('styles.css').replace(/\/\*[^]*?\*\//g, '');
  const app = read('src', 'app.js');
  const shared = read('aeldara.css').replace(/\/\*[^]*?\*\//g, '');
  const sharedJs = read('aeldara.js');
  // every helper text in the columns is a tip that shows only from its inset "i" (shared by the three tools: aeldara.css/js)
  const form = html.slice(html.indexOf('<form id="params"'), html.indexOf('</form>'));
  const hints = [...form.matchAll(/<p class="hint"([^>]*)>/g)].map((m) => m[1]);
  if (hints.length !== 1 || !/id="exportStatus"/.test(hints[0])) fail('tips', `helper text left as a line in the columns: ${JSON.stringify(hints)}`);
  if (/class="tip[ "]/.test(html) || /\.tip\b/.test(css)) fail('tips', 'the old hover-the-field tips should be gone');
  const tips = [...form.matchAll(/<(?:p|span|div) class="info-tip"([^>]*)>/g)].map((m) => m[1]);
  if (tips.length < 25) fail('tips', `only ${tips.length} tips in the columns`);
  for (const attrs of tips) {
    const id = (/id="([^"]+)"/.exec(attrs) || [])[1];
    if (!id || !/role="tooltip"/.test(attrs)) { fail('tips', `a tip needs an id and role="tooltip": ${attrs}`); continue; }
    if (!new RegExp(`aria-describedby="[^"]*\\b${id}\\b[^"]*"`).test(form)) fail('tips', `nothing points to the tip #${id} (aria-describedby)`);
    if (!new RegExp(`<button type="button" class="info" aria-controls="${id}" aria-expanded="false" aria-label="About [^"]+">i</button>`).test(form)) fail('tips', `the tip #${id} has no "i"`);
  }
  // a dropdown's "i" sits inside its box, and its tip follows the value
  for (const id of ['layoutSelect', 'spacingSelect', 'hallDoorsSelect', 'doubleDoorsSelect', 'connectionTypeSelect', 'footprintSelect', 'circulationSelect', 'exportScopeSelect']) {
    if (!new RegExp(`<span class="info-box"><select id="${id}"[^]*?</select><button type="button" class="info"`).test(form)) fail('tips', `#${id} needs its "i" inside the box`);
  }
  // Label position and Hallway types: one "i" for the group, the choices' own text folded into it
  if (/tip-labels-/.test(html) || !/id="labelPositionHint"><b>Inside:<\/b>[^<]+<b>Outside:<\/b>/.test(html)) fail('tips', 'Label position should have one tip for both choices');
  if (/<label class="chip" title=/.test(html) || (html.match(/<li><b>(Short Straight|Long Straight|Curly|Branching):<\/b>/g) || []).length !== 4) fail('tips', 'the hallway type descriptions belong in the group tip');
  // the shared look and behavior: a small inset box, out of the layout until open, one at a time; hover (mouse only), keyboard
  // focus, a click or tap keeps it, Esc and a click elsewhere close it, and a click on it does nothing else
  if (!/button\.info \{[^}]*width:\s*16px[^}]*height:\s*16px/.test(shared) || !/button\.info::before \{[^}]*inset:\s*-12px/.test(shared)) fail('tips', 'the "i" should be a 16px box with a finger-sized target');
  if (!/\.info-tip \{[^}]*position:\s*fixed[^}]*display:\s*none/.test(shared) || !/\.info-tip\.open \{ display: block; \}/.test(shared)) fail('tips', 'a tip should be out of the layout until it opens');
  if (!/e\.pointerType === 'mouse'/.test(sharedJs) || !/matches\(':focus-visible'\)/.test(sharedJs) || !/e\.key === 'Escape'/.test(sharedJs) || !/e\.preventDefault\(\);\s*e\.stopPropagation\(\);/.test(sharedJs)) fail('tips', 'aeldara.js should open tips on hover, keyboard focus and tap, close them on Esc, and keep a click on the "i" to itself');
  if (/function placeTips\(field\)/.test(app)) fail('tips', 'app.js should leave tips to aeldara.js');
  if (/function updateLabelPosition\(\) \{[^}]*textContent/.test(app)) fail('tips', 'the label position choice should only change the map');
  console.log('  done');
}

console.log('== keeping the edited dungeon between visits');
{
  const fs = require('fs');
  const path = require('path');
  // the text kept on the device: a dungeon (one level and several) goes in and comes out the same, and nonsense is turned away
  for (const [name, params] of [['one level', { seed: 'keep-1', roomCount: 9 }], ['three levels', { seed: 'keep-3', roomCount: 6, levels: 3 }]]) {
    const dun = DM.generateDungeon({ avgRoomSize: 25, sizeVariance: 30, entrances: 2, connectionType: 'door', ...params });
    const asBuilt = DM.editState(dun);
    const floors = asBuilt.split('||').slice(0, DM.levelCount(dun));
    DM.current = dun;
    const kept = DM.decodeKept(DM.encodeKept({ dungeon: dun, asBuilt, floors, builtMs: 12.5 }));
    if (!kept) { fail('keep', `${name}: what was kept could not be read back`); continue; }
    if (JSON.stringify(kept.dungeon) !== JSON.stringify(dun) || kept.asBuilt !== asBuilt || JSON.stringify(kept.floors) !== JSON.stringify(floors) || kept.builtMs !== 12.5) fail('keep', `${name}: the dungeon kept is not the dungeon that came back`);
    // an edit made to the copy shows as an edit against what was built: the page knows the dungeon has been changed
    const room = DM.allRooms(kept.dungeon)[0];
    room.name = 'The Vault';
    if (DM.editState(kept.dungeon) === kept.asBuilt) fail('keep', `${name}: a room named after coming back is not seen as an edit`);
    const again = DM.decodeKept(DM.encodeKept({ dungeon: kept.dungeon, asBuilt: kept.asBuilt, floors: kept.floors, builtMs: 0 }));
    if (!again || DM.allRooms(again.dungeon)[0].name !== 'The Vault') fail('keep', `${name}: a name did not survive being kept again`);
  }
  const good = DM.generateDungeon({ seed: 'keep-x', roomCount: 5, avgRoomSize: 25, sizeVariance: 30, entrances: 1, connectionType: 'door' });
  const text = DM.encodeKept({ dungeon: good, asBuilt: DM.editState(good), floors: [DM.editState(good)], builtMs: 3 });
  const bad = (t, why) => { if (DM.decodeKept(t) !== null) fail('keep', `kept text accepted: ${why}`); };
  bad(null, 'null'); bad(undefined, 'undefined'); bad('', 'empty'); bad('{', 'half a file'); bad('[]', 'an array'); bad('null', 'the word null'); bad('{"v":1}', 'no dungeon');
  bad(JSON.stringify({ ...JSON.parse(text), v: 2 }), 'another version');
  bad(JSON.stringify({ ...JSON.parse(text), asBuilt: 5 }), 'a number for the as-built record');
  bad(JSON.stringify({ ...JSON.parse(text), floors: 'x' }), 'floors that are not a list');
  bad(JSON.stringify({ ...JSON.parse(text), dungeon: { ...good, rooms: 'many' } }), 'rooms that are not a list');
  bad(JSON.stringify({ ...JSON.parse(text), dungeon: { ...good, width: 'wide' } }), 'a width that is not a number');
  bad(JSON.stringify({ ...JSON.parse(text), dungeon: { ...good, levels: 3 } }), 'three levels without their floors');
  const noMs = DM.decodeKept(JSON.stringify({ ...JSON.parse(text), builtMs: 'slow' }));
  if (!noMs || noMs.builtMs !== 0) fail('keep', 'a build time that is not a number should read as 0');

  // the page: kept after each change (steps, undo and redo, typing a name), brought back when it opens, gone when a new dungeon is built
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  const fn = (name) => (app.match(new RegExp(`function ${name}\\([^)]*\\) \\{[^]*?\\n  \\}\\n`)) || [''])[0];
  if (!/const KEPT_KEY = 'dungeonMaker\.dungeon'/.test(app)) fail('keep', 'the kept dungeon needs its own storage key');
  if (['dungeonMaker.settings', 'dungeonMaker.collapsedColumns'].some((k) => app.includes(`KEPT_KEY = '${k}'`))) fail('keep', 'the kept dungeon shares a storage key');
  const save = fn('saveDungeon');
  if (!/worthKeeping\(\)/.test(save) || !/const worthKeeping = \(\) => editsMade\(\) \|\|/.test(app) || !/localStorage\.setItem\(KEPT_KEY, DM\.encodeKept\(/.test(save) || !/forgetDungeon\(\)/.test(save) || !/catch/.test(save) || !/could not be kept/.test(save)) fail('keep', 'saveDungeon must keep only a changed or named dungeon, drop it otherwise, and say so if storage fails');
  for (const where of ['recordEdit', 'showHistoryStep']) if (!/saveDungeon\(\);/.test(fn(where))) fail('keep', `${where} does not keep the dungeon after a change`);
  if (!/room\.name = name;[^]*?saveDungeon\(\);/.test(app)) fail('keep', 'a name being typed is not kept until the box is left');
  const restore = fn('restoreDungeon');
  if (!/DM\.decodeKept\(text\)/.test(restore) || !/editsAsBuilt = kept\.asBuilt/.test(restore) || !/floorsAsBuilt = kept\.floors/.test(restore) || !/editHistory\.clear\(\)/.test(restore) || !/forgetDungeon\(\)/.test(restore) || !/catch \(err\)/.test(restore)) fail('keep', 'restoreDungeon must read the text safely, bring back the as-built record, and drop a dungeon it cannot show');
  if (!/if \(!firstBuild\) saveDungeon\(\)/.test(app) || !/const firstBuild = startingUp/.test(app)) fail('keep', 'a new dungeon built by the user must drop the kept one (but not the build made while the page opens)');
  if (!/\$\('params'\)\.addEventListener\('submit'[^]*?ifEditsDiscarded/.test(app)) fail('keep', 'building a new dungeon still has to ask before losing edits');
  console.log('  done');
}

console.log('== brand style (Duckweed’s Aeldara)');
{
  const fs = require('fs');
  const path = require('path');
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  // the house style is in aeldara.css (shared by the three tools), the page's own rules in styles.css
  const css = read('aeldara.css') + '\n' + read('styles.css');
  const html = read('index.html');
  const appJs = read('src', 'app.js');
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

  // two themes of custom properties: Parchment on :root (the default), Dark under [data-theme="dark"]
  const parchmentBlock = noComments.match(/:root,\s*\[data-theme='parchment'\]\s*\{[^}]*\}/);
  const darkBlock = noComments.match(/\[data-theme='dark'\]\s*\{[^}]*\}/);
  if (!parchmentBlock || !darkBlock) fail('brand', 'styles.css needs a Parchment block on :root and a [data-theme="dark"] block');
  const prop = (block, name) => ((block[0].match(new RegExp(`--${name}:\\s*([^;]+);`)) || [])[1] || '').trim().toLowerCase();
  const PARCHMENT = { paper: '#f4ecd9', ink: '#2a211b', wine: '#6b1f1a', gold: '#b0843a', tint: '#e9dcbf', tint2: '#efe4cb', muted: '#5b4a3a', 'write-in': '#a89276', heading: '#6b1f1a', fill: '#6b1f1a', 'on-fill': '#f4ecd9' };
  // Lamplight: leather and gilt (gilt headings, deep wine fills with bone text, gold lines)
  const DARK = { paper: '#1a1614', stock: '#171412', ink: '#ede2c9', wine: '#b8904a', gold: '#b8904a', tint: '#231e1a', tint2: '#2b2520', muted: '#b9a78c', heading: '#d7b26c', 'write-in': '#7d6a55', fill: '#7d2a22', 'on-fill': '#f3e6cc' };
  for (const [name, want] of Object.entries(PARCHMENT)) if (parchmentBlock && prop(parchmentBlock, name) !== want) fail('brand', `Parchment --${name} is "${prop(parchmentBlock, name)}", the brand has ${want}`);
  for (const [name, want] of Object.entries(DARK)) if (darkBlock && prop(darkBlock, name) !== want) fail('brand', `Dark --${name} is "${prop(darkBlock, name)}", the brand has ${want}`);
  if (parchmentBlock && prop(parchmentBlock, 'stock') !== PARCHMENT.paper) fail('brand', 'the Parchment page ground should be paper');
  // every color is a custom property: none is written out anywhere else (the map's own swatches take --c-* from the map, and only fall back to custom properties)
  const outside = noComments.replace(parchmentBlock ? parchmentBlock[0] : '', '').replace(darkBlock ? darkBlock[0] : '', '');
  const literal = outside.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g) || [];
  if (literal.length > 0) fail('brand', `styles.css writes colors outside the two themes: ${literal}`);
  // the page starts in Parchment, and the sheet and the ground are two different colors in Dark only
  if (!/\[data-theme='dark'\][\s\S]*color-scheme:\s*dark/.test(noComments)) fail('brand', 'the Dark theme should switch the browser controls to dark too');

  // rules of the house: square corners, no all caps, no drop shadows
  for (const m of noComments.matchAll(/border-radius:\s*([^;]+);/g)) if (m[1].trim() !== '0') fail('brand', `a corner is rounded: border-radius ${m[1].trim()}`);
  if (!/\*,\s*\*::before,\s*\*::after\s*\{\s*border-radius:\s*0;/.test(noComments)) fail('brand', 'every corner should be square, whatever is added later: styles.css needs a rule that sets border-radius: 0 on everything');
  if (/text-transform:\s*uppercase/.test(noComments) || /font-variant(-caps)?:\s*all-/.test(noComments)) fail('brand', 'nothing is set in all caps: use small caps');
  for (const m of noComments.matchAll(/box-shadow:\s*([^;]+);/g)) if (!/^inset\b/.test(m[1].trim())) fail('brand', `a drop shadow: box-shadow ${m[1].trim()}`);
  if (/drop-shadow\(/.test(noComments)) fail('brand', 'no drop shadows');

  // the type: engraved small caps for the title, headings and the main buttons, Fell italic for hints, Crimson for the rest.
  // The fonts are files in fonts/ (nothing is fetched from another site), each with its license beside it
  if (/fonts\.(googleapis|gstatic)\.com/.test(html) || /fonts\.(googleapis|gstatic)\.com/.test(css)) fail('brand', 'the fonts should come from fonts/, not from Google');
  const faceRules = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
  for (const [family, style] of [['Crimson Pro', 'normal'], ['Crimson Pro', 'italic'], ['IM Fell English', 'normal'], ['IM Fell English', 'italic'], ['IM Fell English SC', 'normal']]) {
    const f = faceRules.find((r) => r.includes(`font-family: '${family}'`) && new RegExp(`font-style:\\s*${style}`).test(r));
    if (!f) { fail('brand', `no @font-face for ${family} ${style}`); continue; }
    if (!/font-display:\s*swap/.test(f)) fail('brand', `${family} ${style} should swap in, so the page is readable before it arrives`);
    const file = (/url\('fonts\/([^']+)'\)/.exec(f) || [])[1];
    if (!file || !fs.existsSync(path.join(__dirname, '..', 'fonts', file))) fail('brand', `${family} ${style}: the font file is missing (${file})`);
  }
  for (const lic of ['OFL-crimsonpro.txt', 'OFL-imfellenglish.txt', 'OFL-imfellenglishsc.txt']) if (!fs.existsSync(path.join(__dirname, '..', 'fonts', lic))) fail('brand', `fonts/${lic} (the font's license) is missing`);
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = (selector) => ((noComments.match(new RegExp(`(?:^|\\})\\s*${escapeRe(selector)}\\s*\\{([^}]*)\\}`)) || [])[1] || '').replace(/\s+/g, ' ');
  for (const [name, want] of [['--font-display', "'IM Fell English SC'"], ['--font-fell', "'IM Fell English'"], ['--font-text', "'Crimson Pro'"]]) {
    if (!new RegExp(`${name}:\\s*${escapeRe(want)},\\s*Georgia, serif`).test(noComments)) fail('brand', `${name} should be ${want} with Georgia and serif behind it`);
  }
  for (const sel of ['.map-title', '.blade-toggle', '.colors h3, .export h3, .settings h3', '#generate, #generateRandom', '.toolbar button', '.dialog-buttons button']) {
    if (!/font-family:\s*var\(--font-display\)/.test(rule(sel))) fail('brand', `${sel} should be set in the display face (IM Fell English SC)`);
  }
  for (const sel of ['.canvas-hint']) if (!/font-family:\s*var\(--font-fell\)/.test(rule(sel)) || !/font-style:\s*italic/.test(rule(sel))) fail('brand', `${sel} should be IM Fell English italic`);
  if (!/font-family:\s*var\(--font-text\)/.test(noComments.match(/html,\s*body\s*\{[^}]*\}/)[0])) fail('brand', 'everything else should be Crimson Pro');

  // rules and frames: a 2pt gold rule under the title, a 1pt one under headings, a double gold frame (1.5pt, 0.5pt, 5pt apart) round the map
  const token = (name) => ((noComments.match(new RegExp(`--${name}:\\s*([^;]+);`)) || [])[1] || '').trim();
  for (const [name, want] of [['stroke-chapter', '2pt'], ['stroke-section', '1pt'], ['stroke-frame-outer', '1.5pt'], ['stroke-frame-inner', '0.5pt'], ['space-frame-inset', '5pt'], ['tap', '44px']]) {
    if (token(name) !== want) fail('brand', `--${name} is "${token(name)}", the brand has ${want}`);
  }
  if (!/border-bottom:\s*var\(--stroke-chapter\) solid var\(--gold\)/.test(rule('.map-head'))) fail('brand', 'the title needs a 2pt gold rule under it');
  if (!/border-bottom:\s*var\(--stroke-section\) solid var\(--gold\)/.test(rule('.panel .blade-head'))) fail('brand', 'a panel heading needs a 1pt gold rule under it');
  if (!/border-bottom:\s*var\(--stroke-section\) solid var\(--gold\)/.test(rule('.colors h3, .export h3, .settings h3'))) fail('brand', 'a section heading needs a 1pt gold rule under it');
  if (!/border:\s*var\(--stroke-frame-outer\) solid var\(--gold\)/.test(rule('.map-frame')) || !/padding:\s*var\(--space-frame-inset\)/.test(rule('.map-frame'))) fail('brand', 'the map needs a 1.5pt gold outer frame, with the inner one 5pt in');
  if (!/border:\s*var\(--stroke-frame-inner\) solid var\(--gold\)/.test(rule('.map-frame-inner'))) fail('brand', 'the map needs a 0.5pt gold inner frame');
  if (!/<div class="map-frame"><div class="map-frame-inner">\s*<div class="map-area">\s*<canvas id="map"/.test(html)) fail('brand', 'the map canvas should sit inside the double frame');
  if (!/<header class="map-head">\s*<div class="map-head-name">\s*<h1 class="map-title">/.test(html)) fail('brand', 'the title should sit in the header that carries the 2pt rule');

  // selections are wine: the segment chosen and Random Seed are filled, Generate Dungeon is filled gold, chips on show a gold diamond, swatches are square with a gold outline on the one chosen
  if (!/background:\s*var\(--fill\)/.test(rule('.seg-options input:checked + label'))) fail('brand', 'the segment chosen should be filled wine');
  if (!/background:\s*var\(--fill\)/.test(rule('#generateRandom')) || !/color:\s*var\(--on-fill\)/.test(rule('#generateRandom'))) fail('brand', 'Random Seed should be filled wine (rose-wine with dark text in Dark)');
  if (!/background:\s*var\(--gold\)/.test(rule('#generate')) || !/color:\s*var\(--on-gold\)/.test(rule('#generate'))) fail('brand', 'Generate Dungeon should be filled gold with dark text');
  if (!/content:\s*'\\25C6'/.test(rule('.chip-body::before'))) fail('brand', 'a chip should carry a diamond');
  if (!/color:\s*var\(--gold\)/.test(rule('.chip input:checked + .chip-body::before'))) fail('brand', 'the diamond on a chip that is on should be gold');
  if (!/outline:\s*var\(--stroke-frame-outer\) solid var\(--gold\)|outline:\s*1\.5pt solid var\(--gold\)/.test(noComments.match(/\.swatch input:checked \+ \.dot,\s*\.swatch\.custom\.active \.dot\s*\{[^}]*\}/)[0])) fail('brand', 'the swatch chosen should have a gold outline');
  if (/\.swatch[^{]*\.dot\s*\{[^}]*border-radius:\s*(?!0)/.test(noComments)) fail('brand', 'swatches should be square');
  if (/conic-gradient/.test(noComments)) fail('brand', 'wine and gold are the only accents: no rainbow picker swatch');

  // everything pressed or typed in is at least 44px tall
  if (!/height:\s*var\(--tap\)/.test(rule("input[type='number'], input[type='text']"))) fail('brand', 'inputs should be at least 44px tall');
  // the dropdown is an input's box, square, with a wine arrow and no shadow
  if (!/height:\s*var\(--tap\)/.test(rule('select')) || !/border:\s*1px solid var\(--write-in\)/.test(rule('select')) || !/border-radius:\s*0/.test(rule('select'))) fail('brand', 'a dropdown should be 44px tall with an input\'s square outline');
  if (!/appearance:\s*none/.test(rule('select')) || !/var\(--wine\)/.test(rule('select')) || /box-shadow:\s*(?!inset)/.test(rule('select'))) fail('brand', 'a dropdown should draw its own wine arrow, with no shadow');
  for (const sel of ['.seg-options label', '.chip-body', '.link-btn', '#generate, #generateRandom', '.export-buttons button', '.legend-toggle', '.dialog-buttons button', '.color-field .swatch', '.toggle-field label.switch']) {
    if (!/(min-)?height:\s*var\(--tap\)/.test(rule(sel))) fail('brand', `${sel} should be at least 44px tall`);
  }
  if (!/min-height:\s*var\(--tap\)/.test(rule('.blade-toggle')) && !/min-height:\s*(5\d|[6-9]\d)px/.test(rule('.blade-toggle'))) fail('brand', 'a column heading should be at least 44px tall');
  // the map's buttons are smaller with a mouse (34px), and keep the full tap size where there is a finger (touch screens, phones)
  if (!/height:\s*var\(--tool\)/.test(rule('.toolbar button'))) fail('brand', 'the buttons on the map should be sized by --tool');
  if (!/\.toolbar \{[^}]*--tool:\s*34px/.test(noComments)) fail('brand', 'the map buttons should be 34px tall with a mouse');
  if (!/@media \(pointer: coarse\), \(max-width: 760px\) \{ \.toolbar \{ --tool: var\(--tap\); \} \}/.test(noComments)) fail('brand', 'the map buttons should be at least 44px tall on touch screens and phones');
  // zoom and fit buttons: only on a touch screen (a mouse has the wheel, a double-click and the F key)
  if (!/\.toolbar #zoomIn, \.toolbar #zoomOut, \.toolbar #fit \{ display: none; \}/.test(noComments) || !/@media \(pointer: coarse\) \{ \.toolbar #zoomIn, \.toolbar #zoomOut, \.toolbar #fit \{ display: block; \} \}/.test(noComments)) fail('brand', 'the +, - and Fit buttons should show only on a touch screen');
  if (!/key === 'f'\) \{\s*renderer\.fit\(\)/.test(appJs)) fail('brand', 'the F key should fit the map (there is no Fit button with a mouse)');

  // print: the picture alone, and its page is light whatever the page theme is
  const printCss = css.slice(css.indexOf('@media print'));
  for (const hidden of ['.map-head', '.map-frame']) if (!printCss.includes(hidden)) fail('brand', `the print layout does not hide ${hidden}`);
  if (!printCss.includes('body > :not(.app), .stage > :not(#printPages, #printDetails) { display: none !important; }')) fail('brand', 'the print layout should hide all but the pictures (the copied-link card printed once, and an empty box pushed the map onto a second page)');
  if (/\dvh/.test(printCss.slice(0, printCss.indexOf('\n}')).replace(/\/\*[^]*?\*\//g, ''))) fail('brand', 'the print layout should not use vh: in Firefox it is not the height of the page, and long maps ran onto a second one');
  if (!/:root\s*\{\s*color-scheme:\s*light/.test(printCss)) fail('brand', 'the printout should be light even when the page is Dark');

  // the theme: Parchment or Lamplight, chosen in the top bar shared by the three tools (aeldara.js), set before the page
  // is drawn, and kept apart from the other settings
  const headHtml = html.slice(0, html.indexOf('</head>'));
  const at = (s) => headHtml.indexOf(s);
  if (at('aeldara.css') < 0 || at('aeldara.css') > at('styles.css')) fail('brand', 'aeldara.css should be linked in the <head>, before styles.css');
  if (at('aeldara.js') < 0 || at('src/theme.js') < at('aeldara.js') || at('aeldara.js') < at('styles.css')) fail('brand', 'aeldara.js, then theme.js, should be in the <head> after the stylesheets, so the page never flashes the wrong theme');
  const bar = (html.match(/<header class="suite-bar">[\s\S]*?<\/header>/) || [''])[0];
  if (!bar.includes("Duckweed's D&amp;D Tools")) fail('brand', "the top bar should carry the house name, Duckweed's D&D Tools");
  const tools = [...bar.matchAll(/<a data-tool="(\w+)"[^>]*>([^<]+)<\/a>/g)].map((m) => `${m[1]}:${m[2]}`);
  if (tools.join() !== 'drafter:Dungeon Drafter,roller:Encounter Roller,loot:Loot Generator,puzzle:Puzzle Maker (WIP),town:Town Builder,map:Map Maker (WIP),trap:Trap Generator,crit:Critical Tables') fail('brand', `the top bar links ${tools}`);
  if (!/<a data-tool="drafter"[^>]*aria-current="page"/.test(bar)) fail('brand', 'the top bar should mark Dungeon Drafter as the page you are on');
  const choices = [...bar.matchAll(/<button type="button" data-theme-choice="(\w+)"[^>]*>([^<]+)<\/button>/g)].map((m) => `${m[1]}:${m[2]}`);
  if (choices.join() !== 'parchment:Parchment,dark:Lamplight') fail('brand', `the top bar offers themes ${choices}`);
  if (/name="theme"/.test(html)) fail('brand', 'the theme is chosen in the top bar now, not in the Display column');
  if (/Duckweed.s (Dungeon Drafter|Encounter Roller|Loot Generator)/.test(html + appJs)) fail('brand', 'the tools are named without "Duckweed\'s": only the top bar carries it');
  const resetAt = appJs.indexOf("$('resetSettings').addEventListener");
  if (/theme/i.test(appJs.slice(resetAt, appJs.indexOf('\n  );', resetAt)))) fail('brand', 'Reset all should leave the theme alone, like the collapsed columns');
  const settingsFn = (appJs.match(/function settingsText\(\) \{[\s\S]*?\n  \}/) || [''])[0];
  if (!settingsFn || /theme/i.test(settingsFn) || /theme/i.test(read('src', 'share.js'))) fail('brand', 'the theme belongs to the viewer: it must not be in the kept settings or a share link');
  if (read('mcp', 'lib', 'dm.js').includes("'theme'")) fail('brand', 'theme.js is for the page; the MCP server should not load it');
  // the map follows the theme while its colors are a theme's ready-made set
  if (!/document\.addEventListener\('aeldara:theme', \(e\) => followTheme\(e\.detail\.theme\)\)/.test(appJs)) fail('brand', 'the map should follow a change of theme');
  if (JSON.stringify(DM.themeColors('parchment')) !== JSON.stringify(DM.defaultColors())) fail('brand', 'Parchment should draw the map in the usual colors');
  const night = DM.themeColors('dark');
  if (night.background !== '#1a1614' || night.rooms !== '#3d2d22' || night.hallways !== '#30261f' || night.lines !== '#efe4cb') fail('brand', `Lamplight's map is ${JSON.stringify(night)}`);
  for (const [id, hex] of Object.entries(night)) if (!DM.COLOR_CATEGORIES.find((c) => c.id === id).presets.some((p) => p.hex === hex)) fail('brand', `Lamplight's ${id} ${hex} is not one of the ready-made swatches`);
  if (!DM.isThemeColors(night, 'dark') || DM.isThemeColors({ ...night, doors: '#123456' }, 'dark') || DM.isThemeColors(night, 'parchment')) fail('brand', 'isThemeColors should match a set exactly');

  // aeldara.js itself (a stand-in for the page's document and storage)
  {
    const had = { document: globalThis.document, localStorage: globalThis.localStorage, CustomEvent: globalThis.CustomEvent };
    delete globalThis.document;
    delete globalThis.localStorage;
    require('../aeldara.js'); // with no page, loading it changes nothing
    require('../src/theme.js');
    const store = new Map();
    const attrs = {};
    const events = [];
    globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init.detail; } };
    globalThis.document = {
      documentElement: { setAttribute: (k, v) => (attrs[k] = v), getAttribute: (k) => (k in attrs ? attrs[k] : null) },
      querySelectorAll: () => [],
      dispatchEvent: (e) => events.push(e),
    };
    globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
    if (JSON.stringify(DM.THEMES) !== JSON.stringify(['parchment', 'dark']) || DM.DEFAULT_THEME !== 'parchment') fail('brand', `themes are [${DM.THEMES}], default ${DM.DEFAULT_THEME}`);
    if (DM.savedTheme() !== 'parchment') fail('brand', 'with nothing kept, the page should be Parchment');
    if (DM.applyTheme('dark') !== 'dark' || attrs['data-theme'] !== 'dark') fail('brand', 'applying Lamplight should set data-theme="dark" on <html>');
    if (events.length !== 1 || events[0].type !== 'aeldara:theme' || events[0].detail.theme !== 'dark') fail('brand', 'a change of theme should be told to the page');
    DM.applyTheme('dark');
    if (events.length !== 1) fail('brand', 'applying the theme already shown is not a change');
    if (DM.applyTheme('sepia') !== 'parchment' || attrs['data-theme'] !== 'parchment') fail('brand', 'an unknown theme should fall back to Parchment');
    store.set('dungeonMaker.theme', 'dark');
    if (DM.savedTheme() !== 'dark') fail('brand', 'a theme kept before the tools shared one should still count');
    store.delete('dungeonMaker.theme');
    DM.saveTheme('dark');
    if (DM.THEME_KEY !== 'duckweed.theme' || store.get(DM.THEME_KEY) !== 'dark' || DM.savedTheme() !== 'dark') fail('brand', 'the theme chosen should be kept, under the key the three tools share, and come back');
    DM.saveTheme('sepia');
    if (store.get(DM.THEME_KEY) !== 'dark') fail('brand', 'an unknown theme should not be kept');
    for (const junk of ['', 'DARK', '{"a":1}', 'null']) {
      store.set(DM.THEME_KEY, junk);
      if (DM.savedTheme() !== 'parchment') fail('brand', `"${junk}" kept as the theme should mean Parchment`);
    }
    globalThis.localStorage = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    if (DM.savedTheme() !== 'parchment') fail('brand', 'blocked storage should mean Parchment');
    DM.saveTheme('dark'); // must not throw
    // the links between the tools: the web, or the sibling folder for a copy opened as a file
    const A = globalThis.Aeldara;
    if (A.toolHref('loot', 'https://dungeon.duckweed.dev/') !== 'https://loot.duckweed.dev/') fail('brand', 'on the web, the Loot Generator link should go to its site');
    if (A.toolHref('town', 'https://dungeon.duckweed.dev/') !== 'https://town.duckweed.dev/') fail('brand', 'on the web, the Town Builder link should go to its site');
    if (A.toolHref('map', 'https://dungeon.duckweed.dev/') !== 'https://map.duckweed.dev/') fail('brand', 'on the web, the Map Maker link should go to its site');
    if (A.toolHref('trap', 'https://dungeon.duckweed.dev/') !== 'https://trap.duckweed.dev/' || A.toolHref('crit', 'https://dungeon.duckweed.dev/') !== 'https://crit.duckweed.dev/') fail('brand', 'on the web, the Trap Generator and Critical Tables links should go to trap.duckweed.dev and crit.duckweed.dev');
    if (A.toolHref('crit', 'file:///C:/code/Dungeon-Maker/index.html') !== 'file:///C:/code/Critical-Hits-and-Misses/index.html') fail('brand', 'opened as a file, the Critical Tables link should go to the sibling folder');
    if (A.toolHref('roller', 'file:///C:/code/Dungeon-Maker/index.html#x') !== 'file:///C:/code/duckweeds-encounter-roller/dist/index.html') fail('brand', 'opened as a file, the Roller link should go to the sibling folder');
    if (A.toolHref('drafter', 'file:///home/me/Downloads/index.html') !== 'https://dungeon.duckweed.dev/') fail('brand', 'a file outside the repos should link to the web');
    // each tool has its own address under duckweed.dev, so the theme is also shared in a cookie for the whole domain
    {
      const vm = require('vm');
      const run = (host, cookie) => {
        const doc = { cookie, documentElement: { getAttribute: () => null, setAttribute() {} }, querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {} };
        const ctx = { location: { hostname: host, protocol: 'https:', href: `https://${host}/` }, document: doc, localStorage: { getItem: () => null, setItem() {} }, CustomEvent: function () {} };
        ctx.globalThis = ctx;
        ctx.window = ctx;
        vm.createContext(ctx);
        vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'aeldara.js'), 'utf8'), ctx);
        const kept = ctx.Aeldara.savedTheme();
        ctx.Aeldara.saveTheme('dark');
        return { kept, cookie: doc.cookie };
      };
      if (run('encounter.duckweed.dev', 'duckweed.theme=dark').kept !== 'dark') fail('brand', 'a theme chosen in another tool (the shared cookie) should count');
      if (!/^duckweed\.theme=dark; domain=duckweed\.dev; path=\//.test(run('loot.duckweed.dev', '').cookie)) fail('brand', 'the theme should be kept in a cookie for all of duckweed.dev');
      if (run('localhost', '').cookie !== '') fail('brand', 'away from duckweed.dev no cookie should be set');
    }
    for (const k of ['document', 'localStorage', 'CustomEvent']) {
      if (had[k] === undefined) delete globalThis[k];
      else globalThis[k] = had[k];
    }
  }
  console.log('  done');
}

/** Two 3 x 3 rooms with `gap` empty squares between them, and an entrance in the west wall of the first. */
function hallFixture(gap = 3, hallDoors = 'all') {
  const sq = (x0, y0, w, h) => {
    const c = [];
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) c.push([x, y]);
    return c;
  };
  const room = (id, x, y, w, h) => ({ id, label: id + 1, kind: 'rect', area: w * h, bbox: { x, y, w, h }, labelCell: [x + 1, y + 1], cells: sq(x, y, w, h) });
  return {
    seed: 'fixture',
    params: { hallDoors },
    width: 6 + gap,
    height: 3,
    rooms: [room(0, 0, 0, 3, 3), room(1, 3 + gap, 0, 3, 3)],
    halls: [],
    connections: [],
    entrances: [{ id: 0, label: 'E1', kind: 'door', room: 0, x: 0, y: 1, d: 3 }],
    stats: { rooms: 2, hallConnections: 0, doorConnections: 0, floorCells: 18 },
    warnings: [],
  };
}

/** The things that must hold for a dungeon whose hallways were drawn and deleted (and for one just generated). */
function checkEdited(dun, ctx) {
  const at = new Map(); // "x,y" -> 'r<id>' or 'h<id>'
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const put = (x, y, v) => {
    const k = `${x},${y}`;
    if (at.has(k)) fail(ctx, `(${x},${y}) is both ${at.get(k)} and ${v}`);
    at.set(k, v);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const r of dun.rooms) for (const [x, y] of r.cells) put(x, y, `r${r.id}`);
  dun.halls.forEach((h, i) => {
    if (h.id !== i) fail(ctx, `hall at index ${i} has id ${h.id}`);
    for (const [x, y] of h.cells) put(x, y, `h${i}`);
  });
  if (minX !== 0 || minY !== 0 || maxX !== dun.width - 1 || maxY !== dun.height - 1) fail(ctx, `the map is ${dun.width} x ${dun.height} but its squares reach ${minX},${minY} to ${maxX},${maxY}`);
  // each hallway is one piece, and none touches another
  dun.halls.forEach((h, i) => {
    if (h.cells.length === 0) fail(ctx, `hall ${i} has no squares`);
    const seen = new Set([`${h.cells[0][0]},${h.cells[0][1]}`]);
    const stack = [h.cells[0]];
    while (stack.length) {
      const [x, y] = stack.pop();
      for (let d = 0; d < 4; d++) {
        const k = `${x + DX[d]},${y + DY[d]}`;
        const v = at.get(k);
        if (v === `h${i}` && !seen.has(k)) {
          seen.add(k);
          stack.push(k.split(',').map(Number));
        } else if (v && v[0] === 'h' && v !== `h${i}`) {
          fail(ctx, `hall ${i} touches hall ${v.slice(1)} at ${k}`);
        }
      }
    }
    if (seen.size !== h.cells.length) fail(ctx, `hall ${i} is not in one piece`);
  });
  // connections: ids, hallways, what each serves
  const edges = new Set();
  let hallConns = 0;
  dun.connections.forEach((c, i) => {
    if (c.id !== i) fail(ctx, `connection at index ${i} has id ${c.id}`);
    for (const o of c.openings) {
      const k = `${o.x},${o.y},${o.d}`;
      if (edges.has(k)) fail(ctx, `two openings at ${k}`);
      edges.add(k);
    }
    if (c.type === 'door') {
      if (c.hall !== null) fail(ctx, `door connection ${i} has a hall`);
      return;
    }
    hallConns++;
    const h = dun.halls[c.hall];
    if (!h || h.connection !== i) {
      fail(ctx, `hall connection ${i} and its hall do not point at each other`);
      return;
    }
    const served = [...new Set(c.openings.map((o) => o.room))].sort((a, b) => a - b);
    if (JSON.stringify(served) !== JSON.stringify(c.rooms.slice().sort((a, b) => a - b)) || JSON.stringify(h.rooms) !== JSON.stringify(c.rooms)) {
      fail(ctx, `hall ${c.hall} says it serves [${h.rooms}] / [${c.rooms}] but its openings are into [${served}]`);
    }
    for (const o of c.openings) {
      if (at.get(`${o.x},${o.y}`) !== `r${o.room}`) fail(ctx, `hall ${c.hall}: opening ${o.x},${o.y} is not a square of room ${o.room}`);
      if (at.get(`${o.x + DX[o.d]},${o.y + DY[o.d]}`) !== `h${c.hall}`) fail(ctx, `hall ${c.hall}: opening ${o.x},${o.y},${o.d} does not lead into the hall`);
      if (o.style !== 'door' && o.style !== 'open') fail(ctx, `hall ${c.hall}: opening style ${o.style}`);
      if (dun.params.hallDoors === 'none' && o.style !== 'open') fail(ctx, 'an opening has a door although hallway doors are off');
      if (dun.params.hallDoors === 'all' && o.style !== 'door') fail(ctx, 'an opening is open although every hallway opening has a door');
    }
  });
  if (hallConns !== dun.halls.length) fail(ctx, `${dun.halls.length} halls but ${hallConns} hall connections`);
  // entrances stay on rooms and are not built in front of
  for (const e of dun.entrances) {
    if (at.get(`${e.x},${e.y}`) !== `r${e.room}`) fail(ctx, `entrance ${e.label} is not on a square of its room`);
    if (e.kind === 'door' && at.has(`${e.x + DX[e.d]},${e.y + DY[e.d]}`)) fail(ctx, `entrance ${e.label} has something built in front of its door`);
  }
  const s = dun.stats;
  if (s.hallConnections !== dun.halls.length || s.floorCells !== at.size || s.doorConnections !== dun.connections.length - hallConns) {
    fail(ctx, `stats say ${s.hallConnections} halls, ${s.floorCells} squares, ${s.doorConnections} doorways`);
  }
  if (JSON.stringify(JSON.parse(JSON.stringify(dun))) !== JSON.stringify(dun)) fail(ctx, 'the dungeon does not survive being saved as JSON');
}

console.log('== hallway editing');
{
  const ok = (cond, msg) => cond || fail('halls', msg);
  const sorted = (cells) => cells.map(([x, y]) => `${x},${y}`).sort().join(' ');
  const hallCells = (d) => sorted(d.halls.flatMap((h) => h.cells));
  const between = [[3, 1], [4, 1], [5, 1]]; // a hallway across the gap of the fixture

  // a hallway between two rooms
  {
    const d = hallFixture();
    checkEdited(d, 'fixture');
    const plan = DM.planHallway(d, between);
    ok(sorted(plan.floor) === '3,1 4,1 5,1', `the plan has squares ${sorted(plan.floor)}`);
    ok(JSON.stringify(plan.openings.map((o) => [o.x, o.y, o.d, o.room, o.style])) === JSON.stringify([[2, 1, 1, 0, 'door'], [6, 1, 3, 1, 'door']]), `a hallway between rooms opens ${JSON.stringify(plan.openings)}`);
    ok(d.halls.length === 0 && d.connections.length === 0, 'planning changed the dungeon');
    const before = DM.editState(d);
    const r = DM.addHallway(d, between);
    ok(r.ok && r.dx === 0 && r.dy === 0, `adding failed: ${JSON.stringify(r)}`);
    ok(d.halls.length === 1 && d.halls[0].kind === 'drawn' && JSON.stringify(d.halls[0].rooms) === '[0,1]' && d.connections[0].openings.length === 2, 'a hallway joining two rooms is one hall that serves both');
    ok(d.stats.hallConnections === 1 && d.stats.hallLinks === 1 && d.stats.floorCells === 21, `stats after drawing: ${JSON.stringify(d.stats)}`);
    checkEdited(d, 'hall between rooms');
    ok(DM.editState(d) !== before, 'drawing a hallway did not change the edit state');
    ok(!DM.addHallway(d, between).ok, 'a hallway drawn twice was added twice');
    // with doors off the openings are archways
    const none = hallFixture(3, 'none');
    DM.addHallway(none, between);
    ok(none.connections[0].openings.every((o) => o.style === 'open'), 'with Hallway doors on None a new opening has a door');
    // the same stroke from inside the rooms, through their walls: the same hallway
    const through = hallFixture();
    DM.addHallway(through, [[1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1]]);
    ok(hallCells(through) === hallCells(d) && DM.editState(through) === DM.editState(d), 'a stroke through the rooms should make the same hallway as one between them');
    // running along a wall opens nothing; heading into one does
    const along = hallFixture();
    DM.addHallway(along, [[3, 0], [3, 1], [3, 2]]);
    ok(along.halls.length === 1 && along.connections[0].openings.length === 0 && along.halls[0].rooms.length === 0, 'a hallway running along a wall opened it');
    DM.addHallway(along, [[3, 1], [2, 1]]); // (2,1) is a square of room 0: heading into its wall from the hallway
    ok(along.connections[0].openings.length === 1 && along.connections[0].openings[0].d === 1 && JSON.stringify(along.halls[0].rooms) === '[0]', 'heading into a wall from a hallway should open it');
    // a side door in the middle of a straight run is a junction: it splits the run into stretches
    ok(sorted(DM.hallStretchAt(along, 3, 0)) === '3,0' && sorted(DM.hallStretchAt(along, 3, 1)) === '3,1' && sorted(DM.hallStretchAt(along, 3, 2)) === '3,2', `a side door should split a straight run: ${sorted(DM.hallStretchAt(along, 3, 0))}`);
    const sideGone = DM.deleteHallStretch(along, 3, 0);
    ok(sideGone.ok && hallCells(along) === '3,1 3,2' && along.connections[0].openings.length === 1, 'deleting the stretch before a side door should leave the door and the rest of the run');
    checkEdited(along, 'side door');
    // a single square between two rooms joins both
    const tight = hallFixture(1);
    DM.addHallway(tight, [[3, 1]]);
    ok(tight.halls.length === 1 && JSON.stringify(tight.halls[0].rooms) === '[0,1]', 'one square between two rooms should open into both');
    checkEdited(tight, 'single square');
  }

  // branching, a dead end, and what cannot be drawn on
  {
    const d = hallFixture();
    DM.addHallway(d, between);
    const built = DM.editState(d);
    const r = DM.addHallway(d, [[4, 1], [4, 0], [4, -1], [4, -2]]); // from the middle of the hallway, up past the top of the map
    ok(r.ok && r.dx === 0 && r.dy === 2, `a branch past the top of the map: ${JSON.stringify(r)}`);
    ok(d.height === 5 && d.halls.length === 1 && d.halls[0].cells.length === 6 && JSON.stringify(d.halls[0].rooms) === '[0,1]', 'a branch should be part of the hallway it starts from');
    ok(d.rooms[0].cells[0][1] === 2 && d.rooms[0].bbox.y === 2 && d.entrances[0].y === 3 && d.rooms[0].labelCell[1] === 3, 'the map grew upwards but the rooms and entrance did not move with it');
    checkEdited(d, 'branch');
    // stretches: from a junction to the next, or to a dead end
    ok(sorted(DM.hallStretchAt(d, 4, 1)) === '4,0 4,1 4,2', `the stretch of the branch is ${sorted(DM.hallStretchAt(d, 4, 1))}`);
    ok(sorted(DM.hallStretchAt(d, 4, 3)) === '4,3', 'a junction is a stretch of its own');
    ok(sorted(DM.hallStretchAt(d, 3, 3)) === '3,3', 'the stretch beside a junction stops at it');
    ok(DM.hallStretchAt(d, 0, 0) === null && DM.hallStretchAt(d, 4, -5) === null, 'a square that is not hallway has a stretch');
    // deleting the branch takes the map back to what it was
    const gone = DM.deleteHallStretch(d, 4, 1);
    ok(gone.ok && gone.dy === -2 && d.height === 3 && DM.editState(d) === built, 'deleting the branch should leave the dungeon as it was before it');
    checkEdited(d, 'branch deleted');
    // deleting a junction splits the hallway into pieces, each keeping its own rooms
    DM.addHallway(d, [[4, 1], [4, 0], [4, -1], [4, -2]]);
    const split = DM.deleteHallStretch(d, 4, 3);
    ok(split.ok && d.halls.length === 3, `deleting the junction left ${d.halls.length} pieces`);
    ok(JSON.stringify(d.halls.map((h) => h.rooms).sort()) === JSON.stringify([[], [0], [1]]), `the pieces serve ${JSON.stringify(d.halls.map((h) => h.rooms))}`);
    ok(d.stats.hallConnections === 3 && d.stats.hallLinks === 0, `stats after the split: ${JSON.stringify(d.stats)}`);
    checkEdited(d, 'split');
    // a stretch that holds both doors takes them with it
    const plain = hallFixture();
    DM.addHallway(plain, between);
    ok(DM.deleteHallStretch(plain, 4, 1).ok && plain.halls.length === 0 && plain.connections.length === 0 && DM.editState(plain) === DM.editState(hallFixture()), 'deleting a whole hallway should leave no doors behind');
    ok(!DM.deleteHallStretch(plain, 4, 1).ok, 'deleted a hallway that was not there');
    // squares only touching a hallway join it
    const touch = hallFixture();
    DM.addHallway(touch, between);
    DM.addHallway(touch, [[4, 0], [4, -1]]);
    ok(touch.halls.length === 1, 'squares next to a hallway should be part of it');
    // a hallway that goes nowhere is allowed: it serves no rooms
    const dead = hallFixture();
    const lone = DM.addHallway(dead, [[4, 0], [4, 1]]);
    ok(lone.ok && dead.halls.length === 1 && dead.halls[0].rooms.length === 0 && dead.connections[0].openings.length === 0, 'a dead-end hallway touching nothing should be kept');
    checkEdited(dead, 'dead end');
    // nowhere to draw: on rooms, or just outside an entrance door
    const shut = hallFixture();
    ok(!DM.addHallway(shut, [[1, 1], [2, 1]]).ok, 'a hallway was drawn on a room');
    ok(!DM.addHallway(shut, [[-1, 1]]).ok, 'a hallway was drawn in front of an entrance door');
    const skip = DM.planHallway(shut, [[-1, 0], [-1, 1], [-1, 2]]);
    ok(sorted(skip.floor) === '-1,0 -1,2', 'the square in front of an entrance door should be left out of a stroke');
    ok(DM.editState(shut) === DM.editState(hallFixture()), 'a refused stroke changed the dungeon');
    // the map has a limit
    const huge = hallFixture();
    const stroke = [];
    for (let x = 9; x < 9 + DM.MAX_SIDE + 5; x++) stroke.push([x, 1]);
    const refused = DM.addHallway(huge, stroke);
    ok(!refused.ok && DM.editState(huge) === DM.editState(hallFixture()), 'a hallway that makes the map too big should be refused and leave it alone');
  }

  // the doors a stroke opens do not depend on the stroke, only on where the wall is
  {
    const a = DM.planHallway(hallFixture(3, 'less'), between).openings.map((o) => o.style).join();
    const b = DM.planHallway(hallFixture(3, 'less'), [[3, 1], [4, 1], [4, 0], [4, 1], [5, 1]]).openings.map((o) => o.style).join();
    ok(a === b, 'the same wall got different doors for different strokes');
    const styles = new Set();
    const tall = hallFixture(3, 'less');
    tall.rooms[0].cells = [];
    for (let y = 0; y < 60; y++) tall.rooms[0].cells.push([0, y]); // a long wall, for the chance to show both
    tall.entrances = [];
    for (let y = 0; y < 60; y++) styles.add(DM.planHallway(tall, [[1, y]]).openings.map((o) => o.style).join());
    ok(styles.has('door') && styles.has('open'), `Hallway doors "less" should give both doors and archways, got ${[...styles]}`);
  }

  // many random strokes and deletions, on dungeons of every kind: everything stays consistent
  {
    const rng = new DM.Rng('hall-edit-fuzz');
    let strokes = 0;
    let deletes = 0;
    let removed = 0;
    for (let n = 0; n < 24; n++) {
      const dun = DM.generateDungeon({
        roomCount: rng.int(2, 18),
        avgRoomSize: rng.pick([9, 16, 30, 50]),
        sizeVariance: 30,
        entrances: rng.int(1, 4),
        connectionType: rng.pick(['hall', 'door']),
        connectionRandomness: rng.pick([0, 14, 50]),
        edgeEntrancesOnly: rng.pick([true, false]),
        hallDoors: rng.pick(['none', 'less', 'more', 'all']),
        spacing: rng.pick(DM.SPACINGS),
        seed: `hall-fuzz-${n}`,
      });
      const ctx = `edit fuzz ${n}`;
      checkEdited(dun, `${ctx} as built`);
      let doors = dun.connections.filter((c) => c.type === 'door').length;
      const count = () => dun.halls.reduce((t, h) => t + h.cells.length, 0);
      for (let op = 0; op < 14; op++) {
        const cells = dun.halls.flatMap((h) => h.cells);
        const openings = dun.connections.flatMap((c) => c.openings);
        if (openings.length > 0 && rng.chance(0.2)) {
          // a door (of any kind) taken out: its opening goes, the squares of the hallways stay, and so do the rooms and the other doors
          const o = rng.pick(openings);
          const squares = count();
          const total = openings.length;
          const before = DM.editState(dun);
          const res = DM.removeOpening(dun, o);
          removed++;
          if (!res.ok || res.dx !== 0 || res.dy !== 0 || count() !== squares || dun.connections.flatMap((c) => c.openings).length !== total - 1 || dun.connections.some((c) => c.openings.includes(o)) || DM.editState(dun) === before) fail(ctx, 'a removed door did not leave exactly the other openings');
          doors = dun.connections.filter((c) => c.type === 'door').length;
        } else if (cells.length > 0 && rng.chance(0.3)) {
          const [x, y] = rng.pick(cells);
          const before = count();
          const res = DM.deleteHallStretch(dun, x, y);
          deletes++;
          if (!res.ok || count() !== before - res.removed.length) fail(ctx, 'a deleted stretch did not leave exactly the other squares');
        } else {
          let x = rng.int(-3, dun.width + 2);
          let y = rng.int(-3, dun.height + 2);
          let dir = rng.int(0, 3);
          const stroke = [[x, y]];
          for (let i = rng.int(0, 30); i > 0; i--) {
            if (rng.chance(0.3)) dir = rng.int(0, 3);
            x += DX[dir];
            y += DY[dir];
            stroke.push([x, y]);
          }
          const before = count();
          const plan = DM.planHallway(dun, stroke);
          const res = DM.addHallway(dun, stroke);
          strokes++;
          if (res.ok) {
            if (count() !== before + plan.floor.length) fail(ctx, `a stroke planned ${plan.floor.length} new squares and made ${count() - before}`);
            const have = new Set(dun.connections.flatMap((c) => c.openings.map((o) => `${o.x},${o.y},${o.d},${o.style}`)));
            for (const o of plan.openings) if (!have.has(`${o.x + res.dx},${o.y + res.dy},${o.d},${o.style}`)) fail(ctx, `a planned opening ${o.x},${o.y},${o.d} was not made`);
          }
        }
        checkEdited(dun, `${ctx} op ${op}`);
        if (dun.connections.filter((c) => c.type === 'door').length !== doors) fail(ctx, 'editing hallways changed the doorways');
        if (DM.removeOpening(dun, { x: -9, y: -9, d: 0, style: 'door' }).ok) fail(ctx, 'an opening that is not there was removed');
      }
    }
    console.log(`  ${strokes} strokes, ${deletes} deletions and ${removed} removed doors on 24 dungeons`);
  }
  console.log('  done');
}

console.log('== editing several levels');
{
  const ok = (cond, msg) => cond || fail('lvedit', msg);
  const base = { roomCount: 8, avgRoomSize: 20, sizeVariance: 30, entrances: 2, connectionType: 'hall', levels: 3, levelStairs: 2 };
  const key = (x, y) => `${x},${y}`;
  // everything that has to hold for a dungeon of several levels, edited or not
  const check = (dun, ctx) => {
    const floors = [dun, ...dun.floors];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const grow = (x, y) => {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    };
    floors.forEach((f, n) => {
      const used = new Set();
      const use = (x, y) => {
        if (used.has(key(x, y))) fail(ctx, `level ${n + 1}: (${x},${y}) is used twice`);
        used.add(key(x, y));
        grow(x, y);
      };
      for (const r of f.rooms) for (const [x, y] of r.cells) use(x, y);
      f.halls.forEach((h, i) => {
        ok(h.id === i, `${ctx}: level ${n + 1} hall ${i} has id ${h.id}`);
        for (const [x, y] of h.cells) use(x, y);
      });
      ok(f.width === dun.width && f.height === dun.height, `${ctx}: level ${n + 1} is not in the one box`);
      f.connections.forEach((c, i) => ok(c.id === i, `${ctx}: level ${n + 1} connection ${i} has id ${c.id}`));
      ok((n === 0) === (f.entrances.length > 0), `${ctx}: level ${n + 1} has ${f.entrances.length} entrances`);
    });
    ok(x0 === 0 && y0 === 0 && x1 === dun.width - 1 && y1 === dun.height - 1, `${ctx}: the map is ${dun.width} x ${dun.height} but the squares reach ${x0},${y0} to ${x1},${y1}`);
    for (const st of dun.stairs) {
      for (const [level, room] of [[st.upper, st.upperRoom], [st.lower, st.lowerRoom]]) {
        const f = DM.floorView(dun, level);
        ok(f.rooms[room].cells.some(([x, y]) => x === st.x && y === st.y), `${ctx}: stair ${st.letter} is not in room ${room} of level ${level}`);
        for (const c of f.connections) for (const o of c.openings) if (o.x === st.x && o.y === st.y) fail(ctx, `stair ${st.letter} has a door into it on level ${level}`);
      }
    }
    // a room's number is not under the badge of a stair, unless nothing in the room is clear of it
    for (let level = 1; level <= dun.levels; level++) {
      const f = DM.floorView(dun, level);
      for (const r of f.rooms) {
        if (DM.labelHitsStair(r, r.labelCell, f.stairs) && DM.labelCandidates(r.cells).some((c) => !DM.labelHitsStair(r, c, f.stairs))) fail(ctx, `the number of room ${level}-${r.label} is under a stair`);
      }
    }
  };
  const firstCells = (dun) => JSON.stringify([dun, ...dun.floors].map((f) => f.rooms.map((r) => r.cells[0])));

  let strokes = 0;
  let moved = 0;
  for (let i = 0; i < 20; i++) {
    const dun = DM.generateDungeon({ ...base, layout: ['random', 'gauntlet', 'wide'][i % 3], seed: `lvedit-${i}` });
    const ctx = `lvedit ${i}`;
    check(dun, ctx);
    const was = DM.editState(dun);
    const peek = DM.floorView(dun, 2);
    ok(peek._model === dun && !Object.keys(peek).includes('_model') && !JSON.stringify(peek).includes('_model'), 'a floor view should know its dungeon without showing it');
    for (let op = 0; op < 8; op++) {
      const level = 1 + ((i + op) % 3);
      const view = DM.floorView(dun, level);
      const before = firstCells(dun);
      const stairsBefore = dun.stairs.map((st) => [st.x, st.y]);
      let res;
      if (op % 4 === 3 && view.halls.length > 0) {
        res = DM.deleteHall(view, view.halls[0].id);
      } else {
        // a stroke from a room out past the top left of the map, so that the map has to grow, or one across the middle
        const from = view.rooms[op % view.rooms.length].cells[0];
        const to = op % 2 === 0 ? [-3 - op, -2] : [from[0] + 4, from[1] + 2];
        res = DM.addHallway(view, [from, ...DM.walkCells(from, to)]);
        strokes++;
      }
      if (!res.ok) continue;
      if (res.dx || res.dy) {
        moved++;
        // every room on every level, and every stair, moved the same way
        const want = JSON.stringify(JSON.parse(before).map((lv) => lv.map(([x, y]) => [x + res.dx, y + res.dy])));
        ok(firstCells(dun) === want, `${ctx} op ${op}: the floors did not all move by (${res.dx},${res.dy})`);
        dun.stairs.forEach((st, k) => ok(st.x === stairsBefore[k][0] + res.dx && st.y === stairsBefore[k][1] + res.dy, `${ctx}: stair ${st.letter} did not move with the map`));
      }
      check(dun, `${ctx} op ${op}`);
      // the new hallways are the floor's own
      ok(DM.floorView(dun, level).halls === (level > 1 ? dun.floors[level - 2].halls : dun.halls), `${ctx}: the new hallways are not in the dungeon`);
    }
    ok(DM.editState(dun) !== was, `${ctx}: edits did not show in the edit state`);
    // written as data it is the edited dungeon
    ok(JSON.stringify(JSON.parse(DM.dungeonJson(dun))) === JSON.stringify(dun), `${ctx}: the data does not hold the edited dungeon`);
  }
  console.log(`  ${strokes} strokes on 20 dungeons of 3 levels (and deletions), the map moved ${moved} times`);

  // a door changed on level 2 shows in the dungeon, and is an edit; a room name too
  {
    const dun = DM.generateDungeon({ ...base, seed: 'lvedit-door' });
    const was = DM.editState(dun);
    const floor = DM.floorView(dun, 2);
    const op = floor.connections.flatMap((c) => c.openings)[0];
    op.style = op.style === 'locked' ? 'door' : 'locked';
    ok(DM.editState(dun) !== was, 'a changed door on level 2 is not an edit');
    const again = DM.editState(dun);
    DM.floorView(dun, 3).rooms[0].name = 'Vault';
    ok(DM.editState(dun) !== again, 'a name on level 3 is not an edit');
  }

  // entrances are on level 1 only, and nothing is put on a stair square
  {
    const dun = DM.generateDungeon({ ...base, seed: 'lvedit-ent' });
    const room = DM.floorView(dun, 2).rooms[0];
    const r = DM.addEntrance(DM.floorView(dun, 2), 'stairs', room.cells[0][0], room.cells[0][1], 0);
    ok(!r.ok && /level 1/.test(r.reason), `an entrance on level 2: ${JSON.stringify(r)}`);
    const st = dun.stairs.find((x) => x.upper === 1);
    const r2 = DM.addEntrance(DM.floorView(dun, 1), 'stairs', st.x, st.y, 0);
    ok(!r2.ok && /another level/.test(r2.reason), `an entrance on a stair: ${JSON.stringify(r2)}`);
    // a hallway square beside a stair's room square makes no door into the stair square
    const f1 = DM.floorView(dun, 1);
    const stairRoom = f1.rooms[st.upperRoom];
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      const x = st.x + dx;
      const y = st.y + dy;
      if (stairRoom.cells.some(([cx, cy]) => cx === x && cy === y)) continue;
      const plan = DM.planHallway(f1, [[x, y]]);
      ok(!plan.openings.some((o) => o.x === st.x && o.y === st.y), 'a hallway planned a door into a stair square');
    }
  }
  // a room's number keeps clear of the badge of a stair, and goes back to the middle when the stair is gone
  {
    let tried = 0, moved = 0;
    for (let i = 0; i < 20; i++) {
      const dun = DM.generateDungeon({ ...base, levelStairs: 2, roomCount: 6, avgRoomSize: 40, seed: `lvlabel-${i}` });
      const ctx = `lvlabel ${i}`;
      const f1 = DM.floorView(dun, 1);
      for (const r of f1.rooms) {
        const [lx, ly] = r.labelCell;
        const middle = r.labelCell.slice();
        // a stair square beside the number (the next square across, or the one above)
        const spot = [[lx + 1, ly], [lx - 1, ly], [lx, ly + 1], [lx, ly - 1]].find(([x, y]) => DM.stairProblem(dun, 1, x, y).ok);
        if (!spot) continue;
        tried++;
        const added = DM.addStair(DM.floorView(dun, 1), 1, spot[0], spot[1]);
        ok(added.ok, `${ctx}: a stair beside a number was refused`);
        if (!added.ok) continue;
        const now = DM.floorView(dun, 1);
        const room = now.rooms[r.id];
        const free = DM.labelCandidates(room.cells).some((c) => !DM.labelHitsStair(room, c, now.stairs));
        ok(!free || !DM.labelHitsStair(room, room.labelCell, now.stairs), `${ctx}: the number of room ${r.label} is still under the stair badge`);
        if (room.labelCell[0] !== middle[0] || room.labelCell[1] !== middle[1]) moved++;
        check(dun, `${ctx} stair beside a number`);
        const gone = DM.removeStair(DM.floorView(dun, 1), added.stair.letter);
        ok(gone.ok, `${ctx}: the stair beside a number could not be removed`);
        if (gone.ok) ok(DM.floorView(dun, 1).rooms[r.id].labelCell.join() === middle.join(), `${ctx}: the number of room ${r.label} did not go back to the middle`);
        break;
      }
    }
    ok(tried > 0 && moved > 0, `no number was ever moved for a stair (${tried} tried, ${moved} moved)`);
    console.log(`  numbers and stairs: ${tried} stairs put beside a number, ${moved} numbers moved`);
  }

  // editing the stairs themselves
  {
    let added = 0, moves = 0, removed = 0, refused = 0;
    for (let i = 0; i < 20; i++) {
      const dun = DM.generateDungeon({ ...base, levelStairs: 1 + (i % 3), layout: ['random', 'gauntlet', 'wide'][i % 3], seed: `lvstair-${i}` });
      const ctx = `lvstair ${i}`;
      const was = DM.editState(dun);
      const spots = (upper, except) => {
        const out = [];
        for (let y = 0; y < dun.height; y++) for (let x = 0; x < dun.width; x++) if (DM.stairProblem(dun, upper, x, y, except).ok) out.push([x, y]);
        return out;
      };
      // a stair between each pair of levels, on a square that works
      for (const upper of [1, 2]) {
        const where = spots(upper);
        if (where.length === 0) continue;
        const [x, y] = where[Math.floor(where.length / 2)];
        const view = DM.floorView(dun, upper);
        const res = DM.addStair(view, upper, x, y);
        ok(res.ok, `${ctx}: a square that works was refused: ${JSON.stringify(res)}`);
        if (!res.ok) continue;
        added++;
        ok(dun.stairs.some((s) => s.letter === res.stair.letter && s.x === x && s.y === y && s.upper === upper && s.lower === upper + 1), `${ctx}: the new stair is not in the dungeon`);
        ok(new Set(dun.stairs.map((s) => s.letter)).size === dun.stairs.length, `${ctx}: stair letters repeat`);
        ok(dun.stairs.every((s, k) => s.id === k) && dun.stats.stairs === dun.stairs.length, `${ctx}: stair ids or the count are wrong`);
        ok(view.stairs.some((s) => s.letter === res.stair.letter), `${ctx}: the floor view does not list the new stair`);
        check(dun, `${ctx} added`);
        // the same square is taken now, on this pair of levels and the next one that shares a floor
        ok(!DM.stairProblem(dun, upper, x, y).ok, `${ctx}: two stairs on one square`);
        // move it somewhere else
        const elsewhere = spots(upper, res.stair).find(([sx, sy]) => sx !== x || sy !== y);
        if (elsewhere) {
          const mv = DM.moveStair(view, res.stair.letter, elsewhere[0], elsewhere[1]);
          ok(mv.ok && mv.stair.x === elsewhere[0] && mv.stair.upper === upper, `${ctx}: moving a stair failed: ${JSON.stringify(mv)}`);
          moves++;
          check(dun, `${ctx} moved`);
        }
      }
      // a square that is not a room square on both floors is refused, with a reason; so is anything out of range
      const bad = DM.stairProblem(dun, 1, -1, -1);
      ok(!bad.ok && /not a room square/.test(bad.reason), `${ctx}: a square outside the map: ${JSON.stringify(bad)}`);
      ok(!DM.stairProblem(dun, 3, 0, 0).ok && !DM.stairProblem(dun, 0, 0, 0).ok, `${ctx}: levels out of range`);
      ok(!DM.addStair(DM.floorView(dun, 1), 1, -1, -1).ok, `${ctx}: stairs were added outside the rooms`);
      // a door or an entrance square is refused
      const f1 = DM.floorView(dun, 1);
      const entrance = f1.entrances[0];
      ok(!DM.stairProblem(dun, 1, entrance.x, entrance.y).ok, `${ctx}: stairs on an entrance`);
      const doorway = f1.connections.flatMap((c) => c.openings)[0];
      if (doorway) ok(!DM.stairProblem(dun, 1, doorway.x, doorway.y).ok, `${ctx}: stairs on a doorway`);
      // remove: down to one on a pair, then refused
      for (const upper of [1, 2]) {
        for (;;) {
          const on = dun.stairs.filter((s) => s.upper === upper);
          const res = DM.removeStair(DM.floorView(dun, upper), on[0].letter);
          if (on.length > 1) {
            ok(res.ok, `${ctx}: a stair that can go was refused: ${JSON.stringify(res)}`);
            removed++;
          } else {
            ok(!res.ok && /only stairs/.test(res.reason), `${ctx}: the last stair of a pair was removed: ${JSON.stringify(res)}`);
            refused++;
            break;
          }
        }
        check(dun, `${ctx} removed`);
      }
      ok(!DM.removeStair(dun, 'ZZZ').ok && !DM.moveStair(dun, 'ZZZ', 0, 0).ok, `${ctx}: stairs that do not exist were found`);
      ok(DM.editState(dun) !== was, `${ctx}: stair edits did not show in the edit state`);
      ok(JSON.stringify(JSON.parse(DM.dungeonJson(dun))) === JSON.stringify(dun), `${ctx}: the data does not hold the edited stairs`);
    }
    const flat = DM.generateDungeon({ ...base, levels: 1, seed: 'flat' });
    ok(!DM.addStair(flat, 1, 0, 0).ok, 'stairs were added to a dungeon of one level');
    console.log(`  stairs: ${added} added, ${moves} moved, ${removed} removed, ${refused} last ones kept, on 20 dungeons`);
  }
  // building one level again
  {
    let made = 0, kept = 0, grew = 0, refused = 0;
    for (let i = 0; i < 20; i++) {
      const levels = [3, 4, 2][i % 3];
      const dun = DM.generateDungeon({ ...base, levels, levelStairs: 1 + (i % 3), layout: ['random', 'gauntlet', 'wide'][i % 3], seed: `lvregen-${i}` });
      const ctx = `lvregen ${i}`;
      for (let n = 1; n <= levels; n++) {
        const before = JSON.parse(JSON.stringify(dun));
        const twin = JSON.parse(JSON.stringify(dun));
        const was = DM.editState(dun);
        const res = DM.regenerateLevel(dun, n, { seed: `again-${i}-${n}` });
        if (!res.ok) {
          refused++;
          ok(JSON.stringify(dun) === JSON.stringify(before), `${ctx} level ${n}: a refused rebuild changed the dungeon`);
          continue;
        }
        made++;
        kept += res.kept;
        check(dun, `${ctx} level ${n}`);
        if (dun.width > before.width || dun.height > before.height) grew++;
        // the same numbers give the same level
        DM.regenerateLevel(twin, n, { seed: `again-${i}-${n}` });
        ok(JSON.stringify(twin) === JSON.stringify(dun), `${ctx} level ${n}: the same seed gave another level`);
        // every other level is as it was (all moved together)
        const cellsOf = (m, lv) => JSON.stringify(DM.floorView(m, lv).rooms.map((r) => [r.label, r.kind, r.cells.map(([x, y]) => [x - (m === dun ? res.dx : 0), y - (m === dun ? res.dy : 0)])]));
        for (let lv = 1; lv <= levels; lv++) {
          if (lv === n) continue;
          ok(cellsOf(dun, lv) === cellsOf(before, lv), `${ctx} level ${n}: level ${lv} changed`);
          ok(JSON.stringify(DM.floorView(dun, lv).halls.map((h) => h.cells.map(([x, y]) => [x - res.dx, y - res.dy]))) === JSON.stringify(DM.floorView(before, lv).halls.map((h) => h.cells)), `${ctx} level ${n}: the hallways of level ${lv} changed`);
        }
        // the new level: its rooms are marked with it, it has the entrances only if it is the first, and it is joined to its neighbours
        ok(dun.levels === levels && DM.floorView(dun, n).rooms.length === base.roomCount && DM.floorView(dun, n).rooms.every((r) => r.level === n), `${ctx} level ${n}: the new level is not whole`);
        ok(DM.floorView(dun, n).rooms.some((r) => r.name) === false, `${ctx} level ${n}: a new level has room names`);
        for (let up = 1; up < levels; up++) ok(dun.stairs.some((s) => s.upper === up), `${ctx} level ${n}: no stair between level ${up} and level ${up + 1}`);
        // stairs between other levels did not move (but for the shift of the map)
        for (const s of before.stairs.filter((x) => x.upper !== n - 1 && x.upper !== n)) {
          ok(dun.stairs.some((t) => t.letter === s.letter && t.x === s.x + res.dx && t.y === s.y + res.dy && t.upper === s.upper), `${ctx} level ${n}: stair ${s.letter} between other levels changed`);
        }
        ok(new Set(dun.stairs.map((s) => s.letter)).size === dun.stairs.length, `${ctx} level ${n}: stair letters repeat`);
        ok(dun.stats.stairs === dun.stairs.length && dun.stairs.every((s, k) => s.id === k), `${ctx} level ${n}: stair ids or count`);
        ok(DM.editState(dun) !== was, `${ctx} level ${n}: a new level is not an edit`);
        ok(JSON.stringify(JSON.parse(DM.dungeonJson(dun))) === JSON.stringify(dun), `${ctx} level ${n}: the data does not hold the new level`);
        // (the edit tools work on the new level)
        const view = DM.floorView(dun, n);
        const from = view.rooms[0].cells[0];
        ok(DM.addHallway(view, [from, ...DM.walkCells(from, [from[0] + 3, from[1]])]).ok !== undefined, 'edit after a rebuild');
        check(dun, `${ctx} level ${n} then edited`);
      }
    }
    const flat = DM.generateDungeon({ ...base, levels: 1, seed: 'flat-regen' });
    ok(!DM.regenerateLevel(flat, 1).ok, 'a level of a dungeon of one level was rebuilt');
    const deep = DM.generateDungeon({ ...base, seed: 'deep-regen' });
    ok(!DM.regenerateLevel(deep, 0).ok && !DM.regenerateLevel(deep, 4).ok && !DM.regenerateLevel(deep, 1.5).ok, 'a level that does not exist was rebuilt');
    ok(kept > 0, 'no stair was ever kept when a level was built again');
    console.log(`  rebuilt levels: ${made} (${refused} refused), ${kept} stairs kept, the map grew ${grew} times`);
  }
  console.log('  done');
}

console.log('== adding doors');
{
  const ok = (cond, msg) => cond || fail('doors', msg);
  // the fixture: two 3 x 3 rooms, (0,0) and (6,0), with the entrance E1 in the west wall of the first
  {
    const d = hallFixture();
    ok(JSON.stringify(DM.wallNear(d, 1.5, 0.1)) === '{"x":1,"y":0,"d":0}', 'a point just inside the top wall is not by it');
    ok(JSON.stringify(DM.wallNear(d, 1.5, -0.1)) === '{"x":1,"y":0,"d":0}', 'a point just outside the top wall gives another wall');
    ok(DM.wallNear(d, 1.5, 1.5) === null && DM.wallNear(d, 2.02, 1.5) === null && DM.wallNear(d, 4.5, 1.5) === null, 'a wall is near the middle of a room, inside it, or out in the open');
    let p = DM.planDoor(d, 1, 0, 0);
    ok(p.ok && p.kind === 'entrance', `a wall with nothing beside it: ${JSON.stringify(p)}`);
    p = DM.planDoor(d, 2, 1, 1);
    ok(!p.ok && /shut in/.test(p.reason), `a wall facing the other room across the gap: ${JSON.stringify(p)}`);
    p = DM.planDoor(d, 0, 1, 3);
    ok(!p.ok && p.entrance === d.entrances[0] && /entrance/.test(p.reason), 'the wall of an entrance is not an entrance that can be added');
    ok(/not a wall/.test(DM.planDoor(d, 1, 1, 0).reason) && /not a room square/.test(DM.planDoor(d, 4, 4, 0).reason), 'the inside of a room, or a square that is not a room');
    const before = DM.editState(d);
    const r = DM.addDoor(d, 1, 0, 0);
    ok(r.ok && r.kind === 'entrance' && d.entrances.length === 2 && d.entrances[1].label === 'E2' && d.stats.entrances === 2 && r.dx === 0, `adding an entrance: ${JSON.stringify(r)}`);
    checkEdited(d, 'a door that is an entrance');
    ok(DM.editState(d) !== before && !DM.addDoor(d, 1, 0, 0).ok, 'the same wall took a second entrance');
    ok(DM.removeEntrance(d, 1).ok && DM.editState(d) === before, 'removing the entrance did not give back the dungeon');
  }
  // a hallway beside the wall (one that only runs along it opens nothing): the door opens into it
  {
    const d = hallFixture();
    const hr = DM.addHallway(d, [[0, -1], [1, -1], [2, -1]]);
    ok(hr.ok && d.connections[0].openings.length === 0, 'a hallway along a wall opened it');
    const p = DM.planDoor(d, 1, hr.dy, 0);
    ok(p.ok && p.kind === 'hall', `the wall beside a hallway: ${JSON.stringify(p)}`);
    const res = DM.addDoor(d, 1, hr.dy, 0);
    ok(res.ok && res.kind === 'hall' && res.opening.style === 'door' && d.halls[0].rooms.join() === '0' && d.connections[0].openings.length === 1, `a door into a hallway: ${JSON.stringify(res)}`);
    checkEdited(d, 'a door into a hallway');
    ok(DM.planDoor(d, 1, hr.dy, 0).opening === res.opening && !DM.addDoor(d, 1, hr.dy, 0).ok, 'the same wall took a second door');
    ok(DM.removeOpening(d, res.opening).ok && d.connections[0].openings.length === 0 && d.halls[0].rooms.length === 0, 'taking the door out did not leave the wall solid');
    checkEdited(d, 'the door taken out again');
  }
  // another room beside the wall: a doorway between them, named from either room
  {
    const d = hallFixture();
    ok(DM.addRoom(d, [3, 0], [5, 2]).ok, 'a room beside the first did not go in');
    const p = DM.planDoor(d, 2, 1, 1);
    ok(p.ok && p.kind === 'doorway' && p.room === 0 && p.other === 2, `the wall between two rooms: ${JSON.stringify(p)}`);
    ok(JSON.stringify(DM.wallNear(d, 3.1, 1.5)) === '{"x":3,"y":1,"d":3}', 'the wall between two rooms is not found from the second room');
    const res = DM.addDoor(d, 2, 1, 1);
    ok(res.ok && res.kind === 'doorway' && d.connections.length === 1 && d.connections[0].type === 'door' && d.connections[0].rooms.join() === '0,2' && d.stats.doorConnections === 1, `a doorway: ${JSON.stringify(res)}`);
    checkEdited(d, 'a doorway made by the door tool');
    ok(DM.planDoor(d, 3, 1, 3).opening === res.opening, 'the doorway is not seen from the second room');
    ok(DM.removeOpening(d, res.opening).ok && d.connections.length === 0 && d.stats.doorConnections === 0, 'taking the doorway out left a connection behind');
    checkEdited(d, 'the doorway taken out again');
  }
  // only level 1 has entrances
  {
    const d = DM.generateDungeon({ roomCount: 8, avgRoomSize: 20, sizeVariance: 30, entrances: 2, connectionType: 'hall', levels: 2, levelStairs: 1, seed: 'door-levels' });
    const upper = DM.floorView(d, 2);
    let tried = 0;
    for (const r of upper.rooms) for (const [x, y] of r.cells) for (let k = 0; k < 4; k++) {
      const p = DM.planDoor(upper, x, y, k);
      tried++;
      if (p.ok && p.kind === 'entrance') fail('doors', 'level 2 would take an entrance');
    }
    ok(tried > 0, 'no wall was tried on level 2');
  }
  // many random doors on dungeons of every kind: each plan agrees with what is made, and everything stays consistent
  {
    const rng = new DM.Rng('door-add-fuzz');
    const made = { entrance: 0, hall: 0, doorway: 0 };
    for (let n = 0; n < 20; n++) {
      const dun = DM.generateDungeon({
        roomCount: rng.int(3, 16),
        avgRoomSize: rng.pick([9, 16, 30]),
        sizeVariance: 30,
        entrances: rng.int(1, 3),
        connectionType: rng.pick(['hall', 'door']),
        connectionRandomness: rng.pick([0, 14, 50]),
        edgeEntrancesOnly: rng.pick([true, false]),
        hallDoors: rng.pick(['less', 'more', 'all']),
        seed: `door-add-${n}`,
      });
      const ctx = `door fuzz ${n}`;
      for (let op = 0; op < 20; op++) {
        const r = rng.pick(dun.rooms);
        const [x, y] = rng.pick(r.cells);
        const k = rng.int(0, 3);
        const plan = DM.planDoor(dun, x, y, k);
        const res = DM.addDoor(dun, x, y, k);
        if (plan.ok !== res.ok) fail(ctx, `the plan said ${plan.ok} and the door ${res.ok}`);
        if (res.ok) {
          made[res.kind]++;
          checkEdited(dun, `${ctx} op ${op}`);
        }
        if (rng.chance(0.25) && dun.entrances.filter((e) => e.kind === 'door').length > 1) {
          DM.removeEntrance(dun, dun.entrances.findIndex((e) => e.kind === 'door'));
          checkEdited(dun, `${ctx} entrance gone ${op}`);
        }
      }
    }
    console.log(`  ${made.entrance} entrances, ${made.hall} hallway doors and ${made.doorway} doorways added at random`);
    if (!made.entrance || !made.hall || !made.doorway) fail('doors', 'the random doors did not try every kind');
  }
  console.log('  done');
}

console.log('== editing rooms');
{
  const ok = (cond, msg) => cond || fail('rooms', msg);
  const key = (x, y) => `${x},${y}`;
  const base = { roomCount: 9, avgRoomSize: 20, sizeVariance: 30, entrances: 2, connectionType: 'hall', connectionRandomness: 20 };
  const floorsOf = (dun) => (DM.levelCount(dun) > 1 ? Array.from({ length: dun.levels }, (_, i) => DM.floorView(dun, i + 1)) : [dun]);

  /** Everything that has to hold after rooms were drawn, moved or deleted (on every level). */
  const checkRooms = (dun, ctx) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    floorsOf(dun).forEach((f, n) => {
      const c = `${ctx} level ${n + 1}`;
      const N = f.rooms.length;
      ok(N >= 1, `${c}: no rooms left`);
      const at = new Map();
      const put = (x, y, v) => {
        ok(!at.has(key(x, y)), `${c}: (${x},${y}) is used twice`);
        at.set(key(x, y), v);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      };
      f.rooms.forEach((r, i) => {
        ok(r.id === i, `${c}: room at index ${i} has id ${r.id}`);
        ok(r.area === r.cells.length, `${c}: room ${r.label} says area ${r.area} but has ${r.cells.length} squares`);
        const xs = r.cells.map((q) => q[0]);
        const ys = r.cells.map((q) => q[1]);
        ok(r.bbox.x === Math.min(...xs) && r.bbox.y === Math.min(...ys) && r.bbox.w === Math.max(...xs) - Math.min(...xs) + 1 && r.bbox.h === Math.max(...ys) - Math.min(...ys) + 1, `${c}: room ${r.label} has a box that is not its squares`);
        ok(r.cells.some(([x, y]) => x === r.labelCell[0] && y === r.labelCell[1]), `${c}: the number of room ${r.label} is not on one of its squares`);
        if (DM.levelCount(dun) > 1) ok(r.level === n + 1, `${c}: room ${r.label} says level ${r.level}`);
        for (const [x, y] of r.cells) put(x, y, i);
      });
      ok(f.rooms.map((r) => r.label).sort((a, b) => a - b).join() === Array.from({ length: N }, (_, i) => i + 1).join(), `${c}: the numbers are not 1 to ${N}: ${f.rooms.map((r) => r.label)}`);
      f.halls.forEach((h, i) => {
        ok(h.id === i, `${c}: hall ${i} has id ${h.id}`);
        for (const [x, y] of h.cells) put(x, y, -1 - i);
      });
      f.connections.forEach((cn, i) => {
        ok(cn.id === i, `${c}: connection ${i} has id ${cn.id}`);
        for (const r of cn.rooms) ok(r >= 0 && r < N, `${c}: connection ${i} names room ${r}`);
        for (const o of cn.openings) {
          ok(o.room >= 0 && o.room < N && at.get(key(o.x, o.y)) === o.room, `${c}: opening ${o.x},${o.y} is not a square of room ${o.room}`);
          ok(cn.rooms.includes(o.room), `${c}: connection ${i} does not list room ${o.room}`);
          const across = at.get(key(o.x + DX[o.d], o.y + DY[o.d]));
          if (cn.type === 'door') ok(across !== undefined && across >= 0 && across !== o.room && cn.rooms.includes(across), `${c}: the doorway at ${o.x},${o.y} does not lead into the other room`);
          else ok(across === -1 - cn.hall, `${c}: the opening at ${o.x},${o.y} does not lead into its hallway`);
        }
      });
      for (const e of f.entrances) ok(e.room >= 0 && e.room < N && at.get(key(e.x, e.y)) === e.room, `${c}: entrance ${e.label} is not on a square of room ${e.room}`);
      ok(f.stats.rooms === N && Object.values(f.stats.shapeCounts).reduce((a, b) => a + b, 0) === N, `${c}: stats say ${f.stats.rooms} rooms`);
      ok(f.stats.floorCells === at.size, `${c}: stats say ${f.stats.floorCells} squares, there are ${at.size}`);
      ok(Math.abs(f.stats.meanRoomArea - f.rooms.reduce((a, r) => a + r.cells.length, 0) / N) < 1e-9, `${c}: the mean room size is out of date`);
      ok((n === 0) === (f.entrances.length > 0), `${c}: ${f.entrances.length} entrances`);
    });
    ok(x0 === 0 && y0 === 0 && x1 === dun.width - 1 && y1 === dun.height - 1, `${ctx}: the map is ${dun.width} x ${dun.height} but the squares reach ${x0},${y0} to ${x1},${y1}`);
    for (const st of dun.stairs || []) {
      for (const [level, room] of [[st.upper, st.upperRoom], [st.lower, st.lowerRoom]]) {
        const f = DM.floorView(dun, level);
        ok(f.rooms[room] && f.rooms[room].cells.some(([x, y]) => x === st.x && y === st.y), `${ctx}: stair ${st.letter} is not in room ${room} of level ${level}`);
      }
      ok(dun.stairs.map((s) => s.id).join() === dun.stairs.map((_, i) => i).join(), `${ctx}: stairs are out of order`);
    }
    for (let p = 1; p < (dun.levels || 1); p++) ok(dun.stairs.some((s) => s.upper === p), `${ctx}: no stairs between level ${p} and level ${p + 1}`);
    ok(JSON.stringify(JSON.parse(JSON.stringify(dun))) === JSON.stringify(dun), `${ctx}: the dungeon does not survive being saved as JSON`);
    if (DM.levelCount(dun) === 1) checkEdited(dun, ctx);
  };

  let deleted = 0, refused = 0, added = 0, addRefused = 0, moves = 0, moveRefused = 0, droppedOpenings = 0, grew = 0;
  for (const levels of [1, 3]) {
    for (let i = 0; i < 10; i++) {
      const params = { ...base, levels, levelStairs: 2, layout: ['random', 'ring', 'wide', 'gauntlet'][i % 4], connectionType: i % 3 === 2 ? 'door' : 'hall', seed: `rooms-${levels}-${i}` };
      const dun = DM.generateDungeon(params);
      const ctx = `rooms ${levels} levels #${i}`;
      checkRooms(dun, ctx);
      const h = new DM.EditHistory();
      const startState = DM.editState(dun);
      const view = (level) => DM.floorView(dun, level);
      const run = (label, fn) => {
        const before = h.snapshot(dun);
        const res = fn();
        if (res && res.ok) {
          checkRooms(dun, `${ctx} ${label}`);
          ok(h.push(dun, label, before, res), `${ctx}: ${label} changed nothing`);
          const after = h.snapshot(dun);
          const undone = h.undo(dun);
          ok(undone.ok && h.snapshot(dun) === before && undone.dx === -(res.dx || 0), `${ctx}: undoing ${label} did not give back the dungeon`);
          checkRooms(dun, `${ctx} undone ${label}`);
          ok(h.redo(dun).ok && h.snapshot(dun) === after, `${ctx}: redoing ${label} did not give the dungeon back`);
        } else {
          ok(h.snapshot(dun) === before, `${ctx}: ${label} was refused and still changed the dungeon (${res && res.reason})`);
          ok(res && typeof res.reason === 'string' && res.reason.length > 5, `${ctx}: ${label} was refused with no reason`);
        }
        return res;
      };

      // moves: slide rooms about (the ones that cannot be moved are refused, and nothing changes)
      for (let k = 0; k < 6; k++) {
        const level = 1 + (k % levels);
        const f = view(level);
        const room = f.rooms[(k * 2 + i) % f.rooms.length];
        const [mx, my] = [[1, 0], [0, -1], [-2, 1], [3, 3], [0, 1], [-1, 0]][k];
        const was = JSON.stringify(room.cells);
        const res = run(`move room ${room.label} by ${mx},${my}`, () => DM.moveRoom(f, room.id, mx, my));
        if (res.ok) {
          moves++;
          droppedOpenings += res.dropped.openings + res.dropped.doorways;
          if (res.dx || res.dy) grew++;
          const now = view(level).rooms.find((r) => r.label === room.label);
          ok(now && JSON.stringify(now.cells.map(([x, y]) => [x - mx - res.dx, y - my - res.dy])) === was, `${ctx}: room ${room.label} did not move by (${mx},${my})`);
        } else {
          moveRefused++;
        }
      }
      ok(DM.planMoveRoom(view(1), 0, 0, 0).ok === false, `${ctx}: moving a room nowhere should be refused`);

      // drawn rooms: one in the open beside the map, one out past the top left (the map grows and everything moves), and ones that cannot be
      for (const level of levels === 1 ? [1] : [1, 2, 3]) {
        const f = view(level);
        const n = f.rooms.length;
        const labels = f.rooms.map((r) => r.label);
        const w = dun.width;
        const res = run(`draw a room on level ${level}`, () => DM.addRoom(f, [w + 2, 1], [w + 5, 3]));
        ok(res.ok, `${ctx}: a room beside the map was refused: ${res.reason}`);
        const f2 = view(level);
        ok(f2.rooms.length === n + 1 && f2.rooms[n].label === n + 1 && f2.rooms[n].id === n && f2.rooms[n].kind === 'rect' && f2.rooms[n].area === 12, `${ctx}: the new room is not number ${n + 1}: ${JSON.stringify(f2.rooms[n])}`);
        ok(labels.every((l) => f2.rooms.find((r) => r.label === l)), `${ctx}: a room lost its number`);
        added++;
        const out = run('draw a room past the top left', () => DM.addRoom(view(level), [-4, -3], [-2, -1]));
        ok(out.ok, `${ctx}: a room past the top left was refused: ${out.reason}`);
        ok(out.dx > 0 && out.dy > 0, `${ctx}: the map did not move for a room past its top left`);
        grew++;
        added++;
        // refused: on a room, on a hallway, in front of an entrance door, too big
        const f3 = view(level);
        const r0 = f3.rooms[0];
        const bad = [
          [DM.addRoom(f3, r0.cells[0], r0.cells[0]), /already part of room/],
          [DM.addRoom(f3, [r0.cells[0][0] - 1, r0.cells[0][1]], [r0.cells[0][0] + 1, r0.cells[0][1]]), /already part of room|hallway|outside the door/],
          [DM.addRoom(f3, [0, 0], [DM.MAX_ROOM_SIDE, 0]), /at most/],
        ];
        if (f3.halls.length) bad.push([DM.addRoom(f3, f3.halls[0].cells[0], f3.halls[0].cells[0]), /hallway/]);
        if (level === 1) {
          const e = f3.entrances.find((q) => q.kind === 'door');
          if (e) bad.push([DM.addRoom(f3, [e.x + DX[e.d], e.y + DY[e.d]], [e.x + DX[e.d], e.y + DY[e.d]]), /outside the door/]);
        }
        for (const [res2, re] of bad) {
          addRefused++;
          ok(!res2.ok && re.test(res2.reason), `${ctx}: drawing on top of something said ${JSON.stringify(res2).slice(0, 120)}`);
        }
        checkRooms(dun, `${ctx} after refusals`);
      }

      // deletes, until there is nothing more that can go
      let guard = 0;
      for (let level = 1; level <= levels; level++) {
        while (guard++ < 200) {
          const f = view(level);
          const labels = f.rooms.map((r) => r.label).sort((a, b) => a - b);
          const room = f.rooms.find((r) => !DM.deleteRoomProblem(f, r.id));
          if (!room) break;
          const stairsHere = (dun.stairs || []).filter((s) => (s.upper === level && f.rooms[s.upperRoom] === room) || (s.lower === level && f.rooms[s.lowerRoom] === room)).length;
          const stairsBefore = (dun.stairs || []).length;
          const names = f.rooms.map((r) => `${r.label}`);
          const res = run(`delete room ${room.label}`, () => DM.deleteRoom(f, room.id));
          ok(res.ok, `${ctx}: delete room ${room.label} was refused: ${res.reason}`);
          const g = view(level);
          ok(g.rooms.length === labels.length - 1 && !g.rooms.some((r) => r === room), `${ctx}: the room is still there`);
          ok(((dun.stairs || []).length === stairsBefore - stairsHere), `${ctx}: ${stairsHere} stairs should have gone with the room`);
          ok(names.length === g.rooms.length + 1, `${ctx}: not one room fewer`);
          deleted++;
        }
        // what is left is only what must stay
        for (const r of view(level).rooms) {
          const why = DM.deleteRoomProblem(view(level), r.id);
          ok(why === '' || view(level).rooms.length === 1 || /only|at least|first/.test(why), `${ctx}: room ${r.label} cannot go because: ${why}`);
          if (why) refused++;
        }
      }
      ok(DM.editState(dun) !== startState, `${ctx}: all the edits made left the dungeon looking unedited`);
      // every step can be taken back, one at a time, to the dungeon as it was built
      let back = 0;
      while (h.canUndo && back++ < 1000) h.undo(dun);
      ok(DM.editState(dun) === startState, `${ctx}: taking back every step did not give the dungeon as built`);
      checkRooms(dun, `${ctx} all undone`);
    }
  }
  ok(deleted > 40 && added > 30 && moves > 30 && addRefused > 30 && refused > 0, `too little was tried: ${deleted} deleted, ${added} drawn, ${moves} moved, ${addRefused} drawn on top of things, ${refused} rooms that had to stay`);
  ok(grew > 20, `the map hardly ever grew (${grew})`);
  ok(droppedOpenings > 0 && moveRefused >= 0, 'moving rooms never took a door away');
  console.log(`  ${deleted} rooms deleted, ${added} drawn (${addRefused} refused), ${moves} moved (${moveRefused} refused, ${droppedOpenings} doors dropped), ${grew} times the map moved`);

  // what moving does to doors: a doorway slides with the room along the wall, and a room moved off a hallway loses its door into it
  {
    const dun = DM.generateDungeon({ ...base, connectionType: 'hall', connectionRandomness: 0, seed: 'rooms-move-doors' });
    const o = dun.connections.find((c) => c.type === 'hall').openings[0];
    const room = dun.rooms[o.room];
    const far = DM.moveRoom(dun, room.id, dun.width + 4, 0);
    ok(far.ok && far.dropped.openings >= 1 && !dun.connections.some((c) => c.openings.some((p) => p.room === room.id && c.type === 'hall')), 'a room moved away from its hallway keeps its door into it');
    checkRooms(dun, 'rooms moved off a hallway');
    // sliding a room along a wall it shares keeps the doorway, and one moved along a hallway's side keeps its door into it
    let slid = 0, slidHall = 0;
    for (let i = 0; i < 30 && (slid < 3 || slidHall < 3); i++) {
      const d2 = DM.generateDungeon({ ...base, connectionType: i % 2 ? 'door' : 'hall', seed: `rooms-slide-${i}` });
      for (const r of d2.rooms) {
        for (const [mx, my] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const plan = DM.planMoveRoom(d2, r.id, mx, my);
          if (!plan.ok || (plan.keepDoors.size === 0 && plan.keepHall.size === 0)) continue;
          const doorsBefore = d2.connections.filter((c) => c.type === 'door').length - plan.dropDoors.size;
          const res = DM.moveRoom(d2, r.id, mx, my);
          ok(res.ok && d2.connections.filter((c) => c.type === 'door').length === doorsBefore, 'a doorway that should have stayed was lost');
          checkRooms(d2, `rooms slid ${i}`);
          if (plan.keepDoors.size) slid++;
          if (plan.keepHall.size) slidHall++;
          i = 99;
          break;
        }
        if (i === 99) break;
      }
    }
    ok(slid + slidHall > 0, 'moving a room never kept a door');
  }

  // expanding: a rectangle is added to a room; hallways and doors in the way follow
  {
    let grown = 0, cut = 0, joins = 0, joined = 0, movedIn = 0, no = 0;
    for (let i = 0; i < 24; i++) {
      const dun = DM.generateDungeon({ ...base, levels: i % 4 === 3 ? 2 : 1, hallWidth: 1 + (i % 3), doubleDoors: i % 2 ? 'all' : 'none', hallDoors: ['none', 'less', 'all'][i % 3], layout: ['random', 'ring', 'wide', 'gauntlet'][i % 4], seed: `rooms-expand-${i}` });
      const rng = new DM.Rng(`rooms-expand-${i}`);
      const h = new DM.EditHistory();
      const built = DM.editState(dun);
      for (let t = 0; t < 30; t++) {
        const f = DM.floorView(dun, rng.int(1, DM.levelCount(dun)));
        const r = rng.pick(f.rooms);
        const a = rng.pick(r.cells);
        const b = [a[0] + rng.int(-6, 6), a[1] + rng.int(-6, 6)];
        // which rooms can be walked between, before and after: an expansion never cuts any off
        const linked = (g) => {
          const to = new Map(g.rooms.map((q) => [q.id, q.id]));
          const top = (q) => (to.get(q) === q ? q : top(to.get(q)));
          for (const c of g.connections) for (const q of c.rooms) to.set(top(q), top(c.rooms[0]));
          return g.rooms.map((q) => g.rooms.findIndex((p) => top(p.id) === top(q.id)));
        };
        const linksBefore = linked(f);
        const plan = DM.planExpandRoom(f, r.id, a, b);
        const before = h.snapshot(dun);
        const size = r.cells.length + (plan.joins || []).filter((q) => q !== r).concat(plan.keep !== r.id && plan.ok ? [f.rooms[plan.keep]] : []).reduce((n, q) => n + q.cells.length, 0);
        const nJoins = plan.ok ? plan.joins.length : 0;
        const roomsWere = f.rooms.map((q) => q.cells.map((c) => c.slice()));
        const stairsWere = (dun.stairs || []).length;
        const entrancesWere = dun.entrances.length;
        const label = plan.ok ? Math.min(r.label, ...plan.joins.map((q) => q.label), f.rooms[plan.keep].label) : 0;
        const res = DM.expandRoom(f, r.id, a, b);
        ok(res.ok === plan.ok, `expand #${i}.${t}: the plan and the result differ`);
        if (!res.ok) {
          ok(h.snapshot(dun) === before, `expand #${i}.${t}: a refused expansion changed the dungeon`);
          no++;
          continue;
        }
        checkRooms(dun, `expand #${i}.${t}`);
        const now = DM.floorView(dun, f.level || 1);
        const grownRoom = now.rooms.find((q) => q.label === label);
        ok(now.rooms.length === roomsWere.length - nJoins && res.joined.length === nJoins, `expand #${i}.${t}: ${nJoins} rooms joined, but ${roomsWere.length} rooms became ${now.rooms.length}`);
        ok((dun.stairs || []).length === stairsWere && dun.entrances.length === entrancesWere - res.dropped.entrances, `expand #${i}.${t}: stairs or entrances were lost`);
        joins += nJoins;
        ok(grownRoom.label === label && grownRoom.cells.length === size + res.added && res.added + nJoins > 0, `expand #${i}.${t}: the room did not grow by the squares added`);
        const linksAfter = linked(now);
        const nowRoom = (q) => now.rooms.findIndex((p) => p.cells.some(([x, y]) => x === roomsWere[q][0][0] + res.dx && y === roomsWere[q][0][1] + res.dy));
        linksBefore.forEach((v, q) => ok(linksAfter[nowRoom(q)] === linksAfter[nowRoom(v)], `expand #${i}.${t}: room ${q} was cut off from room ${v}`));
        ok(h.push(dun, 'Expand', before, res), `expand #${i}.${t}: not seen as a change`);
        grown++;
        if (plan.openings.length) cut++;
        joined += plan.doorways.length;
        movedIn += plan.entrances.length;
      }
      while (h.canUndo) h.undo(dun);
      ok(DM.editState(dun) === built, `expand #${i}: undoing did not give the dungeon back`);
    }
    ok(grown > 100 && cut > 20 && joined > 3 && movedIn > 3 && joins > 50, `too little was tried: ${joins} joined, ${grown} expanded, ${cut} hallways cut, ${joined} doorways, ${movedIn} entrances moved, ${no} refused`);
    console.log(`  ${grown} rooms expanded (${no} refused, ${joins} rooms joined): ${cut} took over hallway, ${joined} doors became doorways, ${movedIn} entrances moved out`);

    // the door goes straight out with its wall, in the style it had
    const g = hallFixture();
    DM.addHallway(g, [[3, 1], [4, 1], [5, 1]]);
    const conn = g.connections.find((c) => c.type === 'hall');
    const door = conn.openings.find((o) => o.room === 0);
    const other = conn.openings.find((o) => o.room === 1);
    door.style = 'secret';
    const res = DM.expandRoom(g, 0, [door.x, 0], [door.x + 1, 2]);
    const after = g.connections[0].openings.find((o) => o.room === 0);
    ok(res.ok && after && after.style === 'secret' && after.x === door.x + 1 && after.y === door.y && after.d === door.d, `the door did not move out with the wall: ${JSON.stringify(after)}`);
    // all the way: the other room's door becomes a doorway between the two
    const all = DM.expandRoom(g, 0, [0, 0], [5, 2]);
    ok(all.ok && g.halls.length === 0 && g.connections.length === 1 && g.connections[0].type === 'door' && g.connections[0].openings[0].style === other.style, `closing the gap gave ${JSON.stringify(g.connections)}`);
    ok(!DM.expandRoom(g, 0, [1, 9], [2, 9]).ok && DM.planExpandRoom(g, 0, [0, 0], [1, 1]).same, 'an expansion away from the room, or inside it, was let through');
    ok(!DM.expandRoom(g, 0, [0, 0], [0, 70]).ok, 'a room grew past 60 squares');
    // joining: the lowest number stays, whichever room the drag starts in, with its name (or else the other's)
    g.rooms[1].name = 'Crypt';
    const one = DM.expandRoom(g, 1, [7, 1], [1, 1]);
    ok(one.ok && g.rooms.length === 1 && g.rooms[0].label === 1 && g.rooms[0].name === 'Crypt' && g.rooms[0].cells.length === 27 && one.joined.join() === '2' && g.connections.length === 0 && g.entrances.length === 1, `joining two rooms gave ${JSON.stringify(g.rooms.map((q) => [q.label, q.name, q.cells.length]))}`);
  }

  // stairs: a room with stairs cannot be moved; deleting one takes its stairs, unless they are the only ones
  {
    const dun = DM.generateDungeon({ ...base, levels: 3, levelStairs: 1, seed: 'rooms-stairs' });
    const st = dun.stairs[0];
    const upperView = DM.floorView(dun, st.upper);
    const moved = DM.moveRoom(upperView, st.upperRoom, 1, 0);
    ok(!moved.ok && /stairs/.test(moved.reason), `a room with stairs was moved: ${JSON.stringify(moved).slice(0, 100)}`);
    const gone = DM.deleteRoom(upperView, st.upperRoom);
    ok(!gone.ok && /only ones/.test(gone.reason), `a room with the only stairs was deleted: ${JSON.stringify(gone).slice(0, 120)}`);
    const other = DM.addStair(dun, st.upper, ...(() => {
      for (let y = 0; y < dun.height; y++) for (let x = 0; x < dun.width; x++) if (DM.stairProblem(dun, st.upper, x, y).ok) return [x, y];
      return [0, 0];
    })());
    if (other.ok) {
      const now = dun.stairs.find((s) => s.upper === st.upper && s.letter === st.letter);
      const res = DM.deleteRoom(DM.floorView(dun, st.upper), now.upperRoom);
      if (res.ok) {
        ok(res.removed.stairs.includes(st.letter) && !dun.stairs.some((s) => s.letter === st.letter), `deleting the room of stairs ${st.letter}: they should have gone with it`);
        checkRooms(dun, 'rooms: stairs went with their room');
      } else {
        ok(/only ones/.test(res.reason), `deleting the room of stairs ${st.letter} (with others to use): ${res.reason}`);
      }
    }
  }

  // the only room, and the only entrance
  {
    const one = DM.generateDungeon({ ...base, roomCount: 1, entrances: 1, seed: 'rooms-one' });
    const res = DM.deleteRoom(one, 0);
    ok(!res.ok && /at least one room/.test(res.reason), 'the last room was deleted');
    const two = DM.generateDungeon({ ...base, roomCount: 2, entrances: 1, seed: 'rooms-two' });
    const withEntrance = two.rooms[two.entrances[0].room];
    const res2 = DM.deleteRoom(two, withEntrance.id);
    ok(!res2.ok && /only entrance/.test(res2.reason), `the room with the only entrance was deleted: ${JSON.stringify(res2).slice(0, 100)}`);
  }
  console.log('  done');
}

console.log('== undo and redo');
{
  const ok = (cond, msg) => cond || fail('history', msg);
  const base = { roomCount: 8, avgRoomSize: 20, sizeVariance: 30, entrances: 2, connectionType: 'hall' };
  let steps = 0;
  let shifted = 0;

  // a run of different edits to a dungeon, each recorded: undoing them one by one gives back every state, and redoing them gives back every state again
  for (const levels of [1, 3]) {
    for (let i = 0; i < 8; i++) {
      const dun = DM.generateDungeon({ ...base, levels, levelStairs: 2, seed: `hist-${levels}-${i}` });
      const ctx = `history ${levels} levels, ${i}`;
      const h = new DM.EditHistory();
      const alias = dun; // the dungeon object stays the same one throughout
      const states = [h.snapshot(dun)]; // states[k]: after k edits
      const shifts = [];
      const level = () => 1 + (i % levels);
      const edit = (label, fn) => {
        const before = h.snapshot(dun);
        const res = fn();
        if (!res || res.ok === false) return;
        if (h.push(dun, label, before, res)) {
          states.push(h.snapshot(dun));
          shifts.push({ dx: res.dx || 0, dy: res.dy || 0 });
          steps++;
          if (res.dx || res.dy) shifted++;
        }
      };
      const view = () => DM.floorView(dun, level());
      edit('Change a door', () => {
        const o = view().connections.flatMap((c) => c.openings)[0];
        if (!o) return null;
        o.style = DM.nextDoorStyle(o.style);
        return {};
      });
      edit('Draw a hallway out past the top left', () => {
        const v = view();
        const from = v.rooms[0].cells[0];
        return DM.addHallway(v, [from, ...DM.walkCells(from, [-4, -3])]);
      });
      edit('Name a room', () => {
        view().rooms[1].name = 'Vault';
        return {};
      });
      edit('Delete a hallway', () => (view().halls.length ? DM.deleteHall(view(), view().halls[0].id) : null));
      if (levels > 1) {
        edit('Add stairs', () => {
          for (let y = 0; y < dun.height; y++) for (let x = 0; x < dun.width; x++) if (DM.stairProblem(dun, 1, x, y).ok) return DM.addStair(DM.floorView(dun, 1), 1, x, y);
          return null;
        });
        edit('Regenerate a level', () => DM.regenerateLevel(dun, 2, { seed: `hist-regen-${i}` }));
      }
      ok(h.canUndo && !h.canRedo && h.undoLabel !== '', `${ctx}: the history is not as it should be after the edits`);
      const total = states.length - 1;
      ok(total >= 3, `${ctx}: only ${total} edits were made`);

      // all the way back
      for (let k = total; k >= 1; k--) {
        const res = h.undo(dun);
        ok(res.ok && res.dx === -shifts[k - 1].dx && res.dy === -shifts[k - 1].dy, `${ctx}: undoing step ${k} says ${JSON.stringify(res)}`);
        ok(h.snapshot(dun) === states[k - 1], `${ctx}: undoing step ${k} did not give back the dungeon as it was`);
        ok(dun === alias, `${ctx}: undo made another dungeon object`);
      }
      ok(!h.canUndo && h.canRedo && !h.undo(dun).ok, `${ctx}: at the start there is still something to undo`);
      ok(DM.editState(dun) === DM.editState(DM.generateDungeon({ ...base, levels, levelStairs: 2, seed: `hist-${levels}-${i}` })), `${ctx}: all undone is not the dungeon as it was built`);
      // and forward again
      for (let k = 1; k <= total; k++) {
        const res = h.redo(dun);
        ok(res.ok && res.dx === shifts[k - 1].dx && res.dy === shifts[k - 1].dy, `${ctx}: redoing step ${k} says ${JSON.stringify(res)}`);
        ok(h.snapshot(dun) === states[k], `${ctx}: redoing step ${k} did not give back the dungeon as it was`);
      }
      ok(!h.canRedo && !h.redo(dun).ok, `${ctx}: at the end there is still something to redo`);
      // a new change after undoing drops what could have been redone
      h.undo(dun);
      h.undo(dun);
      ok(h.canRedo, `${ctx}: nothing to redo after undoing`);
      const before = h.snapshot(dun);
      DM.floorView(dun, 1).rooms[0].name = 'New';
      ok(h.push(dun, 'Name a room', before) && !h.canRedo, `${ctx}: a new change did not drop the redo steps`);
      // something that changed nothing is not a step
      ok(!h.push(dun, 'Nothing', h.snapshot(dun)) && !h.push(dun, 'Nothing', undefined), `${ctx}: a change that changed nothing was kept`);
      h.clear();
      ok(!h.canUndo && !h.canRedo && h.undoLabel === '' && h.redoLabel === '', `${ctx}: clear left something`);
    }
  }

  // the history is kept to its limits
  {
    const dun = DM.generateDungeon({ ...base, seed: 'hist-limit' });
    const h = new DM.EditHistory({ limit: 3 });
    for (let k = 0; k < 6; k++) {
      const before = h.snapshot(dun);
      dun.rooms[0].name = `n${k}`;
      h.push(dun, `step ${k}`, before);
    }
    ok(h.undos.length === 3 && h.undoLabel === 'step 5', `a history with a limit of 3 holds ${h.undos.length}, the last being ${h.undoLabel}`);
    const small = new DM.EditHistory({ maxChars: 10 });
    for (let k = 0; k < 4; k++) {
      const before = small.snapshot(dun);
      dun.rooms[0].name = `m${k}`;
      small.push(dun, `step ${k}`, before);
    }
    ok(small.undos.length === 1 && small.undoLabel === 'step 3', 'a history that is too big keeps only the newest step');
  }
  console.log(`  ${steps} edits undone and redone on 16 dungeons, ${shifted} of them moved the map`);
  console.log('  done');
}

console.log('== edit mode');
{
  const fs = require('fs');
  const path = require('path');
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

  // the cycle of states
  if (DM.DOOR_STYLES.join() !== 'door,locked,secret,open') fail('edit', `the door states are [${DM.DOOR_STYLES}], not door / locked / secret / none in that order`);
  for (const s of DM.DOOR_STYLES) {
    let at = s;
    const seen = [];
    for (let i = 0; i < DM.DOOR_STYLES.length; i++) {
      at = DM.nextDoorStyle(at);
      seen.push(at);
    }
    if (at !== s || new Set(seen).size !== DM.DOOR_STYLES.length) fail('edit', `cycling from ${s} does not visit every state once and come back: ${seen}`);
    if (!DM.DOOR_LABELS[s]) fail('edit', `door state ${s} has no name`);
  }
  if (DM.nextDoorStyle('door') !== 'locked' || DM.nextDoorStyle('locked') !== 'secret' || DM.nextDoorStyle('secret') !== 'open' || DM.nextDoorStyle('open') !== 'door') fail('edit', 'the cycle is not door → locked → secret → none → door');
  if (DM.nextDoorStyle('nonsense') !== 'door' || DM.nextDoorStyle(undefined) !== 'door') fail('edit', 'a state nobody knows should go to a plain door');
  // whatever the generator makes can be edited: every opening starts in a state the cycle knows
  const editBase = { avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: 'hall', connectionRandomness: 14 };
  const made = DM.generateDungeon({ ...editBase, roomCount: 14, seed: 'edit-mode', hallDoors: 'less' });
  for (const c of made.connections) for (const o of c.openings) if (!DM.DOOR_STYLES.includes(o.style)) fail('edit', `the generator made an opening in state ${o.style}`);
  // "was anything changed?" is the same text unless a door really differs, and a full cycle changes nothing
  const before = DM.editState(made);
  const first = made.connections.find((c) => c.openings.length > 0).openings[0];
  const startStyle = first.style;
  first.style = DM.nextDoorStyle(first.style);
  if (DM.editState(made) === before) fail('edit', 'a door was changed but the dungeon looks unedited');
  for (let i = 1; i < DM.DOOR_STYLES.length; i++) first.style = DM.nextDoorStyle(first.style);
  if (first.style !== startStyle || DM.editState(made) !== before) fail('edit', 'cycling a door all the way round should leave the dungeon unedited');

  // the renderer, on a stand-in for the canvas: real clicks, drags and hover go through its own handlers
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: (t, k, v) => ((t[k] = v), true) });
  class FakePath {
    constructor() {
      this.ops = [];
    }
    moveTo(x, y) {
      this.ops.push(['m', x, y]);
    }
    lineTo(x, y) {
      this.ops.push(['l', x, y]);
    }
    rect() {}
  }
  globalThis.Path2D = FakePath;
  globalThis.window = { devicePixelRatio: 1, addEventListener() {} };
  globalThis.requestAnimationFrame = (cb) => (cb(), 0); // draw at once, so drawing code is run too
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
  require('../src/render.js');

  const handlers = {};
  const classes = new Set();
  const canvas = {
    width: 900,
    height: 700,
    clientWidth: 900,
    clientHeight: 700,
    getContext: () => ctx,
    addEventListener: (type, fn) => (handlers[type] = fn),
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
  };
  const renderer = new DM.DungeonRenderer(canvas);
  const dungeon = DM.generateDungeon({ ...editBase, roomCount: 16, seed: 'edit-click', hallDoors: 'less', entrances: 3 });
  renderer.setDungeon(dungeon);
  const changes = [];
  renderer.onDoorChange = (c) => changes.push(c);

  const openings = dungeon.connections.flatMap((c) => c.openings);
  if (renderer.model.edits.length !== openings.length) fail('edit', `${renderer.model.edits.length} doors can be edited, the dungeon has ${openings.length} openings between rooms`);
  for (const e of dungeon.entrances) if (renderer.model.edits.some((t) => t.x === e.x && t.y === e.y && t.d === e.d)) fail('edit', 'an entrance can be edited');
  const sum = (o) => o.door + o.locked + o.secret + o.open;
  if (sum(renderer.doorCounts()) !== openings.length) fail('edit', 'doorCounts does not count every opening');

  const where = (t) => ({ clientX: t.cx * renderer.view.scale + renderer.view.tx, clientY: t.cy * renderer.view.scale + renderer.view.ty });
  const press = (pos, ...moves) => {
    handlers.pointerdown({ pointerId: 1, ...pos });
    for (const m of moves) handlers.pointermove({ pointerId: 1, ...m });
    handlers.pointerup({ pointerId: 1, ...(moves.length ? moves[moves.length - 1] : pos) });
  };
  // is there wall on this door's edge?
  const hasWall = (t, rr = renderer) => {
    const horizontal = t.d === 0 || t.d === 2;
    const ops = rr.model.wallPath.ops;
    for (let i = 0; i + 1 < ops.length; i += 2) {
      const [, ax, ay] = ops[i];
      const [, bx, by] = ops[i + 1];
      if (horizontal ? ay === t.cy && by === t.cy && ax <= t.cx - 0.5 && bx >= t.cx + 0.5 : ax === t.cx && bx === t.cx && ay <= t.cy - 0.5 && by >= t.cy + 0.5) return true;
    }
    return false;
  };
  const target = renderer.model.edits[0];
  const opening = target.opening;
  const start = opening.style;

  // not in edit mode: a click is only a click
  press(where(target));
  if (opening.style !== start || changes.length) fail('edit', 'a click changed a door while edit mode was off');
  renderer.setEditMode(true);
  if (!classes.has('editing')) fail('edit', 'the map does not show that edit mode is on');
  // a click on bare ground changes nothing
  press({ clientX: 2, clientY: 2 });
  if (opening.style !== start || changes.length) fail('edit', 'a click away from every door changed a door');
  // a drag that starts on a door pans the map and leaves the door alone
  const view0 = { ...renderer.view };
  const here = where(target);
  press(here, { clientX: here.clientX + 40, clientY: here.clientY + 15 });
  if (opening.style !== start || changes.length) fail('edit', 'dragging across a door changed it');
  if (renderer.view.tx !== view0.tx + 40 || renderer.view.ty !== view0.ty + 15) fail('edit', 'dragging in edit mode does not pan');
  renderer.view = { ...view0 }; // back where it was
  // a click that wobbles a little is still a click, and does not slide the map
  press(where(target), { clientX: where(target).clientX + 2, clientY: where(target).clientY + 1 });
  if (changes.length !== 1 || changes[0].opening !== opening) fail('edit', 'a click with a little wobble was not taken as a click');
  if (renderer.view.tx !== view0.tx || renderer.view.ty !== view0.ty) fail('edit', 'a click moved the map');
  opening.style = start; // (put it back, and carry on from the first state)
  changes.length = 0;
  renderer.refreshDoors();

  // clicks go round the four states: what is drawn changes with each
  const builtText = DM.editState(dungeon);
  const stylesBefore = openings.map((o) => o.style);
  const states = [];
  for (let i = 0; i < 4; i++) {
    press(where(target));
    const door = renderer.model.doors.some((d) => d.x === target.x && d.y === target.y && d.d === target.d);
    const locked = renderer.model.doors.some((d) => d.x === target.x && d.y === target.y && d.d === target.d && d.locked);
    const secret = renderer.model.secrets.some((s) => s.x === target.x && s.y === target.y && s.d === target.d);
    states.push({ style: opening.style, door, locked, secret, wall: hasWall(target) });
  }
  const expectAt = (i, want) => {
    const got = states[i];
    for (const k of Object.keys(want)) if (got[k] !== want[k]) fail('edit', `after click ${i + 1} (${got.style}): ${k} is ${got[k]}, should be ${want[k]}`);
  };
  const order = [];
  for (let s = start, i = 0; i < 4; i++) order.push((s = DM.nextDoorStyle(s)));
  if (states.map((s) => s.style).join() !== order.join()) fail('edit', `clicks gave ${states.map((s) => s.style)}, not ${order}`);
  order.forEach((style, i) => {
    if (style === 'door') expectAt(i, { door: true, locked: false, secret: false, wall: false });
    if (style === 'locked') expectAt(i, { door: true, locked: true, secret: false, wall: false });
    if (style === 'secret') expectAt(i, { door: false, locked: false, secret: true, wall: true }); // looks like a wall, with an S on it
    if (style === 'open') expectAt(i, { door: false, locked: false, secret: false, wall: false }); // a gap, nothing in it
  });
  if (changes.length !== 4 || changes.some((c, i) => c.to !== order[i] || c.from !== (i ? order[i - 1] : start))) fail('edit', 'the change notices are not one per click, with the state it left and the one it went to');
  if (opening.style !== start || DM.editState(dungeon) !== builtText) fail('edit', 'four clicks should come back to the state the door started in, and so to a dungeon with no edits');
  // the counts follow the doors, and the other doors are untouched
  press(where(target)); // one more click: now in the state after `start`
  const counts = renderer.doorCounts();
  if (sum(counts) !== openings.length || counts[opening.style] < 1) fail('edit', 'doorCounts did not follow a click');
  if (opening.style !== DM.nextDoorStyle(start)) fail('edit', 'a fifth click should give the state after the first');
  if (openings.some((o, i) => o !== opening && o.style !== stylesBefore[i])) fail('edit', 'a click changed another door');

  // a right click takes the door out for good (the wall is solid again); it does not click, pan or bring up the browser's menu
  {
    const saved = changes.splice(0);
    const viewKeep = { ...renderer.view };
    const copy = JSON.parse(JSON.stringify(dungeon));
    renderer.setDungeon(copy);
    renderer.view = { ...viewKeep };
    let prevented = 0;
    const rightClick = (pos) => {
      handlers.pointerdown({ pointerId: 1, button: 2, ...pos });
      handlers.pointerup({ pointerId: 1, button: 2, ...pos });
      handlers.contextmenu({ button: 2, ...pos, preventDefault: () => prevented++ });
    };
    // one of each: a secret door, a plain door and an archway, in turn
    const picks = [];
    for (const style of ['secret', 'door', 'open']) {
      const t = renderer.model.edits.find((e) => e.opening.style === style) || renderer.model.edits.find((e) => !picks.includes(e.opening));
      picks.push(t.opening);
      const n = renderer.model.edits.length;
      const sum0 = sum(renderer.doorCounts());
      const open = t.opening;
      const at = { x: t.x, y: t.y, d: t.d, cx: t.cx, cy: t.cy };
      const was = open.style;
      const viewR = { ...renderer.view };
      rightClick(where(at));
      if (renderer.model.edits.length !== n - 1 || copy.connections.some((c) => c.openings.includes(open)) || renderer.model.edits.some((e) => e.opening === open)) fail('edit', `a right click on a ${was} door did not take the opening out`);
      if (changes.length < 1 || changes[changes.length - 1].removed !== true || changes[changes.length - 1].from !== was || changes[changes.length - 1].to !== null || changes[changes.length - 1].opening !== open) fail('edit', `the change notice for a removed door is ${JSON.stringify(changes[changes.length - 1])}`);
      if (sum(renderer.doorCounts()) !== sum0 - 1) fail('edit', 'the door counts did not follow a removed door');
      if (renderer.model.doors.some((d) => !d.entrance && d.x === at.x && d.y === at.y && d.d === at.d) || renderer.model.secrets.some((e) => e.x === at.x && e.y === at.y && e.d === at.d)) fail('edit', 'a door taken out is still drawn');
      if (!hasWall(at, renderer)) fail('edit', `there is no wall where a ${was} door was taken out`);
      if (JSON.stringify(renderer.view) !== JSON.stringify(viewR)) fail('edit', 'a right click moved the map');
      checkEdited(copy, `after taking out a ${was} door`);
    }
    if (prevented !== 3) fail('edit', `the browser's menu came up ${3 - prevented} times`);
    const left = changes.length;
    rightClick(where({ cx: -5, cy: -5 })); // where there is no door: nothing, and still no menu
    if (changes.length !== left || prevented !== 4) fail('edit', 'a right click away from every door changed something, or let the menu through');
    renderer.setDungeon(dungeon);
    renderer.view = { ...viewKeep };
    changes.length = 0;
    changes.push(...saved);
  }

  // hovering shows which door a click would change
  renderer._hover = null;
  handlers.pointermove({ ...where(target) });
  if (!renderer._hover || renderer._hover.opening !== opening || !classes.has('over-door')) fail('edit', 'the door under the pointer is not picked out');
  handlers.pointermove({ clientX: 2, clientY: 2 });
  if (renderer._hover || classes.has('over-door')) fail('edit', 'the pointer left the door but it is still picked out');

  // a picture never shows the rings of edit mode, and its key names locked and secret doors only if there are some
  const swatches = [];
  const drawSwatch = renderer._drawSwatch.bind(renderer);
  renderer._drawSwatch = (c, kind, ...rest) => (swatches.push(kind), drawSwatch(c, kind, ...rest));
  let rings = 0;
  const drawMarks = renderer._drawEditMarks.bind(renderer);
  renderer._drawEditMarks = (...a) => (rings++, drawMarks(...a));
  const keyOf = () => {
    swatches.length = 0;
    rings = 0; // (the screen was drawn again by the changes, with rings; only the picture is looked at)
    if (!renderer.exportImage({ legend: true, caption: 'x' })) fail('edit', 'no picture was made');
    return swatches.slice();
  };
  for (const o of openings) o.style = 'door';
  renderer.refreshDoors();
  let key = keyOf();
  if (key.includes('locked') || key.includes('secret') || !key.includes('door')) fail('edit', `the key of a map with only plain doors is [${key}]`);
  if (rings) fail('edit', 'a picture of the map was drawn with the rings of edit mode on it');
  openings[0].style = 'locked';
  openings[1].style = 'secret';
  renderer.refreshDoors();
  key = keyOf();
  if (!key.includes('locked') || !key.includes('secret')) fail('edit', `the key of a map with a locked and a secret door is [${key}]`);
  // a room with an encounter has crossed swords beside its number, on the map and in the key, clear of treasure at its right
  if (key.includes('encounter')) fail('edit', 'the key names encounters on a map that has none');
  {
    const swords = [];
    const drawSwords = renderer._drawSwords;
    renderer._drawSwords = (c, x, y, r, halo) => swords.push({ x, y, r, halo });
    const label = renderer.model.labels.find((l) => {
      const has = (dx) => l.room.cells.some(([x, y]) => x === l.room.labelCell[0] + dx && y === l.room.labelCell[1]);
      return has(-2) && has(-1) && has(1) && has(2);
    });
    const { room } = label;
    const kept = { encounter: room.encounter, treasure: room.treasure };
    room.encounter = { ok: true };
    room.treasure = [];
    key = keyOf();
    if (!key.includes('encounter')) fail('edit', 'the key does not name the encounter');
    if (swords.filter((s) => s.halo).length !== 1 || swords.filter((s) => !s.halo).length !== 1) fail('edit', `one encounter drew swords ${swords.length} times, not once on the map and once in the key`);
    if (!(renderer._swordsPlace(label, null).x > label.x)) fail('edit', 'the swords should be at the right of the number');
    room.treasure = [1, 2].map((dx) => ({ x: room.labelCell[0] + dx, y: room.labelCell[1] }));
    if (!(renderer._swordsPlace(label, null).x < label.x)) fail('edit', 'the swords should go to the left of the number when there is treasure at its right');
    for (const k of Object.keys(kept)) if (kept[k] === undefined) delete room[k]; else room[k] = kept[k];
    renderer._drawSwords = drawSwords;
  }
  if (rings) fail('edit', 'a picture of the map was drawn with the rings of edit mode on it');
  rings = 0;
  renderer.draw(); // (and the screen does show them)
  if (!rings) fail('edit', 'edit mode draws no rings round the doors');
  renderer.setEditMode(false);
  if (classes.has('editing')) fail('edit', 'leaving edit mode left the map marked as editing');
  const ringsBefore = rings;
  renderer.draw();
  if (rings !== ringsBefore) fail('edit', 'the rings are still drawn after leaving edit mode');
  // a new dungeon starts clean, with nothing of the old doors hovered
  renderer.setDungeon(DM.generateDungeon({ ...editBase, roomCount: 6, seed: 'edit-new' }));
  if (renderer._hover) fail('edit', 'a new dungeon kept the old hovered door');

  // the hallway tools, on a small dungeon whose squares are easy to point at
  {
    const stub = () => {
      const h = {};
      const cl = new Set();
      return {
        handlers: h,
        classes: cl,
        canvas: {
          width: 900,
          height: 700,
          clientWidth: 900,
          clientHeight: 700,
          getContext: () => ctx,
          addEventListener: (type, fn) => (h[type] = fn),
          setPointerCapture() {},
          getBoundingClientRect: () => ({ left: 0, top: 0 }),
          classList: { add: (c) => cl.add(c), remove: (c) => cl.delete(c), toggle: (c, on) => (on ? cl.add(c) : cl.delete(c)) },
        },
      };
    };
    const hc = stub();
    const r = new DM.DungeonRenderer(hc.canvas);
    const fx = hallFixture();
    r.setDungeon(fx);
    const notices = [];
    r.onLayoutChange = (n) => notices.push(n);
    r.view = { scale: 40, tx: 200, ty: 200 };
    // where square (x, y) is on the screen, and a pointer event there
    const at = (x, y) => ({ clientX: r.view.tx + (x + 0.5) * r.view.scale, clientY: r.view.ty + (y + 0.5) * r.view.scale });
    const ev = (pos, extra) => ({ pointerId: 1, button: 0, ...pos, ...extra });
    const drag = (cells, extra) => {
      hc.handlers.pointerdown(ev(at(...cells[0]), extra));
      for (const c of cells.slice(1)) hc.handlers.pointermove(ev(at(...c), extra));
      hc.handlers.pointerup(ev(at(...cells[cells.length - 1]), extra));
    };
    const roomScreen = () => [fx.rooms[0].cells[0][0] * r.view.scale + r.view.tx, fx.rooms[0].cells[0][1] * r.view.scale + r.view.ty];
    const ok = (cond, msg) => cond || fail('edit', msg);
    const spy = (name) => {
      const orig = r[name].bind(r);
      const s = { calls: 0 };
      r[name] = (...a) => (s.calls++, orig(...a));
      return s;
    };
    const marks = spy('_drawEditMarks');
    const hallDraw = spy('_drawHallEditing');
    const fitted = spy('fit');

    // not in edit mode, and with the door tool, a drag only pans
    drag([[3, 1], [5, 1]]);
    ok(fx.halls.length === 0 && !r._stroke, 'a drag drew a hallway outside edit mode');
    r.setEditMode(true);
    drag([[3, 1], [5, 1]]);
    ok(fx.halls.length === 0, 'a drag drew a hallway with the door tool');
    r.view = { scale: 40, tx: 200, ty: 200 };

    // the draw tool: a drag over squares makes a hallway, shown as it will be while it is dragged
    r.setEditTool('draw');
    marks.calls = 0;
    ok(hc.classes.has('tool-draw'), 'the draw tool has no cross-hair cursor');
    hc.handlers.pointerdown(ev(at(3, 1)));
    ok(r._stroke && r._stroke.plan.floor.length === 1, 'pressing with the draw tool did not start a hallway');
    hc.handlers.pointermove(ev(at(5, 1)));
    ok(r._stroke.plan.floor.length === 3 && r._stroke.plan.openings.length === 2, `the hallway being drawn shows ${r._stroke.plan.floor.length} squares and ${r._stroke.plan.openings.length} doors`);
    const hallDrawsBefore = hallDraw.calls;
    r.draw();
    ok(hallDraw.calls > hallDrawsBefore, 'the hallway being drawn is not drawn');
    // a picture made now has neither the hallway being drawn nor the tool marks
    hallDraw.calls = 0;
    r.exportImage({ legend: true, caption: 'x' });
    ok(hallDraw.calls === 0 && r._stroke, 'a picture of the map showed the hallway being drawn, or ended it');
    hc.handlers.pointerup(ev(at(5, 1)));
    ok(fx.halls.length === 1 && JSON.stringify(fx.halls[0].rooms) === '[0,1]' && !r._stroke, 'releasing did not make the hallway');
    ok(notices.length === 1 && notices[0].kind === 'draw' && notices[0].dx === 0 && notices[0].dy === 0, `the change notice for drawing is ${JSON.stringify(notices)}`);
    ok(r.model.edits.length === 2 && r.model.doors.length === 3, 'the new doors are not drawn and editable'); // (3 = the entrance and two new doors)
    // the walls are open where the new doors are
    ok(!hasWall(r.model.edits[0], r) && !hasWall(r.model.edits[1], r), 'a wall is still there where a hallway door was made');
    ok(marks.calls === 0, 'the door rings were drawn while the draw tool was picked');

    // Escape drops a hallway being drawn; Space held, or the middle button, pans instead of drawing
    hc.handlers.pointerdown(ev(at(4, 0)));
    r._key({ code: 'Escape' }, true);
    hc.handlers.pointerup(ev(at(4, 0)));
    ok(fx.halls[0].cells.length === 3, 'Escape did not drop the hallway being drawn');
    hc.handlers.pointerenter({});
    r._key({ code: 'Space', target: {}, preventDefault() {} }, true);
    ok(!hc.classes.has('tool-draw'), 'the cross-hair stays while Space is held');
    const view1 = { ...r.view };
    hc.handlers.pointerdown(ev(at(4, 0)));
    ok(!r._stroke, 'a hallway was started with Space held');
    hc.handlers.pointermove(ev({ clientX: at(4, 0).clientX + 30, clientY: at(4, 0).clientY + 10 }));
    hc.handlers.pointerup(ev({ clientX: at(4, 0).clientX + 30, clientY: at(4, 0).clientY + 10 }));
    ok(r.view.tx === view1.tx + 30 && r.view.ty === view1.ty + 10 && fx.halls[0].cells.length === 3, 'dragging with Space held did not pan');
    r._key({ code: 'Space', target: {}, preventDefault() {} }, false);
    ok(hc.classes.has('tool-draw'), 'the cross-hair did not come back when Space was let go');
    r.view = { ...view1 };
    hc.handlers.pointerdown(ev(at(4, 0), { button: 1 }));
    ok(!r._stroke, 'a hallway was started with the middle button');
    hc.handlers.pointerup(ev(at(4, 0), { button: 1 }));
    // quick clicks are not for fitting the map
    hc.handlers.dblclick({ clientX: at(4, 0).clientX, clientY: at(4, 0).clientY });
    ok(fitted.calls === 0, 'a double-click fitted the map while drawing');

    // a branch that goes past the top of the map: it grows, and the picture stays where it was
    const screen1 = roomScreen();
    drag([[4, 1], [4, 0], [4, -1], [4, -2]]);
    ok(fx.height === 5 && fx.halls.length === 1 && notices[1].dy === 2, `the branch gave ${fx.width} x ${fx.height}, ${fx.halls.length} halls, ${JSON.stringify(notices[1])}`);
    const screen2 = roomScreen();
    ok(Math.abs(screen2[0] - screen1[0]) < 1e-9 && Math.abs(screen2[1] - screen1[1]) < 1e-9, `the picture moved when the map grew: ${screen1} -> ${screen2}`);

    // right-click with the same tool: the hallway under the pointer is picked out (the cross-hair stays), and a right click deletes its stretch
    let prevented = 0;
    const rightClick = (x, y) => {
      hc.handlers.pointerdown(ev(at(x, y), { button: 2 }));
      hc.handlers.pointerup(ev(at(x, y), { button: 2 }));
      hc.handlers.contextmenu({ ...ev(at(x, y), { button: 2 }), preventDefault: () => prevented++ });
    };
    ok(hc.classes.has('tool-draw'), 'the cross-hair went from the draw tool');
    hc.handlers.pointermove(ev(at(4, 1)));
    ok(r._hoverStretch && r._hoverStretch.length === 3 && hc.classes.has('tool-draw'), 'the stretch under the pointer is not picked out');
    hc.handlers.pointermove(ev(at(0, 0)));
    ok(!r._hoverStretch, 'a stretch is picked out where there is no hallway');
    hc.handlers.pointermove(ev(at(4, 1)));
    // the right button neither draws nor pans, and a stroke has no stretch picked out
    const view2 = { ...r.view };
    hc.handlers.pointerdown(ev(at(4, 1), { button: 2 }));
    ok(!r._stroke && !r._drag, 'the right button started a stroke or a pan');
    hc.handlers.pointerup(ev(at(4, 1), { button: 2 }));
    ok(fx.halls[0].cells.length === 6 && JSON.stringify(r.view) === JSON.stringify(view2) && notices.length === 2, 'the right button on its own changed something');
    rightClick(4, 1);
    ok(prevented === 1 && fx.halls.length === 1 && fx.halls[0].cells.length === 3 && fx.height === 3 && notices[2].kind === 'erase' && notices[2].dy === -2, `a right click deleted the wrong thing: ${fx.halls[0].cells.length} squares, height ${fx.height}, ${JSON.stringify(notices[2])}`);
    const screen3 = roomScreen();
    ok(Math.abs(screen3[1] - screen2[1]) < 1e-9, 'the picture moved when the map shrank back');
    rightClick(0, 0); // where there is nothing: no change, and still no menu
    ok(notices.length === 3 && prevented === 2, 'a right click on nothing deleted something, or let the menu through');
    hc.handlers.dblclick({ clientX: 1, clientY: 1 });
    ok(fitted.calls === 0, 'a double-click fitted the map with the hallway tool');
    r.setEditTool('door');
    hc.handlers.dblclick({ clientX: 1, clientY: 1 });
    ok(fitted.calls === 1, 'a double-click on bare ground no longer fits the map with the door tool');
    // the door rings are back with the door tool, the tools are gone when edit mode is
    marks.calls = 0;
    r.draw();
    ok(marks.calls === 1, 'the door rings are not drawn with the door tool');
    r.setEditMode(false);
    r.setEditTool('draw');
    ok(!hc.classes.has('tool-draw') && !hc.classes.has('over-hall'), 'a tool cursor is shown outside edit mode');
    // a changed dungeon still draws (the model was rebuilt from it)
    r.setEditMode(true);
    r.setEditTool('draw');
    drag([[4, 0], [4, -1]]);
    r.setDungeon(fx);
    r.draw();
    checkEdited(fx, 'after the tool tests');
    r.setEditMode(false);

    // Shift-drag expands a room, from inside it or from outside into it
    {
      const g = hallFixture();
      r.setDungeon(g);
      r.view = { scale: 40, tx: 200, ty: 200 };
      r.setEditMode(true);
      r.setEditTool('room');
      const changes = [];
      const notes = [];
      r.onRoomChange = (n) => changes.push(n);
      r.onNote = (t) => notes.push(t);
      const shift = { shiftKey: true };
      hc.handlers.pointermove(ev(at(7, 1), shift));
      ok(/Drag to expand room 2/.test(r._roomTip().text), 'the tag does not say that Shift-drag expands');
      r._key({ key: 'Shift', code: 'ShiftLeft' }, false);
      ok(/Drag to move room 2/.test(r._roomTip().text), 'letting go of Shift did not change the tag');
      const sdrag = (cells) => {
        hc.handlers.pointerdown(ev(at(...cells[0]), shift));
        for (const c of cells.slice(1)) hc.handlers.pointermove(ev(at(...c), shift));
        r.draw();
      };
      const up = (c) => hc.handlers.pointerup(ev(at(...c), shift));
      sdrag([[6, 0], [8, 4]]);
      ok(r._growDrag && r._growDrag.plan.ok && /Expand room 2 by 6 squares/.test(r._roomTip().text), `the expansion shown is ${JSON.stringify(r._roomTip())}`);
      up([8, 4]);
      ok(g.rooms.length === 2 && g.rooms[1].bbox.h === 5 && g.rooms[1].kind === 'rect' && changes.length === 1 && changes[0].kind === 'expand' && !r._growDrag, `expanding from inside gave ${JSON.stringify(g.rooms[1].bbox)}`);
      // from outside: no room until the drag reaches one
      sdrag([[2, 5], [1, 4]]);
      ok(r._growDrag.id === null && /Drag into a room/.test(r._roomTip().text), 'a drag that has reached no room does not say so');
      hc.handlers.pointermove(ev(at(1, 2), shift));
      ok(r._growDrag.id === 0 && /Expand room 1 by 6 squares/.test(r._roomTip().text), `joining a room shows ${JSON.stringify(r._roomTip())}`);
      up([1, 2]);
      ok(g.rooms[0].cells.length === 15 && g.rooms[0].kind === 'irregular' && changes.length === 2, `expanding from outside gave ${g.rooms[0].cells.length} squares`);
      sdrag([[7, 1], [2, 1]]);
      ok(/Join room 2 to room 1/.test(r._roomTip().text), `joining shows ${JSON.stringify(r._roomTip())}`);
      r._key({ code: 'Escape' }, true);
      up([2, 1]);
      // a join that would delete an encounter asks first; one that would not, does not (nor for a check that came up empty)
      {
        const asked = [];
        let answer = null;
        r.confirmJoin = (q) => {
          asked.push(q);
          return { then: (f) => (answer = f) };
        };
        const before = JSON.stringify(g.rooms.map((q) => q.cells));
        g.rooms[0].encounter = { ok: true, creatures: [{ count: 1, name: 'Ogre' }] };
        g.rooms[1].encounter = { ok: true, creatures: [{ count: 4, name: 'Goblin' }], treasure: { kind: 'hoard' } };
        g.rooms[1].notes = 'a trapdoor';
        sdrag([[7, 1], [2, 1]]);
        up([2, 1]);
        ok(asked.length === 1 && asked[0].losses.join('|') === 'the encounter in room 2 (4× Goblin) and its loot|the notes of room 2', `the join asked ${JSON.stringify(asked.map((q) => q.losses))}`);
        answer(false);
        ok(JSON.stringify(g.rooms.map((q) => q.cells)) === before && changes.length === 2 && g.rooms[1].encounter, 'Cancel did not leave the rooms alone');
        const copy = JSON.parse(JSON.stringify(g));
        const plan = DM.planExpandRoom(copy, 1, [7, 1], [2, 1]);
        delete copy.rooms[1].notes;
        copy.rooms[1].encounter = { ok: false, type: 'Combat' };
        copy.rooms[1].name = 'Crypt';
        ok(plan.ok && DM.joinLosses(DM.planExpandRoom(copy, 1, [7, 1], [2, 1])).length === 0, 'a join that deletes only a number and a name would ask');
        const was = JSON.stringify(g);
        sdrag([[7, 1], [2, 1]]);
        up([2, 1]);
        answer(true);
        ok(g.rooms.length === 1 && g.rooms[0].encounter.creatures[0].name === 'Ogre' && changes.length === 3 && changes[2].joined.join() === '2', 'Continue did not join the rooms');
        Object.assign(g, JSON.parse(was));
        for (const q of g.rooms) {
          delete q.encounter;
          delete q.notes;
        }
        changes.pop();
        r.confirmJoin = null;
        r.refreshModel({ moved: true });
      }
      sdrag([[4, 4], [4, 5]]);
      up([4, 5]);
      ok(changes.length === 2 && /reach/.test(notes[notes.length - 1]), 'a Shift-drag over bare ground did something');
      sdrag([[7, 1]]);
      up([7, 1]);
      ok(changes.length === 2 && notes.length === 1, 'a Shift-click did something');
      sdrag([[7, 1], [7, 7]]);
      r._key({ code: 'Escape' }, true);
      up([7, 7]);
      ok(changes.length === 2 && !r._growDrag, 'Escape did not drop the expansion');
      r.setEditMode(false);
    }

    // the room tools: draw a rectangle, move a room, delete a room
    {
      const g = hallFixture(); // two 3 x 3 rooms, (0,0) and (6,0), with the entrance E1 in the west wall of the first
      r.setDungeon(g);
      r.view = { scale: 40, tx: 200, ty: 200 };
      r.setEditMode(true);
      const changes = [];
      const notes = [];
      r.onRoomChange = (n) => changes.push(n);
      r.onNote = (t) => notes.push(t);
      r.beforeEdit = () => 'token';
      const hint = hallDraw.calls;

      // draw: a drag from corner to corner shows the room as it will be, and letting go makes it (below the map, so the map grows)
      r.setEditTool('room');
      ok(hc.classes.has('tool-draw'), 'the room tool has no cross-hair cursor');
      hc.handlers.pointerdown(ev(at(1, 4)));
      hc.handlers.pointermove(ev(at(3, 5)));
      ok(r._roomDrag && r._roomDrag.plan.ok && r._roomDrag.plan.cells.length === 6 && /New room 3×2 \(15×10 ft\)/.test(r._roomTip().text), 'the room being drawn is not shown with its size');
      r.draw();
      ok(hallDraw.calls > hint, 'the room being drawn is not drawn');
      hallDraw.calls = 0;
      r.exportImage({ legend: true, caption: 'x' });
      ok(r._roomDrag, 'a picture of the map ended the room being drawn');
      hc.handlers.pointerup(ev(at(3, 5)));
      ok(g.rooms.length === 3 && g.rooms[2].label === 3 && g.rooms[2].id === 2 && g.height === 6 && !r._roomDrag, 'releasing did not make the room');
      ok(changes.length === 1 && changes[0].kind === 'add' && changes[0].token === 'token' && changes[0].dx === 0 && changes[0].room === g.rooms[2], `the change notice for a room is ${JSON.stringify(changes[0])}`);
      // a rectangle that runs into a room: nothing is made, and the page is told why
      drag([[4, 1], [7, 1]]);
      ok(g.rooms.length === 3 && notes.length === 1 && /already part of room 2/.test(notes[0]), `drawing over a room said ${JSON.stringify(notes)}`);
      // a click on bare ground makes nothing
      drag([[4, 1]]);
      ok(g.rooms.length === 3 && changes.length === 1, 'a click on bare ground made a room');
      // Escape drops it
      hc.handlers.pointerdown(ev(at(5, 4)));
      hc.handlers.pointermove(ev(at(5, 5)));
      r._key({ code: 'Escape' }, true);
      hc.handlers.pointerup(ev(at(5, 5)));
      ok(g.rooms.length === 3 && !r._roomDrag, 'Escape did not drop the room being drawn');
      // Space held pans instead
      hc.handlers.pointerenter({});
      r._key({ code: 'Space', target: {}, preventDefault() {} }, true);
      hc.handlers.pointerdown(ev(at(5, 4)));
      ok(!r._roomDrag, 'a room was started with Space held');
      hc.handlers.pointerup(ev(at(5, 4)));
      r._key({ code: 'Space', target: {}, preventDefault() {} }, false);

      // move: the room under the pointer is picked out (and the cross-hair goes), and a drag that starts on it carries it
      hc.handlers.pointermove(ev(at(7, 1)));
      ok(r._hoverRoom === g.rooms[1] && hc.classes.has('over-hall') && !hc.classes.has('tool-draw') && /Drag to move room 2/.test(r._roomTip().text), 'the room under the pointer is not picked out');
      hc.handlers.pointermove(ev(at(4, 1)));
      ok(!r._hoverRoom && !hc.classes.has('over-hall') && hc.classes.has('tool-draw'), 'a room is picked out where there is none, or the cross-hair is missing');
      hc.handlers.pointerdown(ev(at(7, 1)));
      hc.handlers.pointermove(ev(at(7, 4)));
      ok(r._moveDrag && r._moveDrag.plan.ok && /Move room 2/.test(r._roomTip().text), 'the room being moved is not shown');
      r.draw();
      hc.handlers.pointerup(ev(at(7, 4)));
      ok(g.rooms[1].bbox.y === 3 && g.rooms[1].cells[0][1] === 3 && changes.length === 2 && changes[1].kind === 'move' && !r._moveDrag, `moving room 2 gave ${JSON.stringify(g.rooms[1].bbox)}`);
      // onto another room: refused, with the reason, and nothing changes
      const before = JSON.stringify(g.rooms);
      drag([[7, 4], [1, 4]]);
      ok(JSON.stringify(g.rooms) === before && changes.length === 2 && /in the way/.test(notes[notes.length - 1]), `moving onto a room said ${JSON.stringify(notes[notes.length - 1])}`);
      // a click moves nothing
      drag([[7, 4]]);
      ok(changes.length === 2, 'a click moved a room');

      // delete: with the room tool a right click on a room takes it away (the rest are renumbered); the room with the only entrance stays
      let prevented = 0;
      const rightClick = (x, y) => {
        hc.handlers.pointerdown(ev(at(x, y), { button: 2 }));
        hc.handlers.pointerup(ev(at(x, y), { button: 2 }));
        hc.handlers.contextmenu({ ...ev(at(x, y), { button: 2 }), preventDefault: () => prevented++ });
      };
      hc.handlers.pointermove(ev(at(7, 4)));
      ok(r._hoverRoom === g.rooms[1] && /Drag to move room 2 · right-click to delete/.test(r._roomTip().text), 'the room to delete is not picked out');
      hc.handlers.pointermove(ev(at(4, 1)));
      ok(!r._hoverRoom && !r._roomTip(), 'a room is picked out where there is none');
      hc.handlers.pointermove(ev(at(1, 1)));
      ok(/Drag to move room 1 · it stays: it has the only entrance/.test(r._roomTip().text), `the tag over the room with the only entrance says ${r._roomTip().text}`);
      r.draw();
      // the right button neither draws nor pans
      const view4 = { ...r.view };
      hc.handlers.pointerdown(ev(at(4, 1), { button: 2 }));
      ok(!r._roomDrag && !r._drag, 'the right button started a drag');
      hc.handlers.pointerup(ev(at(4, 1), { button: 2 }));
      ok(JSON.stringify(r.view) === JSON.stringify(view4) && g.rooms.length === 3, 'the right button changed the view');
      // left clicks do not delete
      drag([[2, 4]]);
      ok(g.rooms.length === 3, 'a left click deleted a room');
      rightClick(1, 1);
      ok(g.rooms.length === 3 && prevented === 1 && /Room 1 stays/.test(notes[notes.length - 1]), 'the room with the only entrance was deleted');
      rightClick(4, 1); // bare ground: nothing, and still no menu
      ok(g.rooms.length === 3 && prevented === 2 && changes.length === 2, 'a right click on bare ground did something, or let the menu through');
      rightClick(2, 4); // the room drawn first (number 3)
      ok(g.rooms.length === 2 && changes.length === 3 && changes[2].kind === 'delete' && g.rooms.map((q) => q.label).join() === '1,2' && g.rooms.every((q, i) => q.id === i), `deleting a room gave ${g.rooms.map((q) => q.label)}`);
      rightClick(7, 4); // number 2, which is not the last
      ok(g.rooms.length === 1 && g.rooms[0].label === 1 && changes[3].kind === 'delete' && g.height === 3 && g.width === 3, `deleting the second room gave ${g.width} x ${g.height}`);
      rightClick(1, 1);
      ok(g.rooms.length === 1 && /at least one room/.test(notes[notes.length - 1]), 'the only room was deleted');
      // the other tools leave the menu alone
      r.setEditTool('stairs');
      hc.handlers.contextmenu({ ...ev(at(1, 1), { button: 2 }), preventDefault: () => prevented++ });
      ok(prevented === 5, 'the menu was held back with the stairs tool');
      checkEdited(g, 'after the room tools');
      r.beforeEdit = null;
      r.onRoomChange = null;
      r.onNote = null;
      r.setEditMode(false);
    }

    // the stairs tool: a faint copy of the level the stairs would lead to (below; above with Shift, or on the last level), never in a picture
    {
      const g = DM.generateDungeon({ roomCount: 5, avgRoomSize: 20, sizeVariance: 20, entrances: 1, connectionType: 'hall', levels: 3, seed: 'faint' });
      const ghost = spy('_drawOtherLevel');
      const shift = (down) => r._key({ key: 'Shift', code: 'ShiftLeft' }, down);
      r.setDungeon(DM.floorView(g, 1));
      r.setEditMode(true);
      r.setEditTool('door');
      ghost.calls = 0; // (a change of tool can draw by itself)
      r.draw();
      ok(ghost.calls === 0, 'another level is drawn with the door tool');
      r.setEditTool('stairs');
      ghost.calls = 0;
      r.draw();
      ok(ghost.calls === 1 && r._otherLevel() === 2 && r.model.others[2], 'the level below is not drawn with the stairs tool');
      r.exportImage({ legend: false });
      ok(ghost.calls === 1, 'a picture shows the level below');
      hc.handlers.pointerenter();
      shift(true);
      ok(r._otherLevel() === 2, 'Shift on level 1 shows a level above it');
      shift(false);
      r.setDungeon(DM.floorView(g, 2), { keepView: true });
      ok(r._otherLevel() === 3, 'level 2 does not show level 3');
      shift(true);
      ok(r._otherLevel() === 1, 'Shift on level 2 does not show level 1');
      shift(false);
      ok(r._otherLevel() === 3, 'letting go of Shift does not bring level 3 back');
      r.setDungeon(DM.floorView(g, 3), { keepView: true });
      ok(r._otherLevel() === 2, 'the last level does not show the one above');
      r.draw();
      r.setDungeon(hallFixture());
      ok(r._otherLevel() === null, 'a dungeon of one level has another level');
      r.draw();
      r.setEditMode(false);
      hc.handlers.pointerleave();
    }

    // the door tool: a click on a wall adds a door (an entrance if nothing is beside it), a right click takes one out
    {
      const g = hallFixture();
      r.setDungeon(g);
      r.view = { scale: 40, tx: 200, ty: 200 };
      r.setEditMode(true);
      r.setEditTool('door');
      const doorChanges = [];
      const notes = [];
      r.onDoorChange = (n) => doorChanges.push(n);
      r.onNote = (t) => notes.push(t);
      r.beforeEdit = () => 'token';
      let prevented = 0;
      // a point 3 px inside square (x, y), by its wall on side d
      const edge = (x, y, d) => {
        const c = at(x, y);
        return { clientX: c.clientX + DX[d] * 17, clientY: c.clientY + DY[d] * 17 };
      };
      const click = (pos) => {
        hc.handlers.pointerdown(ev(pos));
        hc.handlers.pointerup(ev(pos));
      };
      const rightClick = (pos) => {
        hc.handlers.pointerdown(ev(pos, { button: 2 }));
        hc.handlers.pointerup(ev(pos, { button: 2 }));
        hc.handlers.contextmenu({ ...ev(pos, { button: 2 }), preventDefault: () => prevented++ });
      };

      // hovering a wall: picked out, and the tag says what a click will do (or why not)
      hc.handlers.pointermove(ev(edge(1, 0, 0)));
      ok(r._hoverWall && r._hoverWall.plan.ok && r._hoverWall.plan.kind === 'entrance' && /Click to add an entrance/.test(r._wallTip(r._hoverWall)) && hc.classes.has('over-door'), 'a wall that can take an entrance is not picked out');
      r.draw();
      hc.handlers.pointermove(ev(edge(2, 1, 1)));
      ok(r._hoverWall && !r._hoverWall.plan.ok && /Shut in|shut in/.test(r._wallTip(r._hoverWall)) && !hc.classes.has('over-door'), 'a wall that is shut in is offered a door');
      r.draw();
      hc.handlers.pointermove(ev(at(1, 1)));
      ok(!r._hoverWall, 'the middle of a room has a wall picked out');

      // a click on a wall with nothing beside it adds an entrance; on one that is shut in it says why
      click(edge(1, 0, 0));
      ok(g.entrances.length === 2 && g.entrances[1].d === 0 && doorChanges.length === 1 && doorChanges[0].added && doorChanges[0].kind === 'entrance' && doorChanges[0].token === 'token', `a click on an outer wall gave ${JSON.stringify(doorChanges)}`);
      checkEdited(g, 'an entrance added by clicking');
      click(edge(2, 1, 1));
      ok(g.entrances.length === 2 && doorChanges.length === 1 && /shut in/.test(notes[notes.length - 1]), `a click on a wall that is shut in said ${JSON.stringify(notes)}`);
      // the entrance: left click leaves it, hovering says how to remove it, right click removes it (never the last one)
      hc.handlers.pointermove(ev(edge(1, 0, 0)));
      ok(/Entrance E2 · right-click to remove/.test(r._wallTip(r._hoverWall)), 'the tag over an entrance does not say how to remove it');
      click(edge(1, 0, 0));
      ok(g.entrances.length === 2 && doorChanges.length === 1, 'a left click changed an entrance');
      rightClick(edge(1, 0, 0));
      ok(prevented === 1 && g.entrances.length === 1 && doorChanges.length === 2 && doorChanges[1].removed && doorChanges[1].kind === 'entrance', 'a right click did not remove the entrance');
      rightClick(edge(0, 1, 3));
      ok(prevented === 2 && g.entrances.length === 1 && /stays/.test(notes[notes.length - 1]), 'the last entrance was removed');
      checkEdited(g, 'an entrance removed by right-clicking');

      // a hallway beside a wall: a click opens a door into it, and a right click closes it again
      const hr = DM.addHallway(g, [[0, -1], [1, -1], [2, -1]]);
      r.view.ty -= hr.dy * 40;
      r.refreshModel({ moved: true });
      hc.handlers.pointermove(ev(edge(1, hr.dy, 0)));
      ok(r._hoverWall && r._hoverWall.plan.kind === 'hall' && /Click to add a door/.test(r._wallTip(r._hoverWall)), 'the wall beside a hallway is not offered a door');
      click(edge(1, hr.dy, 0));
      ok(g.connections[0].openings.length === 1 && doorChanges[2].added && doorChanges[2].kind === 'hall' && r.model.edits.length === 1, `a click beside a hallway gave ${JSON.stringify(doorChanges[2])}`);
      checkEdited(g, 'a door into a hallway by clicking');
      // now that there is a door, a click on it changes it (as before) and does not add another
      click(edge(1, hr.dy, 0));
      ok(g.connections[0].openings.length === 1 && g.connections[0].openings[0].style === 'locked' && !doorChanges[3].added, 'a click on a new door did not change it');
      rightClick(edge(1, hr.dy, 0));
      ok(g.connections[0].openings.length === 0 && doorChanges[4].removed && doorChanges[4].kind === 'door', 'a right click did not take the door out');
      // the middle button still pans
      const view5 = { ...r.view };
      hc.handlers.pointerdown(ev(edge(1, 0, 0), { button: 1 }));
      hc.handlers.pointermove(ev({ clientX: edge(1, 0, 0).clientX + 30, clientY: edge(1, 0, 0).clientY }, { button: 1 }));
      hc.handlers.pointerup(ev({ clientX: edge(1, 0, 0).clientX + 30, clientY: edge(1, 0, 0).clientY }, { button: 1 }));
      ok(r.view.tx === view5.tx + 30 && doorChanges.length === 5, 'the middle button did not pan, or changed a door');
      r.beforeEdit = null;
      r.onDoorChange = null;
      r.onNote = null;
      r.setEditMode(false);
    }
  }


  // the page: the tools, the script that does the work, and the keys
  {
    const html = read('index.html');
    const app = read('src', 'app.js');
    const css = read('styles.css');
    const render = read('src', 'render.js');
    const tools = html.slice(html.indexOf('<div class="edit-tools"'), html.indexOf('</div>', html.indexOf('<div class="edit-tools"')));
    const buttons = [...tools.matchAll(/<button type="button" data-tool="(\w+)" aria-pressed="(\w+)"[^>]*>(.*?)<\/button>/g)].map((m) => [m[1], m[2], m[3].replace(/<[^>]*>/g, '')].join('|'));
    // each button underlines the letter of its key (E for Edit, D H R S for the tools)
    for (const [m, k] of [...tools.matchAll(/data-tool="(\w+)"[^>]*aria-keyshortcuts="(\w)"[^>]*><u>(\w)<\/u>/g)].map((x) => [x[1], x[2]])) if (!m) fail('edit', `no tool for key ${k}`);
    if ([...tools.matchAll(/aria-keyshortcuts="(\w)"[^>]*><u>(\w)<\/u>/g)].some((x) => x[1] !== x[2]) || [...tools.matchAll(/aria-keyshortcuts="\w"/g)].length !== [...tools.matchAll(/<u>\w<\/u>/g)].length) fail('edit', 'the underlined letter of a tool button is not its key');
    if (buttons.join() !== 'door|true|Doors,encounter|false|Encounter,draw|false|Hallway,room|false|Room,secret|false|Secret,treasure|false|Treasure') fail('edit', `the edit tools are [${buttons}]`);
    if (!/id="editTools"[^>]*\shidden/.test(tools)) fail('edit', 'the edit tools should be hidden until Edit is on');
    for (const tool of ['door', 'draw', 'room', 'stairs', 'treasure', 'secret']) {
      const rows = (app.match(new RegExp(`\\n    ${tool}: \\[(.*)\\],\\n`)) || [])[1] || '';
      if (!/Right click|Left click|Left drag|Shift/.test(rows) || !/Pan/.test(rows)) fail('edit', `the ${tool} tool has no list of controls with panning in it`);
    }
    if (/editControls|tool-help/.test(html + app + css)) fail('edit', 'the controls belong in the line under the map, not over the map');
    if (!/if \(renderer\.editMode && renderer\.editTool !== 'none'\) lightHint\(\)/.test(app) || !/@keyframes hint-lit/.test(css)) fail('edit', 'the line under the map should light up when a tool is picked');
    if (!/TOOL_CONTROLS\[touch/.test(app) || !/setTimeout\(showHint, SAY_MS\)/.test(app)) fail('edit', 'the line under the map should give the controls of the picked tool, and go back to them after a message');
    // the keys: E for Edit mode, D H R S for the tools (not while typing, not with Ctrl, Cmd or Alt, and the tools only in Edit mode)
    if (!/TOOL_KEYS = \{ d: 'door', h: 'draw', r: 'room', s: 'stairs', t: 'treasure', c: 'secret', n: 'encounter' \}/.test(app) || !/key === 'e'[^]{0,40}setEditMode\(!on\)/.test(app) || !/on && TOOL_KEYS\[key\][^]{0,300}setEditTool\(TOOL_KEYS\[key\]\)/.test(app)) fail('edit', 'the tool keys are not wired up in app.js');
    if (!/namePanelOpen\(\)\) setRoomNamesOpen\(false\);\s*else if \(encPanelOpen\(\)\) setEncountersOpen\(false\);\s*else if \(renderer\.editTool !== 'none'\) setEditTool\('none'\);\s*else setEditMode\(false\);/.test(app)) fail('edit', 'Escape should close a list, then put the tool down, then leave Edit mode');
    const keyHandler = app.slice(app.indexOf('const TOOL_KEYS'), app.indexOf('renderer.onDoorChange = '));
    if (!/e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey/.test(keyHandler) || !/'INPUT'/.test(keyHandler) || !/discardDialog/.test(keyHandler)) fail('edit', 'the tool keys must leave typing, Ctrl/Cmd/Alt chords and open boxes alone');
    for (const [tool, k] of [['door', 'D'], ['draw', 'H'], ['room', 'R'], ['stairs', 'S'], ['treasure', 'T'], ['secret', 'C']]) {
      if (!new RegExp(`data-tool="${tool}"[^>]*aria-keyshortcuts="${k}"`).test(html)) fail('edit', `the ${tool} button does not say its key is ${k}`);
    }
    // Room names and Encounters are in the Edit menu, after the tools, and close with it; the menu is a column down the right side
    if (!/data-tool="secret"[^]*id="roomNamesButton"[^]*id="encounterButton"/.test(tools)) fail('edit', 'Room names and Encounters belong in the Edit menu, after the tools');
    const leaving = app.slice(app.indexOf('function setEditMode('), app.indexOf('function fitEditMenu('));
    if (!/setRoomNamesOpen\(false\)/.test(leaving) || !/setEncountersOpen\(false\)/.test(leaving)) fail('edit', 'leaving Edit mode should close the Room names and Encounters lists');
    if (!/fadeEditMenu\(on\)/.test(leaving) || !/prefers-reduced-motion/.test(leaving)) fail('edit', 'the Edit menu should fade in and out, except with reduced motion');
    if (!/\.edit-tools \{ flex: none; flex-direction: column;/.test(css)) fail('edit', 'the Edit menu should be a column');
    const toolbarAt = html.indexOf('<div class="toolbar">');
    if (!(toolbarAt > 0 && html.indexOf('id="editMode"') > toolbarAt && html.indexOf('<div class="edit-tools"') > html.indexOf('id="fit"') && html.indexOf('<div class="edit-tools"') < html.indexOf('id="legend"'))) fail('edit', 'the edit tools belong in the toolbar, under the buttons');
    const at = (s) => html.indexOf(`src/${s}.js`);
    if (!(at('generator') > 0 && at('generator') < at('edit') && at('edit') < at('render'))) fail('edit', 'edit.js must be loaded after generator.js and before render.js');
    if (!/doors and hallways/.test(html.slice(html.indexOf('<dialog')))) fail('edit', 'the warning should say that hallway edits are lost too');
    if (!/renderer\.onLayoutChange = /.test(app) || !/renderer\.onRoomChange = /.test(app) || !/setEditTool\(/.test(app) || !/\$\('editTools'\)\.hidden = !on/.test(app)) fail('edit', 'the edit tools are not wired up in app.js');
    if (!/showSummary\(DM\.current, builtMs\)/.test(app)) fail('edit', 'the summary does not follow hallway edits');
    // a touch screen has no Space key: its hint for drawing says how else to pan, and the page copes with no matchMedia
    if (!/drawTouch: .*'Doors tool', 'Pan'/.test(app) || /drawTouch: .*Space/.test(app)) fail('edit', 'the touch hint for drawing should say to pick Doors to pan, not to hold Space');
    if (!/typeof window\.matchMedia === 'function' && window\.matchMedia\('\(pointer: coarse\)'\)\.matches/.test(app) || !/TOOL_CONTROLS\[`\$\{tool\}Touch`\]/.test(app)) fail('edit', 'the hint for the tools does not switch to the touch wording on a touch screen');
    if (!/window\.addEventListener\('keydown'/.test(render) || !/window\.addEventListener\('keyup'/.test(render)) fail('edit', 'Space is not listened for');
    for (const sel of ['\\.edit-tools\\[hidden\\]', "\\.edit-tools button\\[aria-pressed='true'\\]", '#map\\.tool-draw', '#map\\.over-hall', '\\.toolbar-row']) if (!new RegExp(sel).test(css)) fail('edit', `styles.css has no ${sel}`);
  }

  // the page: the button on the map, the warning, the legend, and what asks before throwing edits away
  const html = read('index.html');
  const app = read('src', 'app.js');
  const css = read('styles.css');
  const toolbar = html.slice(html.indexOf('<div class="toolbar">'), html.indexOf('</div>', html.indexOf('<div class="toolbar">')));
  if (!/<button type="button" id="editMode"[^>]*aria-pressed="false"[^>]*><u>E<\/u>dit<\/button>/.test(toolbar) || !/id="editMode"[^>]*aria-keyshortcuts="E"/.test(toolbar)) fail('edit', 'the toolbar on the map has no Edit button, with its E underlined, that shows whether it is on');
  const dialog = html.slice(html.indexOf('<dialog id="discardDialog"'), html.indexOf('</dialog>'));
  if (!dialog || !/lose all edits/.test(dialog) || !/value="discard"/.test(dialog) || !/value="cancel"[^>]*autofocus|autofocus[^>]*value="cancel"/.test(dialog)) fail('edit', 'the warning should say re-generating will lose all edits, and Keep editing should be the button already chosen');
  if (html.indexOf('<dialog') < html.indexOf('</form>')) fail('edit', 'the warning is inside the main form (a form cannot hold a form)');
  for (const id of ['legendHall', 'legendDoor', 'legendLocked', 'legendSecret', 'legendEntrance', 'legendStairsEntrance', 'legendLevelStairs']) if (!new RegExp(`<li id="${id}" hidden>`).test(html)) fail('edit', `the legend line ${id} is missing, or shown for maps with none`);
  for (const sel of ["\\.edit-toggle\\[aria-pressed='true'\\]", '\\.sw-locked', '\\.sw-secret', '#discardDialog', '#map\\.over-door', '\\.legend li\\[hidden\\]']) if (!new RegExp(sel).test(css)) fail('edit', `styles.css has no ${sel}`);
  if (!/\.toolbar\s*\{[^}]*z-index:\s*2/.test(css)) fail('edit', 'the toolbar must sit above the legend card, or the card can cover the Edit button');
  if (!/@media \(max-width: 760px\)[^]*?\.toolbar-row,\s*\.edit-tools\s*\{\s*flex-flow:\s*row wrap/.test(css)) fail('edit', 'on a narrow screen the toolbar should be a wrapping row above the map');
  // every way of building a new dungeon asks first (the first one, at page load, has nothing to lose)
  if (!/\$\('params'\)\.addEventListener\('submit',[^]*?ifEditsDiscarded\(\(\) => generate\(\{ fillSeed: true \}\)\)/.test(app)) fail('edit', 'Generate Dungeon does not ask before losing edits');
  if (!/\$\('generateRandom'\)\.addEventListener\('click', \(\) => !missingChoices\(\)\.length && ifEditsDiscarded\(/.test(app)) fail('edit', 'Random Seed does not ask before losing edits');
  if (!/\$\('resetSettings'\)\.addEventListener\('click', \(\) =>\s*ifEditsDiscarded\(/.test(app)) fail('edit', 'Reset all does not ask before losing edits');
  if (!/addEventListener\('hashchange', \(\) => ifEditsDiscarded\(openLink, dropLinkFromAddress\)\)/.test(app)) fail('edit', 'opening a link does not ask before losing edits');
  const calls = (app.match(/\bgenerate\(/g) || []).length;
  const guarded = (app.match(/ifEditsDiscarded\([^;]*generate\(/g) || []).length + (app.match(/ifEditsDiscarded\(openLink/g) || []).length;
  if (calls !== 6 || guarded < 3) fail('edit', `generate() is called ${calls} times; the buttons that call it should all ask first (found ${guarded} that do)`);
  if (!/editsAsBuilt = DM\.editState\(dungeon\)/.test(app) || !/DM\.editState\(DM\.current\) !== editsAsBuilt/.test(app)) fail('edit', 'app.js does not tell whether a door or hallway was changed since the dungeon was built');
  if (!/renderer\.onDoorChange = \([^)]*\) => \{\s*updateDoorLegend\(\);/.test(app) || !/\$\('editMode'\)\.addEventListener\('click'/.test(app) || !/renderer\.setEditMode\(on\)/.test(app)) fail('edit', 'the Edit button is not wired to the renderer');
  if (!/edited \? `[^`]*without your edits/.test(app)) fail('edit', 'Copy link should say a link does not carry edits');
  for (const k of ['Path2D', 'window', 'requestAnimationFrame', 'document']) delete globalThis[k]; // (the stand-ins are only for this section)
  console.log('  done');
}

console.log('== determinism');
{
  const p = { roomCount: 20, avgRoomSize: 30, sizeVariance: 40, entrances: 3, connectionType: 'hall', seed: 'abc' };
  const a = JSON.stringify(DM.generateDungeon(p));
  const b = JSON.stringify(DM.generateDungeon(p));
  if (a !== b) fail('determinism', 'same seed gave different dungeons');
  const c = JSON.stringify(DM.generateDungeon({ ...p, seed: 'abd' }));
  if (a === c) fail('determinism', 'different seeds gave the same dungeon');
  console.log('  done');
}

console.log('== extremes');
const extremes = [
  { roomCount: 1, avgRoomSize: 1, sizeVariance: 0, entrances: 10, connectionType: 'door' },
  { roomCount: 1, avgRoomSize: 999, sizeVariance: 100, entrances: 10, connectionType: 'hall' },
  { roomCount: 99, avgRoomSize: 1, sizeVariance: 100, entrances: 10, connectionType: 'hall' },
  { roomCount: 99, avgRoomSize: 999, sizeVariance: 100, entrances: 10, connectionType: 'door' },
  { roomCount: 99, avgRoomSize: 999, sizeVariance: 0, entrances: 1, connectionType: 'hall' },
  { roomCount: 99, avgRoomSize: 50, sizeVariance: 50, entrances: 5, connectionType: 'door' },
  { roomCount: 2, avgRoomSize: 4, sizeVariance: 30, entrances: 4, connectionType: 'hall' },
  // minimum room size
  { roomCount: 99, avgRoomSize: 1, minRoomWidth: 30, minRoomLength: 30, sizeVariance: 100, entrances: 10, connectionType: 'hall' },
  { roomCount: 99, avgRoomSize: 999, minRoomWidth: 30, minRoomLength: 30, sizeVariance: 0, entrances: 3, connectionType: 'door' },
  { roomCount: 20, avgRoomSize: 5, minRoomWidth: 5, minRoomLength: 5, sizeVariance: 30, entrances: 3, connectionType: 'hall' },
  { roomCount: 40, avgRoomSize: 5, minRoomWidth: 3, minRoomLength: 12, sizeVariance: 30, entrances: 4, connectionType: 'hall' },
  { roomCount: 40, avgRoomSize: 5, minRoomWidth: 12, minRoomLength: 3, sizeVariance: 30, entrances: 4, connectionType: 'door' },
  { roomCount: 99, avgRoomSize: 1, minRoomWidth: 1, minRoomLength: 30, sizeVariance: 30, entrances: 5, connectionType: 'hall' },
  { roomCount: 1, avgRoomSize: 1, minRoomWidth: 30, minRoomLength: 1, sizeVariance: 0, entrances: 10, connectionType: 'door' },
  // hallway types
  { roomCount: 99, avgRoomSize: 1, sizeVariance: 100, entrances: 10, connectionType: 'hall', hallTypes: ['curly'] },
  { roomCount: 99, avgRoomSize: 999, sizeVariance: 50, entrances: 4, connectionType: 'hall', hallTypes: ['curly', 'branching'] },
  { roomCount: 99, avgRoomSize: 40, sizeVariance: 50, entrances: 4, connectionType: 'hall', hallTypes: ['spine'] },
  { roomCount: 99, avgRoomSize: 9, sizeVariance: 30, entrances: 4, connectionType: 'hall', hallTypes: ['short', 'branching'] },
  { roomCount: 40, avgRoomSize: 5, minRoomWidth: 3, minRoomLength: 12, sizeVariance: 30, entrances: 4, connectionType: 'hall', hallTypes: ['curly', 'branching'] },
  { roomCount: 30, avgRoomSize: 25, sizeVariance: 30, entrances: 2, connectionType: 'door', connectionRandomness: 0, hallTypes: [] },
  // entrances anywhere (edgeEntrancesOnly off)
  { roomCount: 1, avgRoomSize: 1, sizeVariance: 0, entrances: 10, connectionType: 'door', edgeEntrancesOnly: false },
  { roomCount: 3, avgRoomSize: 60, sizeVariance: 30, entrances: 10, connectionType: 'door', edgeEntrancesOnly: false },
  { roomCount: 5, avgRoomSize: 3, sizeVariance: 30, entrances: 10, connectionType: 'door', edgeEntrancesOnly: false },
  { roomCount: 99, avgRoomSize: 999, sizeVariance: 100, entrances: 10, connectionType: 'door', edgeEntrancesOnly: false },
  { roomCount: 99, avgRoomSize: 1, sizeVariance: 100, entrances: 10, connectionType: 'door', edgeEntrancesOnly: false },
];
for (const p of extremes) {
  for (const seed of ['x1', 'x2']) {
    const t0 = Date.now();
    const dun = DM.generateDungeon({ ...p, seed });
    const ms = Date.now() - t0;
    checkDungeon(dun, `extreme ${JSON.stringify(p)} ${seed}`);
    console.log(
      `  rooms=${p.roomCount} avg=${p.avgRoomSize} var=${p.sizeVariance} ent=${p.entrances}/${dun.entrances.length}${p.edgeEntrancesOnly === false ? ` (${dun.stats.stairsEntrances} stairs)` : ''} ${p.connectionType}: ` +
        `${dun.width}x${dun.height} cells, ${dun.halls.length} halls, ${ms} ms${dun.warnings.length ? '  WARN: ' + dun.warnings.join(' ') : ''}`
    );
  }
}

console.log('== random sweep');
{
  const rng = new DM.Rng('sweep');
  let slowest = 0;
  const N = 150;
  for (let i = 0; i < N; i++) {
    const p = { ...randomParams(rng), seed: `s${i}` };
    const t0 = Date.now();
    const dun = DM.generateDungeon(p);
    slowest = Math.max(slowest, Date.now() - t0);
    checkDungeon(dun, JSON.stringify(p));
  }
  console.log(`  ${N} dungeons checked, slowest ${slowest} ms`);
}

console.log('== statistics');
{
  // mean / spread of room size vs request (many rooms, several seeds)
  console.log('  avg  var%  -> mean area (shape)   stddev  (target sd)');
  for (const [avg, varPct] of [[10, 0], [10, 30], [25, 30], [25, 60], [100, 30], [100, 100], [400, 50], [999, 30], [4, 50], [1, 50]]) {
    const areas = [];
    for (let s = 0; s < 6; s++) {
      const dun = DM.generateDungeon({ roomCount: 99, avgRoomSize: avg, sizeVariance: varPct, entrances: 1, connectionType: 'door', seed: `st${avg}-${varPct}-${s}` });
      for (const r of dun.rooms) areas.push(r.area);
    }
    const mean = areas.reduce((a, b) => a + b, 0) / areas.length;
    const sd = Math.sqrt(areas.reduce((a, b) => a + (b - mean) ** 2, 0) / areas.length);
    console.log(`  ${String(avg).padStart(4)} ${String(varPct).padStart(4)}  -> ${mean.toFixed(1).padStart(8)} (${(mean / avg * 100).toFixed(0)}%)  ${sd.toFixed(1).padStart(8)}  (${(avg * varPct / 100).toFixed(1)})`);
  }

  // how closely does the share of "other type" connections follow the randomization input?
  console.log('  setting  randomization -> connections of the OTHER type');
  const shares = {};
  for (const type of ['door', 'hall']) {
    for (const pct of [0, 14, 30, 50, 100]) {
      let doors = 0;
      let halls = 0;
      for (let s = 0; s < 10; s++) {
        const dun = DM.generateDungeon({ roomCount: 40, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: type, connectionRandomness: pct, seed: `ct${type}${pct}-${s}` });
        doors += dun.stats.doorConnections;
        halls += dun.stats.hallLinks; // a hallway serving n rooms is n-1 room-to-room links
      }
      const otherShare = ((type === 'door' ? halls : doors) / (doors + halls)) * 100;
      shares[`${type}${pct}`] = otherShare;
      console.log(`  ${type.padEnd(7)} ${String(pct).padStart(4)}%         -> ${otherShare.toFixed(0).padStart(3)}% (${doors} doors, ${halls} halls)`);
    }
  }
  // monotonic, and the ends of the range must behave as promised (small slack for forced fallbacks)
  for (const type of ['door', 'hall']) {
    const seq = [0, 14, 30, 50, 100].map((p) => shares[`${type}${p}`]);
    for (let i = 1; i < seq.length; i++) if (seq[i] < seq[i - 1]) fail('randomization', `${type}: share not increasing with randomization (${seq.map((n) => n.toFixed(0)).join(', ')})`);
    if (seq[0] > 12) fail('randomization', `${type}: 0% randomization still gives ${seq[0].toFixed(0)}% other-type connections`);
    if (Math.abs(seq[1] - 14) > 12) fail('randomization', `${type}: 14% randomization gave ${seq[1].toFixed(0)}%`);
    if (seq[4] < 80) fail('randomization', `${type}: 100% randomization only gives ${seq[4].toFixed(0)}% other-type connections`);
  }

  // entrances: edge-only never uses stairs; "anywhere" does, for rooms buried inside the dungeon
  console.log('  edge-only  connections -> entrances that are stairs');
  for (const edgeOnly of [true, false]) {
    for (const type of ['door', 'hall']) {
      let total = 0;
      let stairs = 0;
      const rooms = new Set();
      for (let s = 0; s < 40; s++) {
        const dun = DM.generateDungeon({ roomCount: 14, avgRoomSize: 30, sizeVariance: 30, entrances: 4, connectionType: type, edgeEntrancesOnly: edgeOnly, seed: `en${edgeOnly}${type}${s}` });
        total += dun.entrances.length;
        stairs += dun.stats.stairsEntrances;
        for (const e of dun.entrances) rooms.add(`${s}:${e.room}`);
      }
      console.log(`  ${String(edgeOnly).padEnd(9)}  ${type.padEnd(11)} -> ${stairs}/${total} (${((stairs / total) * 100).toFixed(0)}%)`);
      if (edgeOnly && stairs !== 0) fail('entrances', `edge-only produced ${stairs} stairs entrances`);
      if (!edgeOnly && stairs === 0) fail('entrances', `"anywhere" mode (${type}) never produced a stairs entrance in 40 dungeons`);
    }
  }

  // hallways that serve several rooms
  console.log('  setting  rand%  -> hallways  serving 3+ rooms  most rooms on one hallway  (per 20-room dungeon, 30 dungeons)');
  for (const [type, pct] of [['hall', 14], ['hall', 0], ['door', 14], ['door', 50], ['door', 0]]) {
    let halls = 0;
    let multi = 0;
    let most = 0;
    for (let s = 0; s < 30; s++) {
      const dun = DM.generateDungeon({ roomCount: 20, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: type, connectionRandomness: pct, seed: `mh${type}${pct}-${s}` });
      halls += dun.stats.hallConnections;
      multi += dun.stats.multiRoomHalls;
      most = Math.max(most, dun.stats.maxRoomsPerHall);
    }
    console.log(`  ${type.padEnd(7)} ${String(pct).padStart(3)}%   -> ${(halls / 30).toFixed(1).padStart(8)} ${(multi / 30).toFixed(1).padStart(14)} ${String(most).padStart(22)}`);
    if (type === 'hall' && pct <= 14 && multi === 0) fail('multi-room halls', `hall mode (${pct}%) never made a hallway serving 3+ rooms`);
    if (type === 'hall' && pct <= 14 && most < 4) fail('multi-room halls', `hall mode (${pct}%): no hallway ever served 4+ rooms (max ${most})`);
    if (type === 'door' && pct === 0 && halls !== 0) fail('multi-room halls', `door mode at 0% randomization made ${halls} hallways`);
  }

  // shape variety
  const kinds = {};
  for (let s = 0; s < 5; s++) {
    const dun = DM.generateDungeon({ roomCount: 99, avgRoomSize: 40, sizeVariance: 30, entrances: 1, connectionType: 'door', seed: `k${s}` });
    for (const r of dun.rooms) kinds[r.kind] = (kinds[r.kind] || 0) + 1;
  }
  console.log('  shape kinds:', JSON.stringify(kinds));
}

// ---------------------------------------------------------------------------
// Building mode (src/building.js): a neat outline cut into rectangular rooms that share walls.
{
  console.log('\nBuilding mode');
  const rng = new DM.Rng('building-suite');
  // the squares a floor covers, and its outer box
  const covered = (f) => {
    const s = new Set();
    for (const r of f.rooms) for (const [x, y] of r.cells) s.add(`${x},${y}`);
    for (const h of f.halls) for (const [x, y] of h.cells) s.add(`${x},${y}`);
    return s;
  };
  const boxOf = (s) => {
    let a = Infinity, b = Infinity, c = -1, e = -1;
    for (const k of s) { const [x, y] = k.split(',').map(Number); a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); e = Math.max(e, y); }
    return { x: a, y: b, w: c - a + 1, h: e - b + 1 };
  };
  let made = 0, floorsChecked = 0, fallbacks = 0, fillTotal = 0, stairsChecked = 0;
  const seen = new Set();
  for (let i = 0; i < 260; i++) {
    const footprint = DM.BUILDING_FOOTPRINTS[i % 3];
    const circulation = DM.BUILDING_CIRCULATIONS[Math.floor(i / 3) % 4];
    const levels = i % 5 === 4 ? rng.int(2, 3) : 1;
    const raw = {
      roomCount: rng.pick([3, 5, 7, 9, 12, 16, 20, 28, 40]), avgRoomSize: rng.pick([12, 16, 25, 30, 40, 60]), minRoomWidth: rng.int(2, 4), minRoomLength: rng.int(2, 4),
      sizeVariance: rng.pick([0, 30, 60, 100]), entrances: rng.int(1, 4), edgeEntrancesOnly: rng.chance(0.5), hallWidth: rng.pick([1, 1, 2]), hallDoors: rng.pick(['all', 'more', 'less', 'none']),
      connectionRandomness: rng.int(0, 100), levels, levelStairs: rng.int(1, 3), building: true, footprint, circulation, seed: `bld-${i}`,
    };
    const ctx = `building ${raw.seed} (${footprint}/${circulation}, ${raw.roomCount} rooms${levels > 1 ? `, ${levels} levels` : ''})`;
    let d;
    try { d = DM.generateDungeon(raw); } catch (err) { fail(ctx, `threw ${err.message}`); continue; }
    made++;
    seen.add(`${d.building.footprint}/${d.building.circulation}`);
    if (d.params.building !== true || d.params.spacing !== 'compact' || d.params.hallTypes.join() !== 'spine' || d.params.roomShapes.join() !== 'rect') fail(ctx, 'building mode should set compact spacing, rectangular rooms and spine hallways');
    if (footprint !== 'random' && d.building.footprint !== footprint && !(raw.roomCount < 5 && d.warnings.some((w) => /courtyard needs at least 5 rooms/.test(w)))) fail(ctx, `asked for ${footprint}, got ${d.building.footprint}`);
    if (!DM.BUILDING_FOOTPRINTS.includes(d.building.footprint) || d.building.footprint === 'random') fail(ctx, `the model's footprint is ${d.building.footprint}`);
    if (d.warnings.some((w) => /Too few rooms/.test(w))) fallbacks++;
    const floors = [d, ...(d.floors || [])];
    const boxes = new Set();
    for (const [k, fl] of floors.entries()) {
      const lctx = levels > 1 ? `${ctx} level ${k + 1}` : ctx;
      floorsChecked++;
      checkDungeon(k === 0 ? d : { ...fl, params: { ...d.params, entrances: fl.entrances.length }, level: fl.level, stairs: d.stairs }, lctx);
      if (fl.rooms.some((r) => r.kind !== 'rect' || r.cells.length !== r.bbox.w * r.bbox.h)) fail(lctx, 'every room in a building should be a full rectangle');
      const sq = covered(fl);
      const box = boxOf(sq);
      boxes.add(JSON.stringify(box));
      // the outline: nothing but floor and a few blocks of solid stone inside the box
      const fill = sq.size / (box.w * box.h);
      fillTotal += fill;
      if (fill < 0.8) fail(lctx, `only ${Math.round(fill * 100)}% of the outline is floor`);
      // every edge square of the box is floor, so the outside is a clean rectangle
      for (let x = box.x; x < box.x + box.w; x++) for (const y of [box.y, box.y + box.h - 1]) if (!sq.has(`${x},${y}`)) fail(lctx, `the outline has a notch at (${x},${y})`);
      for (let y = box.y; y < box.y + box.h; y++) for (const x of [box.x, box.x + box.w - 1]) if (!sq.has(`${x},${y}`)) fail(lctx, `the outline has a notch at (${x},${y})`);
      // rooms share walls: every room touches another room or a corridor
      for (const r of fl.rooms) if (!r.cells.some(([x, y]) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => sq.has(`${x + dx},${y + dy}`) && !r.cells.some(([a, b]) => a === x + dx && b === y + dy)))) fail(lctx, `room ${r.label} stands apart`);
      // the special rooms: a courtyard only on level 1 of a courtyard building, and stairs never in it
      const court = fl.rooms.filter((r) => r.role === 'courtyard');
      if (court.length > (k === 0 && d.building.footprint === 'courtyard' ? 1 : 0)) fail(lctx, `${court.length} courtyards on this level`);
      if (k === 0 && d.building.footprint === 'courtyard' && court.length !== 1) fail(lctx, 'a courtyard building should have its courtyard on level 1');
    }
    if (boxes.size !== 1) fail(ctx, `the levels have different outlines: ${[...boxes].join(' / ')}`);
    if (levels > 1 && d.building.footprint === 'courtyard') {
      // below level 1 the courtyard's space is a hall, in the same place
      const spot = floors.map((f, k) => JSON.stringify((f.rooms.find((r) => r.role === (k === 0 ? 'courtyard' : 'hall')) || {}).bbox));
      if (new Set(spot).size !== 1) fail(ctx, `the courtyard space moves between levels: ${spot.join(' / ')}`);
    }
    for (const st of d.stairs || []) {
      stairsChecked++;
      const up = floors[st.upper - 1].rooms.find((r) => r.id === st.upperRoom);
      const lo = floors[st.lower - 1].rooms.find((r) => r.id === st.lowerRoom);
      if (!up || !lo || !up.cells.some(([x, y]) => x === st.x && y === st.y) || !lo.cells.some(([x, y]) => x === st.x && y === st.y)) fail(ctx, `stair ${st.letter} is not in its rooms on both levels`);
      if (up && up.role === 'courtyard') fail(ctx, `stair ${st.letter} is in the open courtyard`);
    }
    // the same seed makes the same building
    if (i % 20 === 0 && JSON.stringify(DM.generateDungeon(raw).rooms.map((r) => r.cells)) !== JSON.stringify(d.rooms.map((r) => r.cells))) fail(ctx, 'the same seed made a different building');
  }
  if (seen.size !== 8) fail('building', `only these footprint/circulation pairs were made: ${[...seen].join(', ')}`);

  // circulation does what it says
  const one = (extra) => DM.generateDungeon({ roomCount: 16, avgRoomSize: 30, minRoomWidth: 3, minRoomLength: 3, sizeVariance: 30, entrances: 2, building: true, seed: 'bld-circ', ...extra });
  {
    const rooms = one({ circulation: 'rooms' });
    if (rooms.halls.length !== 0) fail('building', 'room to room should have no corridors');
    const hall = one({ circulation: 'hall' });
    const great = hall.rooms.filter((r) => r.role === 'hall');
    if (great.length !== 1 || hall.halls.length !== 0) fail('building', 'a great hall building should have one great hall and no corridors');
    else if (great[0].area < Math.max(...hall.rooms.filter((r) => r !== great[0]).map((r) => r.area))) fail('building', 'the great hall should be the biggest room');
    const corr = one({ circulation: 'corridor' });
    if (corr.halls.length !== 1 || corr.halls[0].rooms.length < 8) fail('building', `corridors should serve most rooms, not ${corr.halls[0] && corr.halls[0].rooms.length}`);
    const mix = one({ circulation: 'mix' });
    if (mix.halls.length !== 1 || mix.rooms.filter((r) => r.role === 'hall').length !== 1) fail('building', 'mix should have a corridor and a great hall');
    // round a courtyard, mix is a cloister on three sides with rooms opening straight onto the courtyard
    const cm = one({ footprint: 'courtyard', circulation: 'mix' });
    const yard = cm.rooms.find((r) => r.role === 'courtyard');
    const ontoYard = cm.connections.filter((c) => c.type === 'door' && c.rooms.includes(yard.id)).length;
    if (cm.halls.length !== 1 || ontoYard === 0) fail('building', `courtyard mix should have a cloister and rooms opening onto the courtyard (${ontoYard} do)`);
    const cc = one({ footprint: 'courtyard', circulation: 'corridor' });
    const ccYard = cc.rooms.find((r) => r.role === 'courtyard');
    if (cc.connections.some((c) => c.type === 'door' && c.rooms.includes(ccYard.id))) fail('building', 'with a full cloister, no room should open straight onto the courtyard');
    if (!cc.halls[0].rooms.includes(ccYard.id)) fail('building', 'the cloister should open onto the courtyard');
  }

  // settings: errors, defaults, and what building mode leaves out
  {
    const base = { roomCount: 9, avgRoomSize: 30, sizeVariance: 30, entrances: 1, seed: 'bld-set' };
    const err = (raw) => { try { DM.generateDungeon(raw); return null; } catch (e) { return e.message; } };
    if (!err({ ...base, building: true, footprint: 'oval' })) fail('building', 'an unknown footprint should be refused');
    if (!err({ ...base, building: true, circulation: 'stairs' })) fail('building', 'an unknown circulation should be refused');
    if (!err({ ...base, building: 'yes' })) fail('building', 'building should have to be true or false');
    const dflt = DM.generateDungeon({ ...base, building: true });
    if (dflt.building.footprint !== 'rect' || dflt.building.circulation !== 'corridor') fail('building', `the defaults should be rectangle and corridors, not ${JSON.stringify(dflt.building)}`);
    const off = DM.generateDungeon({ ...base, connectionType: 'hall' });
    if ('building' in off.params || 'footprint' in off.params || 'circulation' in off.params || off.building) fail('building', 'a dungeon made without building mode should carry none of its settings');
    // the settings building mode sets itself are not asked for: odd ones are simply overridden
    const odd = DM.generateDungeon({ ...base, building: true, roomShapes: ['L'], spacing: 'wide', hallTypes: ['curly'], connectionType: 'door' });
    if (odd.rooms.some((r) => r.kind !== 'rect')) fail('building', 'building mode should override room shapes');
  }

  // links: building, footprint and circulation go in; the settings building mode sets itself stay out; and back again
  for (const [footprint, circulation] of [['rect', 'corridor'], ['courtyard', 'mix'], ['random', 'hall'], ['rect', 'rooms']]) {
    const d = DM.generateDungeon({ roomCount: 12, avgRoomSize: 30, sizeVariance: 30, entrances: 2, building: true, footprint, circulation, seed: `bld-link-${footprint}` });
    const text = DM.encodeShare({ params: d.params, display: {} });
    if (!text.includes('bld=1')) fail('building link', `a building link does not name building mode: ${text}`);
    for (const key of ['shapes=', 'spacing=', 'halls=', 'conn=']) if (text.includes(key)) fail('building link', `a building link names ${key.slice(0, -1)}, which building mode sets itself: ${text}`);
    const back = DM.decodeShare(text).form;
    if (back.building !== true || back.footprint !== footprint || back.circulation !== circulation) fail('building link', `${footprint}/${circulation} came back as ${back.footprint}/${back.circulation}`);
    const again = DM.generateDungeon({ ...DM.formDefaults(), ...back });
    if (JSON.stringify(again) !== JSON.stringify(d)) fail('building link', `${footprint}/${circulation}: the link made a different building`);
  }
  if (DM.encodeShare({ params: DM.generateDungeon({ roomCount: 9, avgRoomSize: 30, sizeVariance: 30, entrances: 1, connectionType: 'hall', seed: 'nb' }).params, display: {} }).includes('bld=')) fail('building link', 'a link without building mode names it');

  // editing a building: doors, hallways and rooms can be changed like any other dungeon, and it keeps its rooms' roles
  {
    const d = DM.generateDungeon({ roomCount: 14, avgRoomSize: 30, minRoomWidth: 3, minRoomLength: 3, sizeVariance: 30, entrances: 2, building: true, footprint: 'courtyard', circulation: 'corridor', seed: 'bld-edit' });
    checkEdited(d, 'building edit (as made)');
    // take a doorway or opening out, then put a door back in the same wall
    const conn = d.connections.find((c) => c.type === 'door') || d.connections[0];
    const o = conn.openings[0];
    const at = { x: o.x, y: o.y, d: o.d };
    if (!DM.removeOpening(d, o).ok) fail('building edit', 'a door could not be taken out');
    checkEdited(d, 'building edit (door out)');
    const back = DM.addDoor(d, at.x, at.y, at.d);
    if (!back.ok) fail('building edit', `the door could not be put back: ${back.reason}`);
    checkEdited(d, 'building edit (door back)');
    // delete the cloister, then a room
    if (d.halls.length && !DM.deleteHall(d, d.halls[0].id).ok) fail('building edit', 'the cloister could not be deleted');
    checkEdited(d, 'building edit (cloister gone)');
    const victim = d.rooms.find((r) => !r.role && !d.entrances.some((e) => e.room === r.id));
    if (victim && !DM.deleteRoomProblem(d, victim.id) && !DM.deleteRoom(d, victim.id).ok) fail('building edit', 'a room could not be deleted');
    checkEdited(d, 'building edit (room gone)');
    if (!d.rooms.some((r) => r.role === 'courtyard')) fail('building edit', 'the courtyard lost its role after editing');
    if (!d.building) fail('building edit', 'the building summary was lost after editing');
  }

  // building a level again (with other numbers) keeps the building's outline, its courtyard on level 1 only, and its stairs out of the courtyard
  for (const [i, footprint] of ['courtyard', 'rect', 'courtyard', 'random'].entries()) {
    const d = DM.generateDungeon({ roomCount: 12, avgRoomSize: 25, minRoomWidth: 3, minRoomLength: 3, sizeVariance: 30, entrances: 2, building: true, footprint, circulation: DM.BUILDING_CIRCULATIONS[i], levels: 3, levelStairs: 2, seed: `bld-regen-${i}` });
    const outline = (f) => JSON.stringify(boxOf(covered(f)));
    const before = outline(d);
    for (const n of [2, 1, 3]) {
      const r = DM.regenerateLevel(d, n, { seed: `again-${n}` });
      const ctx = `building regenerate ${d.seed} level ${n}`;
      if (!r.ok) { fail(ctx, r.reason); continue; }
      const floors = [d, ...d.floors];
      const boxes = floors.map(outline);
      if (new Set(boxes).size !== 1 || boxes[0] !== before) fail(ctx, `the outline changed: ${before} became ${boxes.join(' / ')}`);
      if (d.building.footprint === 'courtyard' && floors[0].rooms.filter((r2) => r2.role === 'courtyard').length !== 1) fail(ctx, 'level 1 lost its courtyard');
      if (floors.slice(1).some((f) => f.rooms.some((r2) => r2.role === 'courtyard'))) fail(ctx, 'a courtyard below level 1');
      for (const st of d.stairs) if (floors[st.upper - 1].rooms.find((r2) => r2.id === st.upperRoom)?.role === 'courtyard') fail(ctx, `stair ${st.letter} is in the courtyard`);
      for (const [k, fl] of floors.entries()) checkDungeon(k === 0 ? d : { ...fl, params: { ...d.params, entrances: fl.entrances.length }, level: fl.level, stairs: d.stairs }, `${ctx} (floor ${k + 1})`);
    }
  }

  console.log(`  ${made} buildings (${floorsChecked} floors) across all 8 kinds, outlines ${Math.round((fillTotal / floorsChecked) * 100)}% floor on average, ${stairsChecked} stairs checked, ${fallbacks} small buildings fell back to simpler circulation (with a warning)`);
}

// ---- encounters in the rooms (src/encounters.js) ----
// With a stand-in for Duckweed's Encounter Roller (the real one is private and not in this repo), and with the real one too if
// a copy is found (ENCOUNTER_ROLLER, or a duckweeds-encounter-roller folder beside this repo).
{
  console.log('\nEncounters');
  const fs = require('fs');
  const path = require('path');
  const stub = {
    catalog: [],
    ZONES: { neutral: { name: 'Neutral' } },
    GANGS: { kingless: { name: 'Kingless' } },
    hashSeed: (v) => { let h = 7; for (const c of String(v)) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0; return h; },
    roll(o) {
      const n = this.hashSeed(o.seed);
      const hit = o.area === 'certain' || n % 3 === 0;
      const r = { code: `C1.${o.levels.join('-')}.x..f.${n.toString(36)}.`, check: { roll: 1 + (n % 6), hit }, summary: 'No encounter' };
      if (!hit) return r;
      r.type = { name: 'Wolves' };
      r.encounter = { ok: true, difficulty: o.difficulty, total: 100 + (n % 7) * 50, label: '', theme: { name: 'Wolf pack', text: 'A pack.' }, window: { floor: 1, ceil: 999 },
        groups: [{ count: 1 + (n % 4), xp: 50, monster: { name: 'Wolf', cr: '1/4', xp: 50, source: 'MM 2024', url: '' } }] };
      r.spot = { name: 'Both spot each other', effect: 'No surprise.' };
      r.summary = 'wolves';
      return r;
    },
  };
  const lines = (d) => DM.allRooms(d).map((r) => DM.encounterLine(r.encounter)).join('|');
  const on = { on: true, party: [4, 4, 5], difficulty: 'high', chance: 'treacherous', zone: 'dwarves', gang: 'kingless' };

  // links: only named when on, the starting values left out, and read back the same
  if (DM.encodeShare({ params: { seed: 5 }, encounters: { settings: DM.encounterDefaults() } }) !== `v=${DM.LINK_VERSION}&seed=5`) fail('encounters', 'encounters that are off should not be in a link');
  const text = DM.encodeShare({ params: { seed: 5 }, encounters: { settings: on, rerolls: { '1-3': 2, '1-0': 1 } } });
  if (!text.endsWith('&enc=1&encp=4-4-5&encd=h&enca=t&encz=dwarves&enct=shapes&encr=1-0.1,1-3.2')) fail('encounters', `link text: ${text}`);
  // Random encounter (group shapes, as in the roller's Single encounter mode) is the starting table, but a link that names no
  // table is from before it and means Countryside; a link that names no difficulty means Moderate
  if (DM.encounterDefaults().table !== 'shapes') fail('encounters', 'Random encounter should be the starting table');
  if (DM.encounterDefaults().difficulty !== 'low+moderate+high') fail('encounters', 'every difficulty should start on');
  if (DM.decodeShare('v=4&seed=5&enc=1').encounters.settings.difficulty !== 'moderate' || DM.parseEncounterSettingsCode('').difficulty !== 'moderate') fail('encounters', 'a link with no encd should roll at Moderate, as it always did');
  {
    const several = DM.encodeShare({ params: { seed: 5 }, encounters: { settings: { on: true, difficulty: 'high+low', env: 'swamp+forest', types: ['undead'] }, rooms: { '1-2': { on: true, difficulty: 'low+moderate', env: 'hill+urban' } } } });
    if (!several.includes('&encd=lmh') && !several.includes('&encd=lh')) fail('encounters', `several difficulties in a link: ${several}`);
    const sb = DM.decodeShare(several).encounters;
    if (sb.settings.difficulty !== 'low+high' || sb.settings.env !== 'forest+swamp' || sb.settings.types.join() !== 'undead' || sb.rooms['1-2'].difficulty !== 'low+moderate' || sb.rooms['1-2'].env !== 'hill+urban') fail('encounters', `several difficulties and habitats read back wrong: ${several} ${JSON.stringify(sb)}`);
    if (DM.encodeShare({ params: { seed: 5 }, encounters: { settings: { on: true, difficulty: 'moderate', table: 'wilds' } } }).includes('encd')) fail('encounters', 'Moderate alone should still need no encd');
  }
  if (DM.decodeShare('v=4&seed=5&enc=1').encounters.settings.table !== 'coville') fail('encounters', 'a link with no enct should roll on Countryside, as it always did');
  if (/enct/.test(DM.encodeShare({ params: { seed: 5 }, encounters: { settings: { on: true, table: 'coville' } } }))) fail('encounters', 'Countryside should still need no enct');
  if (DM.parseEncounterSettingsCode('dh').table !== 'coville' || DM.encounterSettingsCode({ on: true, table: 'coville', difficulty: 'moderate' }) !== '' || DM.encounterSettingsCode({ on: true }) !== 'dlmh.tshapes') fail('encounters', 'room settings codes should keep reading no table as Countryside');
  const back = DM.decodeShare(text).encounters;
  if (!back || JSON.stringify(back.settings) !== JSON.stringify(DM.cleanEncounterSettings(on)) || JSON.stringify(back.rerolls) !== '{"1-0":1,"1-3":2}') fail('encounters', `link read back wrong: ${JSON.stringify(back)}`);
  // filled habitats (link version 5): older links roll without them, and say so when shared again (ench=0, room code h0)
  if (DM.decodeShare('v=4&seed=5&enc=1').encounters.settings.habitats !== false) fail('encounters', 'a version 4 link should roll without the filled habitats');
  if (DM.decodeShare('v=4&seed=5&enc=1&encs=1-2~dh').encounters.rooms['1-2'].habitats !== false) fail('encounters', 'a version 4 room code should roll without the filled habitats');
  if (DM.decodeShare(DM.encodeShare({ params: { seed: 5 }, encounters: { settings: { on: true } } })).encounters.settings.habitats !== 3) fail('encounters', 'a new link should roll with the habitats of today');
  // link version 6: creatures of a group share a habitat. Version 5 links roll as they did, and say so when shared again (ench=1, h1)
  {
    const v5 = DM.decodeShare('v=5&seed=5&enc=1&encs=1-2~dh,1-3~h0').encounters;
    if (v5.settings.habitats !== true || v5.rooms['1-2'].habitats !== true || v5.rooms['1-3'].habitats !== false) fail('encounters', `a version 5 link should roll by its own rules: ${JSON.stringify(v5)}`);
    if (DM.decodeShare('v=5&seed=5&enc=1&ench=0').encounters.settings.habitats !== false) fail('encounters', 'a version 5 link with ench=0 should keep it');
    const again = DM.encodeShare({ params: { seed: 5 }, encounters: v5 });
    if (!/ench=1/.test(again) || JSON.stringify(DM.decodeShare(again).encounters) !== JSON.stringify(v5)) fail('encounters', `a version 5 link's encounters should survive a new link: ${again}`);
    if (DM.decodeShare('v=5&enc=1', { kept: true }).encounters.settings.habitats !== 3) fail('encounters', 'settings kept from version 5 should take the rules of today');
  }
  {
    const again = DM.encodeShare({ params: { seed: 5 }, encounters: { settings: { on: true, habitats: false }, rooms: { '1-2': { on: true, habitats: false, difficulty: 'high' } } } });
    const back5 = DM.decodeShare(again).encounters;
    if (!/ench=0/.test(again) || back5.settings.habitats !== false || back5.rooms['1-2'].habitats !== false) fail('encounters', `rolled-without-habitats settings should survive a new link: ${again}`);
  }
  // source books: only named when they are not the usual ones, so every older link keeps to those
  {
    const s = { on: true, books: '2j' };
    const text = DM.encodeShare({ params: { seed: 5 }, encounters: { settings: s, rooms: { '1-2': { on: true, books: 'f1' } } } });
    const back = DM.decodeShare(text).encounters;
    if (!/&encb=2j(&|$)/.test(text) || back.settings.books !== '2j' || back.rooms['1-2'].books !== 'f1') fail('encounters', `source books in a link: ${text} ${JSON.stringify(back)}`);
    if (DM.decodeShare('v=6&seed=5&enc=1').encounters.settings.books !== '' || /encb/.test(DM.encodeShare({ params: { seed: 5 }, encounters: { settings: { on: true } } }))) fail('encounters', 'a link that names no books should mean the usual ones');
    for (const bad of ['0', 'A', '<b>', 'x'.repeat(20), 5, null]) if (DM.cleanEncounterSettings({ books: bad }).books !== '') fail('encounters', `books ${bad} should not be taken`);
    if (DM.sameEncounterSettings(s, { on: true })) fail('encounters', 'other books are other settings');
  }
  const junk = DM.decodeShare('v=2&seed=5&enc=1&encp=0-99&encd=x&enca=q&encz=Bad Zone&encr=1-1.x,zz').encounters;
  if (!junk || JSON.stringify(junk.settings) !== JSON.stringify({ ...DM.encounterDefaults(), on: true, difficulty: 'moderate', table: 'coville', habitats: false }) || Object.keys(junk.rerolls).length) fail('encounters', `bad values in a link should fall back: ${JSON.stringify(junk)}`);
  const themed = DM.encodeShare({ params: { seed: 5 }, encounters: { settings: { on: true, difficulty: 'moderate', table: 'random', types: ['undead', 'ooze'] } } });
  if (!themed.endsWith('&enc=1&enct=random&ency=ooze,undead')) fail('encounters', `table and types in a link: ${themed}`);
  const themedBack = DM.decodeShare(themed).encounters.settings;
  if (themedBack.table !== 'random' || themedBack.types.join() !== 'ooze,undead') fail('encounters', `table and types read back wrong: ${JSON.stringify(themedBack)}`);
  // a theme picks its own creatures: the creature types are not used, nor put in a link
  const crypt = DM.encodeShare({ params: { seed: 5 }, encounters: { settings: { on: true, difficulty: 'moderate', table: 'crypt', types: ['undead'] } } });
  if (!crypt.endsWith('&enc=1&enct=crypt')) fail('encounters', `creature types with a theme should not be in a link: ${crypt}`);
  if (DM.encounterTypesInUse({ table: 'crypt', types: ['undead'] }).length || DM.encounterTypesInUse({ table: 'random', types: ['undead'] }).join() !== 'undead' || DM.encounterTypesInUse({ table: 'shapes', types: ['undead'] }).join() !== 'undead') fail('encounters', 'creature types are used only with Random monsters and Random encounter');
  const env = DM.decodeShare(DM.encodeShare({ params: { seed: 5 }, encounters: { settings: { on: true, table: 'wilds', env: 'swamp' } } })).encounters.settings;
  if (env.env !== 'swamp' || env.table !== 'wilds') fail('encounters', `environment in a link read back wrong: ${JSON.stringify(env)}`);
  if (DM.decodeShare('v=2&seed=5').encounters !== null) fail('encounters', 'a link without enc=1 has no encounters');
  if (JSON.stringify(DM.parseParty('3, 3 4')) !== '[3,3,4]' || DM.parseParty('3, 21') !== null || DM.parseParty('') !== null) fail('encounters', 'party levels are read wrong');

  // rolling: the same every time, never touches the map, kept on the rooms; one reroll changes one room; a link replays it
  for (const levels of [1, 3]) {
    const make = () => DM.generateDungeon({ roomCount: 14, avgRoomSize: 30, sizeVariance: 30, entrances: 1, connectionType: 'hall', levels, seed: `enc-${levels}` });
    const d = make();
    const map = JSON.stringify(d);
    const state = DM.editState(d);
    const n = DM.rollEncounters(stub, d, { settings: { ...on, chance: 'dangerous' } });
    const ctx = `encounters ${levels} level(s)`;
    if (n < 1 || n >= DM.allRooms(d).length) fail(ctx, `${n} of ${DM.allRooms(d).length} rooms got one at 1 in 3 (the stand-in hits about a third)`);
    if (DM.editState(d) !== state) fail(ctx, 'encounters must not count as edits');
    const strip = JSON.parse(JSON.stringify(d));
    delete strip.encounters;
    for (const r of DM.allRooms(strip)) delete r.encounter;
    if (JSON.stringify(strip) !== map) fail(ctx, 'encounters changed the dungeon itself');
    const again = make();
    DM.rollEncounters(stub, again, { settings: { ...on, chance: 'dangerous' } });
    if (lines(again) !== lines(d)) fail(ctx, 'the same dungeon and settings should give the same encounters');
    const before = lines(d).split('|');
    const room = DM.allRooms(d)[DM.allRooms(d).length - 1];
    DM.rerollRoom(stub, d, room);
    DM.rerollRoom(stub, d, room);
    const after = lines(d).split('|');
    if (before.slice(0, -1).join('|') !== after.slice(0, -1).join('|')) fail(ctx, 'a reroll changed another room');
    const link = DM.decodeShare(DM.encodeShare({ params: d.params, encounters: d.encounters }));
    const replay = DM.generateDungeon({ ...DM.formDefaults(), ...link.form });
    DM.rollEncounters(stub, replay, link.encounters);
    if (lines(replay) !== lines(d)) fail(ctx, 'the link did not bring back the same encounters');
    DM.rollEncounters(stub, d, { settings: { ...on, chance: 'certain' } });
    if (DM.encounterList(d).rooms.length !== DM.allRooms(d).length) fail(ctx, 'every room should have one with chance certain');
    const md = DM.encounterMarkdown(d);
    if (!md.startsWith('---\ntype: dungeon-encounters') || (md.match(/^## /gm) || []).length !== DM.allRooms(d).length) fail(ctx, 'the Markdown note is malformed');
    DM.rollEncounters(stub, d, { settings: { ...on, on: false } });
    if (d.encounters || DM.allRooms(d).some((r) => r.encounter)) fail(ctx, 'switching off should take every encounter away');
  }
  // settings are used only when rooms are rolled: a room rerolled with other settings keeps them, and a link brings that back
  {
    const make = () => DM.generateDungeon({ roomCount: 10, avgRoomSize: 30, sizeVariance: 30, entrances: 1, connectionType: 'hall', levels: 2, seed: 'enc-rooms' });
    const d = make();
    const base = { ...on, chance: 'certain' };
    DM.rollEncounters(stub, d, { settings: base });
    const room = DM.allRooms(d)[2];
    const k = DM.encounterRoomKey(room);
    const other = { ...base, party: [7, 7], table: 'random', types: ['undead', 'ooze'], env: 'swamp', zone: 'my_zone' };
    DM.rerollRoom(stub, d, room, other);
    if (!d.encounters.rooms || !DM.sameEncounterSettings(d.encounters.rooms[k], other)) fail('encounters', `a room rerolled with other settings should keep them: ${JSON.stringify(d.encounters)}`);
    if (!room.encounter.code.startsWith('C1.7-7.')) fail('encounters', 'the room was not rolled with its own settings');
    const text2 = DM.encodeShare({ params: d.params, encounters: d.encounters });
    if (!text2.includes(`&encs=${k}~p7-7.dh.ac.zmy_zone.trandom.yooze_undead.vswamp`)) fail('encounters', `a room's own settings in a link: ${text2}`);
    const link = DM.decodeShare(text2);
    const replay = make();
    DM.rollEncounters(stub, replay, link.encounters);
    if (lines(replay) !== lines(d) || DM.allRooms(replay)[2].encounter.code !== room.encounter.code) fail('encounters', 'a link with a room of its own settings did not bring back the same encounters');
    DM.rerollRoom(stub, d, room, base);
    if (d.encounters.rooms) fail('encounters', "a room rerolled with the dungeon's settings should drop its own");
    DM.rerollRoom(stub, d, room, other);
    const counts = JSON.stringify(d.encounters.rerolls);
    DM.rerollAllEncounters(stub, d, { ...base, party: [2, 2] });
    if (d.encounters.rooms || d.encounters.settings.party.join() !== '2,2' || DM.allRooms(d).some((r) => !r.encounter.code.startsWith('C1.2-2.'))) fail('encounters', 'Reroll all should roll every room with the new settings');
    if (DM.allRooms(d).some((r) => (d.encounters.rerolls[DM.encounterRoomKey(r)] || 0) !== (JSON.parse(counts)[DM.encounterRoomKey(r)] || 0) + 1)) fail('encounters', 'Reroll all should give every room fresh dice');
    if (JSON.stringify(DM.parseEncounterSettingsCode('')) !== JSON.stringify({ ...DM.encounterDefaults(), on: true, difficulty: 'moderate', table: 'coville' })) fail('encounters', 'an empty settings code is the starting settings');
    const trial = DM.trialEncounterRolls(stub, base);
    if (trial.tries !== 24 || trial.fits !== 24) fail('encounters', `trial rolls: ${JSON.stringify(trial)}`);
  }
  // one room's encounter removed: only that one, with its loot, in a link too, until it is rolled again
  {
    const make = () => DM.generateDungeon({ roomCount: 10, avgRoomSize: 30, sizeVariance: 30, entrances: 1, connectionType: 'hall', levels: 2, seed: 'enc-remove' });
    const d = make();
    DM.rollEncounters(stub, d, { settings: { ...on, chance: 'certain' } });
    const [a, b] = DM.allRooms(d);
    const [ka, kb] = [a, b].map(DM.encounterRoomKey);
    d.encounters.treasure = { [ka]: { kind: 'hoard', n: 1 } };
    const before = lines(d).split('|');
    const history = new DM.EditHistory();
    const was = history.snapshot(d);
    if (!DM.removeEncounter(d, a) || a.encounter || d.encounters.treasure) fail('encounters remove', 'the encounter and its loot should be gone');
    if (lines(d).split('|').slice(1).join('|') !== before.slice(1).join('|')) fail('encounters remove', 'another room changed');
    if (DM.removeEncounter(d, a)) fail('encounters remove', 'an empty room has nothing to remove');
    history.push(d, 'Remove', was);
    history.undo(d);
    if (history.snapshot(d) !== was) fail('encounters remove', 'undo should bring it back');
    history.redo(d);
    const rooms = DM.allRooms(d);
    DM.removeEncounter(d, rooms[1]);
    const text = DM.encodeShare({ params: d.params, encounters: d.encounters });
    if (!text.endsWith(`&encx=${ka},${kb}`)) fail('encounters remove', `link text: ${text}`);
    const replay = make();
    DM.rollEncounters(stub, replay, DM.decodeShare(text).encounters);
    if (lines(replay) !== lines(d)) fail('encounters remove', 'a link should leave the same rooms empty');
    DM.rerollRoom(stub, d, rooms[2]);
    if (rooms[0].encounter || rooms[1].encounter || d.encounters.removed.join() !== `${ka},${kb}`) fail('encounters remove', 'rerolling another room should leave removed ones empty');
    DM.rerollRoom(stub, d, rooms[0]);
    if (!rooms[0].encounter || d.encounters.removed.join() !== kb) fail('encounters remove', 'a removed room can be rolled again');
    DM.rerollAllEncounters(stub, d, { ...on, chance: 'certain' });
    if (d.encounters.removed || DM.allRooms(d).some((r) => !r.encounter)) fail('encounters remove', 'Reroll all rolls every room');
    if (DM.decodeShare('v=6&seed=5&enc=1&encx=zz,1-1,1-1,<b>').encounters.removed.join() !== '1-1') fail('encounters remove', 'bad room keys in a link should be left out');
  }
  // an encounter placed by hand: always one, only in that room, undone in one step, back from a link, and kept by Reroll all
  {
    const make = () => DM.generateDungeon({ roomCount: 10, avgRoomSize: 30, sizeVariance: 30, entrances: 1, connectionType: 'hall', levels: 2, seed: 'enc-place' });
    const rare = { ...on, chance: 'wilderness' };
    const d = make();
    const history = new DM.EditHistory();
    const was = history.snapshot(d);
    const room = DM.allRooms(d)[4];
    const k = DM.encounterRoomKey(room);
    const only = (x, id) => DM.encounterList(x).rooms.map(DM.encounterRoomKey).join() === id;
    if (!DM.placeEncounter(stub, d, room, { ...rare, on: false }) || !DM.isPlacedEncounter(room) || !only(d, k)) fail('encounters place', 'only the room clicked should have an encounter');
    if (d.encounters.settings.on !== true || d.encounters.settings.chance !== 'wilderness') fail('encounters place', 'the dungeon should have encounters on, with the chance it was set to');
    const replay = make();
    DM.rollEncounters(stub, replay, DM.decodeShare(DM.encodeShare({ params: d.params, encounters: d.encounters })).encounters);
    if (lines(replay) !== lines(d)) fail('encounters place', 'a link should bring back the placed encounter and nothing else');
    for (let i = 0; i < 12; i++) if (!DM.placeEncounter(stub, d, room, rare) || !only(d, k)) fail('encounters place', 'rolling a placed encounter again should always give one');
    for (let i = 0; i < 12; i++) {
      DM.rerollAllEncounters(stub, d, rare);
      if (!DM.isPlacedEncounter(room)) fail('encounters place', 'Reroll all should keep an encounter in the room it was placed in');
    }
    if (DM.allRooms(d).filter(DM.isPlacedEncounter).length !== 1) fail('encounters place', 'rolled encounters are not placed ones');
    history.push(d, 'Place', was);
    history.undo(d);
    if (history.snapshot(d) !== was) fail('encounters place', 'undo should leave the dungeon as it was');
    const none = { ...stub, roll: (ask) => ({ ...stub.roll(ask), encounter: null }) };
    if (DM.placeEncounter(none, d, DM.allRooms(d)[0], rare) || history.snapshot(d) !== was) fail('encounters place', 'when nothing fits, the dungeon should stay as it was');
  }
  // loot in rooms, with a stand-in for the Loot Generator (and the real one below, when there is a copy)
  {
    const lootStub = {
      forEncounter: (inp, o) => ({ kind: o.kind, summary: `${o.kind} ${o.seed}`, total: 1, parts: o.kind === 'hoard'
        ? [{ money: [{ amount: 5, unit: 'gp' }], valuables: [], items: [{ name: 'Wand', rarity: 'rare', value: 4000 }], link: '#s=' + o.seed }]
        : inp.monsters.map((m) => ({ creature: m.name, count: m.count, money: [{ amount: 3, unit: 'gp' }] })) }),
      lineText: (v) => v.name, lineGp: () => 0, ddbUrl: () => 'https://x/wand', RARITY_LABEL: { rare: 'Rare' },
    };
    const make = () => DM.generateDungeon({ roomCount: 8, avgRoomSize: 30, sizeVariance: 30, entrances: 1, connectionType: 'hall', seed: 'enc-loot' });
    const d = make();
    DM.rollEncounters(stub, d, { settings: { ...on, chance: 'certain' } });
    const [r0, r1] = DM.allRooms(d);
    const map = JSON.stringify(DM.allRooms(d).map((r) => r.encounter.code));
    DM.rollTreasure(lootStub, d, r0);
    DM.rollTreasure(lootStub, d, r1, 'hoard');
    DM.rollTreasure(lootStub, d, r1, 'hoard');
    if (r0.encounter.treasure.summary !== `individual ${r0.encounter.code}:loot` || r1.encounter.treasure.summary !== `hoard ${r1.encounter.code}:loot:2`) fail('encounters loot', `loot seeds: ${r0.encounter.treasure.summary} / ${r1.encounter.treasure.summary}`);
    if (JSON.stringify(DM.allRooms(d).map((r) => r.encounter.code)) !== map) fail('encounters loot', 'rolling loot should not change any encounter');
    const text = DM.encodeShare({ params: d.params, encounters: d.encounters });
    const k0 = DM.encounterRoomKey(r0), k1 = DM.encounterRoomKey(r1);
    if (!text.includes(`&encl=${[[k0, 'i1'], [k1, 'h2']].sort().map((x) => x.join('.')).join(',')}`) && !text.includes(`&encl=${k0}.i1,${k1}.h2`) && !text.includes(`&encl=${k1}.h2,${k0}.i1`)) fail('encounters loot', `loot in a link: ${text}`);
    const replay = make();
    DM.rollEncounters(stub, replay, DM.decodeShare(text).encounters);
    if (DM.allRooms(replay)[1].encounter.treasure) fail('encounters loot', 'loot needs the Loot Generator to be rolled');
    DM.applyTreasure(lootStub, replay);
    if (JSON.stringify(DM.allRooms(replay)[1].encounter.treasure) !== JSON.stringify(r1.encounter.treasure)) fail('encounters loot', 'a link did not bring back the same loot');
    const md = DM.encounterMarkdown(d);
    if (!md.includes(`[Encounter Roller](https://encounter.duckweed.dev/dist/#${r0.encounter.code})`)) fail('encounters', 'the Markdown note should link each encounter to the roller');
    if (DM.encounterRollerLink('C1.3."> x.a+b') !== 'https://encounter.duckweed.dev/dist/#C1.3.%22%3E%20x.a+b') fail('encounters', `a roller link: ${DM.encounterRollerLink('C1.3."> x.a+b')}`);
    if (!md.includes('* **Loot.** hoard') || !md.includes('[Wand](https://x/wand)')) fail('encounters loot', 'the Markdown note should list the loot');
    DM.rerollRoom(stub, d, r1, d.encounters.settings);
    if (r1.encounter.treasure || d.encounters.treasure[k1] || !r0.encounter.treasure) fail('encounters loot', "rerolling a room should take only that room's loot away");
    DM.rerollAllEncounters(stub, d, d.encounters.settings);
    if (d.encounters.treasure || DM.allRooms(d).some((r) => r.encounter.treasure)) fail('encounters loot', 'Reroll all should take all loot away');
    const realLoot = [process.env.LOOT_GENERATOR, path.join(__dirname, '..', '..', 'Loot-Generator', 'loot.js')].find((f) => f && fs.existsSync(f));
    if (realLoot) {
      const L = require(path.resolve(realLoot));
      const t = DM.rollTreasure(L, d, r0, 'hoard');
      if (!t || t.kind !== 'hoard' || !t.list.length || !t.link.startsWith('https://loot.duckweed.dev/#')) fail('encounters loot', `real Loot Generator: ${JSON.stringify(t)}`);
      else console.log(`  real Loot Generator (${realLoot}): ${t.summary}`);
    }
  }
  let threw = false;
  try { DM.rollEncounters(null, DM.generateDungeon({ roomCount: 3, avgRoomSize: 20, sizeVariance: 0, entrances: 1, connectionType: 'door', seed: 1 }), { settings: on }); } catch (err) { threw = /not loaded/.test(err.message); }
  if (!threw) fail('encounters', 'rolling with no roller should say the roller is not loaded');

  // the real roller, when there is a copy of it
  const real = [process.env.ENCOUNTER_ROLLER, path.join(__dirname, '..', '..', 'duckweeds-encounter-roller', 'dist', 'encounters.js')].find((f) => f && fs.existsSync(f));
  if (real) {
    const E = require(path.resolve(real));
    {
      // the books setting is the roller's own code for a set of books, and rooms draw from those
      const some = ['ToB1', 'MM 2024'];
      const code = DM.encounterBooksCode(E, some);
      const usual = E.BOOKS.filter((b) => b[2]).map((b) => b[0]);
      if (DM.encounterBooks(E, code).slice().sort().join() !== some.slice().sort().join()) fail('real roller', `books ${code} read back as ${DM.encounterBooks(E, code)}`);
      if (DM.encounterBooksCode(E, usual.slice().reverse()) !== '' || DM.encounterBooks(E, '').join() !== usual.join() || DM.encounterBooks(E, 'zzzz!').join() !== usual.join()) fail('real roller', 'the usual books should need no code');
      const bd = DM.generateDungeon({ ...DM.formDefaults(), seed: 'books', roomCount: 30 });
      DM.rollEncounters(E, bd, { settings: { on: true, chance: 'certain', books: DM.encounterBooksCode(E, ['ToB1']) } });
      const from = new Set(DM.allRooms(bd).filter((r) => r.encounter.ok).flatMap((r) => r.encounter.code.split('.')[4]));
      const names = DM.allRooms(bd).flatMap((r) => r.encounter.creatures || []).map((c) => E.byName.get(c.name.toLowerCase()).book);
      if (from.size !== 1 || !names.length || names.some((b) => b !== 'ToB1')) fail('real roller', `rooms with only Tome of Beasts on drew from ${[...new Set(names)]}`);
    }
    const d = DM.generateDungeon({ roomCount: 20, avgRoomSize: 30, sizeVariance: 30, entrances: 1, connectionType: 'hall', levels: 2, seed: 'real-roller' });
    DM.rollEncounters(E, d, { settings: { ...on, chance: 'certain', zone: 'neutral' } });
    const list = DM.encounterList(d);
    if (list.rooms.length !== DM.allRooms(d).length) fail('real roller', 'every room should have an encounter with chance certain');
    for (const r of list.rooms) {
      const e = r.encounter;
      if (E.roll(e.code).summary !== e.summary) fail('real roller', `room ${DM.roomTag(r)}: its seed code does not replay in the roller`);
      if (E.decodeSeed(e.code).s.a !== '1' || E.decodeSeed(e.code).s.x !== '') fail('real roller', `room ${DM.roomTag(r)}: its code should be a single encounter (Certain, no hex)`);
      if (e.creatures && e.ok && e.creatures.reduce((n, c) => n + c.count * c.xp, 0) !== e.xp) fail('real roller', `room ${DM.roomTag(r)}: the XP does not add up`);
    }
    console.log(`  real roller (${real}): ${list.rooms.length} rooms, ${list.fights} fights, ${list.loot} loot, ${list.xp} XP`);
    // a dungeon table and a creature-type filter: every creature keeps to the types, and a room that fit nothing was rolled again
    if (E.TABLES && E.TABLES.random) {
      DM.rollEncounters(E, d, { settings: { ...on, chance: 'certain', zone: 'neutral', table: 'random', types: ['undead'] } });
      const cats = new Map(E.catalog.map((m) => [m.name, m.type]));
      let fits = 0;
      for (const r of DM.allRooms(d)) {
        const e = r.encounter;
        if (!e || !e.creatures) continue;
        if (e.ok) fits++;
        for (const c of e.creatures) if (cats.has(c.name) && cats.get(c.name) !== 'undead') fail('real roller', `room ${DM.roomTag(r)} has ${c.name}, not undead`);
        if (E.roll(e.code).summary !== e.summary) fail('real roller', `room ${DM.roomTag(r)}: its Random monsters seed code does not replay`);
      }
      if (fits < DM.allRooms(d).length * 0.8) fail('real roller', `only ${fits} of ${DM.allRooms(d).length} Random monsters rooms fit the budget`);
      console.log(`  Random monsters, undead only: ${fits} of ${DM.allRooms(d).length} rooms fit`);
    }
  } else console.log('  no copy of the encounter roller found beside this repo: checked with a stand-in only');
}

// ---- double doors: doors into hallways 2 or more squares wide can be two doors side by side ---------------------------
{
  console.log('\nDouble doors');
  const { DX, DY } = DM.DIRS;
  const check = (d, label) => {
    let n = 0;
    for (const f of [d, ...(d.floors || [])]) {
      const room = new Map();
      for (const r of f.rooms) for (const [x, y] of r.cells) room.set(`${x},${y}`, r.id);
      const hall = new Map();
      for (const h of f.halls) for (const [x, y] of h.cells) hall.set(`${x},${y}`, h.id);
      for (const c of f.connections) {
        for (const o of c.openings) {
          if (!o.double) continue;
          n++;
          if (c.type !== 'hall') fail('double doors', `${label}: a doorway between rooms is a double door`);
          if (o.style !== 'door' && o.style !== 'open') fail('double doors', `${label}: a double door was made as ${o.style}`);
          const leaf = DM.doubleLeaf(o);
          // both doors join the same room to the same hallway: nothing floats in empty space or opens onto it
          for (const [x, y] of [[o.x, o.y], [leaf.x, leaf.y]]) {
            if (room.get(`${x},${y}`) !== o.room) fail('double doors', `${label}: a door of a double door at (${x},${y}) is not on room ${o.room}`);
            if (hall.get(`${x + DX[o.d]},${y + DY[o.d]}`) !== c.hall) fail('double doors', `${label}: a door of a double door at (${x},${y}) does not open onto its hallway`);
          }
          if (Math.abs(leaf.x - o.x) + Math.abs(leaf.y - o.y) !== 1) fail('double doors', `${label}: the two doors are not side by side`);
        }
      }
    }
    return n;
  };
  const counts = {};
  for (const dd of DM.DOUBLE_DOORS) {
    counts[dd] = 0;
    for (let i = 0; i < 12; i++) counts[dd] += check(DM.generateDungeon({ ...DM.formDefaults(), hallDoors: 'all', doubleDoors: dd, seed: `dd-${i}` }), `${dd} ${i}`);
  }
  if (counts.none !== 0) fail('double doors', 'None made double doors');
  if (!(counts.less > 0 && counts.less < counts.more && counts.more < counts.all)) fail('double doors', `Less, More and All should make more and more double doors: ${JSON.stringify(counts)}`);
  // wider hallways, several levels and building mode too
  check(DM.generateDungeon({ ...DM.formDefaults(), hallWidth: 3, doubleDoors: 'all', seed: 'dd-w3' }), 'width 3');
  check(DM.generateDungeon({ ...DM.formDefaults(), levels: 3, doubleDoors: 'all', seed: 'dd-levels' }), 'levels');
  if (check(DM.generateDungeon({ ...DM.formDefaults(), building: true, doubleDoors: 'all', seed: 'dd-bld' }), 'building') === 0) fail('double doors', 'a building with wide corridors got no double doors on All');
  // ignored for hallways 1 square wide
  {
    const d = DM.generateDungeon({ ...DM.formDefaults(), hallWidth: 1, hallDoors: 'all', doubleDoors: 'all', seed: 'dd-narrow' });
    if (d.connections.some((c) => c.openings.some((o) => o.double))) fail('double doors', 'double doors in hallways 1 square wide');
  }
  // the setting changes only the doors: the same rooms and hallways whatever it is
  const plan = (d) => JSON.stringify([d.rooms.map((r) => r.cells), d.halls.map((h) => h.cells), d.connections.map((c) => c.openings.map((o) => [o.x, o.y, o.d, o.style])), d.entrances]);
  const base = DM.generateDungeon({ ...DM.formDefaults(), doubleDoors: 'none', seed: 'dd-same' });
  for (const dd of ['less', 'more', 'all']) if (plan(DM.generateDungeon({ ...DM.formDefaults(), doubleDoors: dd, seed: 'dd-same' })) !== plan(base)) fail('double doors', `Double doors ${dd} moved rooms, hallways or doors`);
  // Hallway doors only says which openings have a door: how wide they are is up to Double doors, None included
  const widths = (d) => JSON.stringify(d.connections.map((c) => c.openings.map((o) => [o.x, o.y, o.d, o.double || 0])));
  for (const dd of DM.DOUBLE_DOORS) {
    const make = (hallDoors, more = {}) => DM.generateDungeon({ ...DM.formDefaults(), hallDoors, doubleDoors: dd, seed: 'dd-arch', ...more });
    const open = make('none');
    const wide = check(open, `archways ${dd}`);
    if (dd === 'none' ? wide !== 0 : dd !== 'less' && wide === 0) fail('double doors', `Hallway doors None with Double doors ${dd} made ${wide} wide archways`);
    if (open.connections.some((c) => c.type === 'hall' && c.openings.some((o) => o.style !== 'open'))) fail('double doors', 'Hallway doors None made a door');
    for (const hd of ['less', 'more', 'all']) if (widths(make(hd)) !== widths(open)) fail('double doors', `Hallway doors ${hd} changed how wide the openings are`);
    // a link from before version 7 keeps its archways 1 square wide, also when shared again
    const old = DM.decodeShare(`#v=6&doors=none&dbl=${dd}&seed=dd-arch`).form;
    const was = DM.generateDungeon({ ...DM.formDefaults(), ...old });
    if (check(was, `old link ${dd}`) !== 0) fail('double doors', 'a version 6 link built wide archways');
    const again = DM.generateDungeon({ ...DM.formDefaults(), ...DM.decodeShare(DM.encodeShare({ params: was.params })).form });
    if (widths(again) !== widths(was)) fail('double doors', 'a version 6 link shared again built other openings');
  }
  // links: one from before version 4 has none, a new one names the setting only when it is not Less
  if (DM.decodeShare('#v=3&rooms=9&seed=s').form.doubleDoors !== 'none') fail('double doors', 'a version 3 link should build no double doors');
  if ('doubleDoors' in DM.decodeShare('#v=4&rooms=9&seed=s').form) fail('double doors', 'a version 4 link that leaves out Double doors should take the usual');
  if (DM.decodeShare('#v=4&rooms=9&dbl=more&seed=s').form.doubleDoors !== 'more') fail('double doors', 'dbl=more was not read');
  if (DM.decodeShare('#v=3&rooms=9&dbl=all&seed=s').form.doubleDoors !== 'all') fail('double doors', 'a link that names Double doors keeps it');
  if (/dbl=/.test(DM.encodeShare({ params: base.params }).replace('dbl=none', ''))) fail('double doors', 'odd dbl in a link');
  if (!DM.encodeShare({ params: base.params }).includes('dbl=none')) fail('double doors', 'a link with Double doors None should say so');
  if (DM.encodeShare({ params: DM.generateDungeon({ ...DM.formDefaults(), seed: 'x' }).params }).includes('dbl=')) fail('double doors', 'the usual Less should be left out of a link');
  if (DM.validateParams({ ...DM.formDefaults(), doubleDoors: 'lots' }).ok) fail('double doors', 'a made-up Double doors setting was accepted');
  // Edit mode: a door click on either half finds the double door, and one that no longer fits goes back to a single door
  const d = DM.generateDungeon({ ...DM.formDefaults(), hallDoors: 'all', doubleDoors: 'all', seed: 'dd-edit' });
  const o = d.connections.flatMap((c) => c.openings).find((x) => x.double);
  const leaf = DM.doubleLeaf(o);
  if (DM.openingOnWall(d, leaf.x, leaf.y, o.d) !== o) fail('double doors', 'the second door of a double door is not found by Edit mode');
  if (DM.planDoor(d, leaf.x, leaf.y, o.d).ok) fail('double doors', 'Edit mode would put a second door on top of a double door');
  const r = d.rooms.find((x) => x.id === o.room);
  r.cells = r.cells.filter(([x, y]) => !(x === leaf.x && y === leaf.y));
  DM.tidyDoubleDoors(d);
  if (o.double) fail('double doors', 'a double door whose second door no longer joins the room stayed double');
  console.log(`  12 dungeons each, doors that are double: ${JSON.stringify(counts)}`);
}

console.log('Treasure');
{
  const bad = (msg) => fail('treasure', msg);
  // a stand-in for the Loot Generator (the real one is used too, when its folder is beside this one)
  const stub = {
    RARITY_LABEL: { rare: 'Rare' }, lineText: (v) => v.name, lineGp: (v) => v.total, ddbUrl: () => null,
    roll: (o) => ({ mode: o.mode, title: `${o.mode} ${o.cr}`, total: 5, money: [{ amount: 5, unit: 'gp' }], valuables: [], items: [], link: `#s=${o.seed}` }),
  };
  let L = stub;
  try {
    L = require('../../Loot-Generator/loot.js');
  } catch (err) {
    console.log('  (no Loot-Generator folder beside this one: a stand-in is used)');
  }

  // settings: each kind keeps only what it uses, codes come back as they were, and nonsense takes the starting values
  const full = { mode: 'items', cr: 9, level: 12, theme: 'relics', count: 4, items: 3, rarity: 'very-rare', multiplier: 1.5, average: true, hoarder: true, coinsOnly: true };
  const codes = { items: 'm.l12.q3.trelics.rvery-rare', hoard: 'h.c9.l12.trelics.x150.a.d.o', individual: 'i.c9.n4.x150.a' };
  for (const [mode, code] of Object.entries(codes)) {
    if (DM.treasureOptionsCode({ ...full, mode }) !== code) bad(`the code of ${mode} is ${DM.treasureOptionsCode({ ...full, mode })}, not ${code}`);
    if (DM.treasureOptionsCode(DM.parseTreasureOptions(code)) !== code) bad(`${code} does not come back as it was`);
  }
  for (const junk of ['', 'z', 'h.c999.lx.x-5.t<b>', 'q..,.']) {
    const o = DM.parseTreasureOptions(junk);
    if (!(o.cr <= 30 && o.level >= 1 && o.multiplier > 0 && /^[a-z-]+$/.test(o.theme))) bad(`${junk} gives ${JSON.stringify(o)}`);
  }
  if (DM.cleanTreasureOptions({ cr: '' }).cr !== 3 || DM.cleanTreasureOptions({ count: 500 }).count !== 100) bad('a number out of range or missing is not put right');

  const inRoom = (d) => DM.treasureList(d).every(({ room, spot }) => room.cells.some(([x, y]) => x === spot.x && y === spot.y));
  const built = () => DM.generateDungeon({ roomCount: 8, avgRoomSize: 30, sizeVariance: 30, entrances: 1, connectionType: 'hall', connectionRandomness: 14, seed: 'treasure', levels: 2 });
  const d = built();
  const plain = DM.editState(d);
  const f2 = DM.floorView(d, 2);
  const free = (f, r) => r.cells.find(([x, y]) => !DM.treasureProblem(f, x, y));
  const room = f2.rooms[2];
  const [x, y] = free(f2, room);
  if (DM.addTreasure(f2, -5, -5, {}).ok) bad('treasure went outside the rooms');
  const st = f2.stairs[0];
  if (DM.addTreasure(f2, st.x, st.y, {}).ok) bad('treasure went on stairs');
  const spot = DM.addTreasure(f2, x, y, { mode: 'hoard', cr: 5, level: 5 }, 'abc123').spot;
  if (DM.addTreasure(f2, x, y, {}).ok) bad('two spots went on one square');
  if (!DM.treasurePending(spot)) bad('a spot that was never rolled should be waiting');
  if (DM.applyTreasureSpots(L, d) !== 1 || spot.seed !== 'abc123' || !spot.loot.list.length) bad('a waiting spot is not rolled from its own seed');
  if (L !== stub) {
    const same = L.roll({ mode: 'hoard', cr: 5, level: 5, seed: 'abc123' });
    if (same.total !== spot.loot.total || !spot.loot.link.endsWith(same.link)) bad('a spot is not the roll its link opens in the Loot Generator');
    for (const mode of ['individual', 'items']) if (!L.roll({ ...full, mode, seed: 'q' }).total) bad(`the Loot Generator gives nothing for ${mode}`);
  }
  spot.options = DM.cleanTreasureOptions({ ...spot.options, cr: 9 });
  if (!DM.treasurePending(spot)) bad('changed settings are not shown as waiting');
  DM.rollTreasureSpot(L, spot, 'xyz789');
  if (DM.treasurePending(spot) || spot.seed !== 'xyz789') bad('Roll does not use the settings and new dice');

  // edits: treasure is one, goes with its room, and is kept by a join
  if (DM.editState(d) === plain) bad('placing treasure should count as an edit');
  if (DM.withoutTreasure(DM.editState(d)) !== plain) bad('withoutTreasure leaves something behind');
  if (DM.withoutTreasure(DM.editState(d)).split('||').length !== DM.editState(d).split('||').length) bad('treasure breaks the levels apart in the edit text');
  const first = DM.addTreasure(DM.floorView(d, 1), ...free(d, d.rooms[0]), {}, 'first1').spot;
  const before = [first.x, first.y];
  const grown = DM.addRoom(DM.floorView(d, 2), [-6, -4], [-3, -2]); // (the map grows up and left: every level moves)
  if (!grown.ok || first.x !== before[0] + grown.dx || first.y !== before[1] + grown.dy || !inRoom(d)) bad('treasure does not move with the map');
  const loose = grown.room;
  DM.addTreasure(DM.floorView(d, 2), loose.cells[0][0], loose.cells[0][1], {}, 'loose1');
  if (!DM.moveRoom(DM.floorView(d, 2), loose.id, -2, 0).ok || !inRoom(d)) bad('treasure does not move with its room');
  const a = DM.generateDungeon({ roomCount: 2, avgRoomSize: 20, sizeVariance: 0, entrances: 1, connectionType: 'hall', connectionRandomness: 0, seed: 'join' });
  for (const r of a.rooms) DM.addTreasure(a, ...free(a, r), {}, `r${r.id}`);
  const xs = a.rooms.flatMap((r) => r.cells.map((c) => c[0]));
  const ys = a.rooms.flatMap((r) => r.cells.map((c) => c[1]));
  const joined = DM.expandRoom(a, 0, [Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]);
  if (!joined.ok || joined.losses.some((l) => /treasure/.test(l)) || DM.treasureList(a).length !== 2 || !inRoom(a)) bad('a join does not keep the treasure of both rooms');

  // moving and removing
  const e = built();
  const f = DM.floorView(e, 1);
  const from = free(f, f.rooms[0]);
  DM.addTreasure(f, ...from, {}, 'mv');
  const to = free(f, f.rooms[1]);
  if (!DM.moveTreasure(f, ...from, ...to).ok || f.rooms[0].treasure || f.rooms[1].treasure.length !== 1) bad('treasure does not move to another room');
  if (!DM.stairProblem(f, 1, ...to).reason) bad('stairs could go on treasure');
  // links: the spots come back, on every level; ones in changed rooms are left out, and nonsense is ignored
  const g = DM.floorView(e, 2);
  DM.addTreasure(g, ...free(g, g.rooms[3]), full, 'lvl2');
  const link = (dun) => DM.treasureForLink(dun, DM.generateDungeon({ ...dun.params }));
  const l1 = link(e);
  if (l1.left !== 0 || l1.spots.length !== 2) bad(`a link would leave out ${l1.left} spots of an unedited dungeon`);
  const text = DM.encodeShare({ params: e.params, treasure: l1.spots });
  const opened = built();
  if (DM.placeTreasure(opened, DM.decodeShare(text).treasure) !== 2 || DM.editState(opened) !== DM.editState(e)) bad('treasure does not come back from a link');
  if (DM.decodeShare('v=8&seed=1').treasure.length || DM.decodeShare('seed=1&trs=1-2~h,<b>,1-1-1~h~%3Cb%3E').treasure.length) bad('nonsense in a link gives treasure');
  if (DM.placeTreasure(built(), [{ level: 9, x: 0, y: 0, code: 'h', seed: 'a' }, { level: 1, x: 999, y: 0, code: 'h', seed: 'a' }]) !== 0) bad('a spot off the map was placed');
  DM.moveRoom(DM.floorView(e, 1), 1, 0, 0);
  e.rooms[1].cells = e.rooms[1].cells.slice(1);
  if (link(e).left !== 1) bad('a spot in a changed room should be left out of a link');
  if (DM.removeTreasure(g, 0, -1).ok || !DM.removeTreasure(f, ...to).ok || f.rooms[1].treasure) bad('treasure is not removed');
  // the note
  DM.applyTreasureSpots(L, opened);
  if ((DM.treasureMarkdown(opened).match(/^## Room /gm) || []).length !== 2) bad('the note does not list the rooms with treasure');

  // secrets, and secret treasure
  if (DM.SEARCH_SKILLS.map((s) => s[1]).join() !== 'Perception,Insight,Medicine,Survival' || DM.SEARCH_SKILLS.length + DM.OTHER_SKILLS.length !== 18) bad('the skills are not the four of the Search action and then the other fourteen');
  if (DM.OTHER_SKILLS.map((s) => s[1]).join() !== DM.OTHER_SKILLS.map((s) => s[1]).sort().join()) bad('the other skills are not in order');
  if (DM.checkText({ skill: 'arcana', dc: 99 }) !== 'Arcana (INT) DC 30' || DM.checkText({ skill: '<b>', dc: '' }) !== 'Perception (WIS) DC 15') bad('a skill check is not put right');
  {
    const s = built();
    const bare = DM.editState(s);
    const f1 = DM.floorView(s, 1);
    const f2 = DM.floorView(s, 2);
    const words = `A lever, 5% loose & "stiff"~#1|\n$3.4~h||${'\ud83d\udd11'}, \u00e9`;
    const at = free(f1, f1.rooms[2]);
    const sec = DM.addSecret(f1, ...at, { check: { skill: 'investigation', dc: 17 }, text: words });
    if (!sec.ok || DM.addTreasure(f1, ...at, {}).ok || DM.addSecret(f1, ...at).ok) bad('a secret does not hold its square');
    DM.addTreasure(f2, ...free(f2, f2.rooms[1]), full, 'hid', { skill: 'survival', dc: 12 });
    if (DM.applyTreasureSpots(L, s) !== 1 || sec.spot.loot || DM.treasurePending(sec.spot)) bad('a secret was rolled as treasure');
    if (DM.withoutTreasure(DM.editState(s)) !== bare) bad('the text of a secret gets into the rest of the edit text');
    const was = DM.editState(s);
    sec.spot.text += '!';
    if (DM.editState(s) === was) bad('changing the text of a secret should count as an edit');
    const again = built();
    const n = DM.placeTreasure(again, DM.decodeShare(DM.encodeShare({ params: s.params, treasure: link(s).spots })).treasure);
    if (n !== 2 || DM.editState(again) !== DM.editState(s)) bad('secrets do not come back from a link as they were');
    const note = DM.treasureMarkdown(s);
    if (!note.includes('Secret: Investigation (INT) DC 17') || !note.includes('A lever') || !note.includes('Secret: Survival (WIS) DC 12')) bad('the note leaves out a secret or a skill check');
    if (DM.cleanSecretText('x'.repeat(1999) + '\ud83d\udd11').length !== 1999) bad('a cut character is left at the end of a long text');
    if (DM.decodeShare('seed=1&sec=1-1-1~perception~x&sec=zzz').treasure.length) bad('nonsense in a link gives a secret');
  }
  // the player version gives nothing away, on any level, and leaves the dungeon alone
  {
    const p = built();
    const v1 = DM.floorView(p, 1);
    const v2 = DM.floorView(p, 2);
    DM.addSecret(v1, ...free(v1, v1.rooms[2]), { text: 'hush' });
    DM.addTreasure(v2, ...free(v2, v2.rooms[1]), full, 'hid', { skill: 'survival', dc: 12 });
    DM.applyTreasureSpots(L, p);
    p.encounters = { settings: {} };
    p.rooms[0].encounter = { code: 'boo' };
    p.floors[0].rooms[0].encounter = { code: 'boo' };
    const doors = [p, p.floors[0]].map((f) => f.connections.flatMap((c) => c.openings));
    doors[0][0].style = 'secret';
    doors[1][0].style = 'secret';
    doors[1][1].style = 'locked';
    const was = JSON.stringify(p);
    const out = DM.playerVersion(p);
    const text = JSON.stringify(out);
    if (/"treasure"|encounter|secret|locked|hush|survival|"seed"|"label":\d|"name"|"params"|"stats"/.test(text)) bad('the player version gives something away');
    if (JSON.stringify(p) !== was) bad('making the player version changed the dungeon');
    if (DM.secretDoors(p) !== 2 || DM.secretDoors(out) !== 0) bad('secret doors are not counted on every level');
    if (/seed/i.test(DM.exportCaption(out))) bad('the caption of the player version names the seed');

    // rooms behind secret doors. Nick's dungeon (2026-12-30): a secret door south of room 1 hides rooms 2, 3 and 5 and their hallway
    const nicks = () => DM.generateDungeon({ ...DM.formDefaults(), ...DM.decodeShare('v=8&rooms=5&size=40&minw=4&minl=4&rand=0&shapes=rect,L,chamfer&halls=short,spine&doors=none&dbl=all&layout=long&seed=468510751').form });
    const n = nicks();
    const whole = DM.playerVersion(n);
    if (DM.hiddenRooms(n) !== 0 || whole.rooms.length !== n.rooms.length || whole.halls.length !== n.halls.length || whole.width !== n.width || whole.height !== n.height) bad('with no secret door the players should get every room');
    const spine = n.connections.find((c) => c.openings.length > 2);
    const first = n.entrances[0].room;
    const door = spine.openings.find((o) => o.room === first);
    door.style = 'secret';
    const cut = DM.playerVersion(n);
    if (DM.hiddenRooms(n) !== spine.rooms.length - 1 || cut.rooms.length !== n.rooms.length - spine.rooms.length + 1) bad('rooms behind a secret door are still on the player version');
    if (cut.halls.length !== n.halls.length - 1 || cut.height >= n.height) bad('the hallway behind a secret door, or the room it took, is still on the player version');
    if (cut.connections.some((c) => c.rooms.some((id) => !cut.rooms[id]) || c.openings.some((o) => !cut.rooms[o.room]))) bad('the player version names a room it does not have');
    door.style = 'locked';
    if (DM.hiddenRooms(n) !== 0) bad('a locked door should not hide the rooms behind it');
    // a second way in that is not secret: the rooms stay, and the secret door does not
    door.style = 'secret';
    n.entrances.push({ ...n.entrances[0], id: 1, label: 'E2', room: spine.openings.find((o) => o !== door).room });
    const far = n.rooms.find((r) => r.id === n.entrances[1].room);
    [n.entrances[1].x, n.entrances[1].y] = far.cells[0];
    if (DM.hiddenRooms(n) !== 0 || DM.playerVersion(n).connections.flatMap((c) => c.openings).length !== n.connections.flatMap((c) => c.openings).length - 1) bad('rooms with another way in should stay');

    // levels: every secret door round the stairs hides the level below; the stairs are lettered without a gap
    for (let i = 0; i < 12; i++) {
      const m = DM.generateDungeon({ ...DM.formDefaults(), roomCount: 7, levels: 3, levelStairs: 2, seed: `pl${i}` });
      const all = DM.playerVersion(m);
      if (DM.hiddenRooms(m) !== 0 || all.levels !== 3 || all.stairs.length !== m.stairs.length || all.width !== m.width) bad(`seed pl${i}: levels with no secret doors lose something`);
      for (const f of [m, ...m.floors]) for (const c of f.connections) for (const o of c.openings) o.style = 'secret';
      const few = DM.playerVersion(m);
      const count = [few, ...(few.floors || [])].reduce((k, f) => k + f.rooms.length, 0);
      if (count !== [m, ...m.floors].reduce((k, f) => k + f.rooms.length, 0) - DM.hiddenRooms(m) || count === 0) bad(`seed pl${i}: rooms are not counted right`);
      if ((few.stairs || []).some((st, k) => st.letter !== DM.stairLetter(k))) bad(`seed pl${i}: a gap in the stairs' letters`);
      if ([few, ...(few.floors || [])].some((f) => f.rooms.some((r) => r.cells.some(([x, y]) => x < 0 || y < 0 || x >= few.width || y >= few.height)))) bad(`seed pl${i}: a room is off the map`);
    }
  }
  console.log('  settings, placing, moving with rooms and map, joins, links, note, player version');
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
