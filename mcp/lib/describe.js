'use strict';
/*
 * A dungeon in words: what Claude reads to write the content for it. Every room is called by the number
 * printed on the map (its `label`, not its index in the data), so what Claude writes matches the picture.
 *
 * Each door carries a reference like "(12,7) east": the square of a room and the side of it the door is
 * on. That is how edit_dungeon is told which door to change.
 */
const { load } = require('./dm');

const SIDES = ['north', 'east', 'south', 'west'];
const SIDE_LETTERS = ['N', 'E', 'S', 'W'];

const SHAPES = {
  rect: 'rectangular',
  chamfer: 'rectangular with cut corners',
  L: 'L-shaped',
  T: 'T-shaped',
  U: 'U-shaped',
  H: 'H-shaped',
  Z: 'Z-shaped',
  plus: 'plus-shaped (a cross)',
  irregular: 'irregularly shaped',
};

const STYLES = {
  door: 'door',
  locked: 'locked door',
  secret: 'secret door',
  open: 'open archway (no door)',
};

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (items) => (items.length <= 2 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** "(12,7) east": the east side of square (12,7). */
const ref = (x, y, d) => `(${x},${y}) ${SIDES[d]}`;

/** Where on the map a room sits, in the words of a compass: "north-west", "centre", ... */
function whereOnMap(d, room) {
  const cx = (room.bbox.x + room.bbox.w / 2) / d.width;
  const cy = (room.bbox.y + room.bbox.h / 2) / d.height;
  const row = cy < 1 / 3 ? 'north' : cy > 2 / 3 ? 'south' : '';
  const col = cx < 1 / 3 ? 'west' : cx > 2 / 3 ? 'east' : '';
  return row && col ? `${row}-${col}` : row || col || 'centre';
}

/**
 * @param {object} d  a dungeon (DM.generateDungeon's result)
 * @param {object} [about]
 * @param {string} [about.id]       how the tools refer to it
 * @param {boolean} [about.edited]  has it been changed by hand since it was made or opened here?
 * @returns {string}
 */
// one line saying what kind of building a building-mode dungeon is
function buildingLine(b, levels = 1) {
  const fp = { rect: 'a rectangular footprint', courtyard: 'a footprint round an open courtyard' }[b.footprint];
  const how = b.footprint === 'courtyard' && b.circulation === 'hall' ? 'rooms opening onto the courtyard'
    : b.footprint === 'courtyard' && b.circulation === 'mix' ? 'rooms off a cloister and the courtyard'
    : { corridor: 'rooms off corridors', hall: 'rooms opening off a great hall', rooms: 'rooms opening into one another', mix: 'a corridor leading to a great hall' }[b.circulation];
  // round a courtyard, the courtyard itself is the hub, and the cloister (if any) takes the corridors' place
  const court = b.footprint !== 'courtyard' ? ''
    : b.circulation === 'corridor' ? ' (a cloister runs round the courtyard)'
    : b.circulation === 'mix' ? ' (a cloister runs round three sides of the courtyard; the rooms on the south side open straight onto it)'
    : '';
  const stack = levels > 1 ? ` Every level has the same outline${b.footprint === 'courtyard' ? '; only level 1 has the open courtyard, and below it that space is a hall' : ''}.` : '';
  return `A building: ${fp}, ${how}${court}. Rooms share walls; any gaps inside are solid stone.${stack}`;
}

function describeDungeon(d, { id, edited, part = false } = {}) {
  const dm = load();
  if (!part && dm.levelCount(d) > 1) return describeLevels(d, { id, edited });
  const { OPP } = dm.DIRS;
  const ft = d.cellSizeFt;
  const byId = new Map(d.rooms.map((r) => [r.id, r]));
  // what is printed on a room: its number, with its level in front on a dungeon of several levels ("2-5")
  const num = (roomId) => dm.roomTag(byId.get(roomId));
  const hallName = (hallId) => `H${hallId + 1}`;
  const hallRooms = (hallId) => list(d.halls[hallId].rooms.map((r) => byId.get(r)).sort((a, b) => a.label - b.label).map((r) => dm.roomTag(r)));

  // every door of every room: { wall (this room's own wall), x, y, d (where the door is, for edit_dungeon), style, to }
  const exits = new Map(d.rooms.map((r) => [r.id, []]));
  for (const c of d.connections) {
    for (const o of c.openings) {
      if (c.type === 'hall') {
        exits.get(o.room).push({ wall: o.d, x: o.x, y: o.y, d: o.d, style: o.style, to: `hallway ${hallName(c.hall)}`, hall: c.hall, double: !!o.double });
      } else {
        const other = c.rooms.find((r) => r !== o.room);
        exits.get(o.room).push({ wall: o.d, x: o.x, y: o.y, d: o.d, style: o.style, to: `room ${num(other)}` });
        exits.get(other).push({ wall: OPP[o.d], x: o.x, y: o.y, d: o.d, style: o.style, to: `room ${num(o.room)}` });
      }
    }
  }

  const lines = [];
  if (!part) {
    const title = `${id ? `Dungeon ${id}` : 'Dungeon'}${dm.cleanName(d.name) ? `, "${dm.cleanName(d.name)}"` : ''}`;
    lines.push(`${title} (seed ${d.seed}${edited ? ', edited by hand in this session' : ''}): ${count(d.rooms.length, 'room')}, ${count(d.halls.length, 'hallway')}, ${d.width}×${d.height} squares (${d.width * ft}×${d.height * ft} ft).`);
    lines.push(`One square is ${ft} ft. North is up. Rooms are numbered as on the map. Squares are written (x,y), counted from the top left corner (0,0): x grows to the east, y to the south.`);
    lines.push('A door written like "(12,7) east" is on the east side of square (12,7); edit_dungeon takes that square and side to change it.');
    if (d.building) lines.push(buildingLine(d.building));
    if (encountersOn(d)) lines.push(encounterSummary(d));
    for (const w of d.warnings) lines.push(`Note: ${w}`);
  }

  lines.push('', 'ENTRANCES (ways in from outside)');
  for (const e of d.entrances) {
    if (e.kind === 'stairs') lines.push(`- ${e.label}: stairs inside room ${num(e.room)}, at (${e.x},${e.y}), climbing toward its ${SIDES[e.d]} wall`);
    else lines.push(`- ${e.label}: a door in the ${SIDES[e.d]} wall of room ${num(e.room)}, at (${e.x},${e.y})`);
  }
  if (d.entrances.length === 0) lines.push('- none');

  lines.push('', 'ROOMS');
  for (const r of [...d.rooms].sort((a, b) => a.label - b.label)) {
    const shape = (r.role === 'courtyard' ? 'the open courtyard, ' : r.role === 'hall' ? 'the great hall, ' : '') + (SHAPES[r.kind] || r.kind);
    lines.push(`Room ${dm.roomTag(r)}${r.name ? ` (${r.name})` : ''}: ${shape}, ${r.bbox.w * ft}×${r.bbox.h * ft} ft overall (${r.bbox.w}×${r.bbox.h} squares), ${count(r.area, 'square')} of floor (${r.area * ft * ft} sq ft), in the ${whereOnMap(d, r)} of the map.`);
    for (const e of d.entrances.filter((x) => x.room === r.id)) lines.push(`  - entrance ${e.label} (${e.kind === 'stairs' ? 'stairs' : `door in its ${SIDES[e.d]} wall`})`);
    const mine = exits.get(r.id).sort((a, b) => a.wall - b.wall || a.y - b.y || a.x - b.x);
    for (const x of mine) {
      const also = x.hall === undefined ? '' : ` (which also reaches ${hallRoomsExcept(d, x.hall, r.id, num)})`;
      const style = STYLES[x.style] || x.style;
      lines.push(`  - ${SIDES[x.wall]} wall: ${x.double ? `double ${style.replace('open archway (no door)', 'open archway, two squares wide (no doors)')}` : style} to ${x.to}${also}  [${ref(x.x, x.y, x.d)}]`);
    }
    if (mine.length === 0) lines.push('  - no doors (this room cannot be reached)');
    if (r.encounter) lines.push(...encounterLines(r.encounter));
    else if (encountersOn(d)) lines.push('  - encounter: none (' + (((d._model || d).encounters.removed || []).includes(dm.encounterRoomKey(r)) ? 'removed by hand' : 'the encounter check came up empty') + ')');
    for (const s of r.treasure || []) {
      lines.push(`  - ${dm.isSecretSpot(s) ? 'secret' : s.check ? `secret treasure (found with ${dm.checkText(s.check)})` : 'treasure'} at (${s.x},${s.y}): ${dm.treasureLine(s)}${s.text ? `: ${s.text.replace(/\s+/g, ' ').trim()}` : ''}${s.loot && s.loot.list.length ? `: ${s.loot.list.map((l) => l.text).join('; ')}` : ''}`);
    }
  }

  lines.push('', 'HALLWAYS');
  for (const h of d.halls) {
    const serves = h.rooms.length === 0 ? 'joins no rooms (a loose piece of passage)' : h.rooms.length === 1 ? `a dead end off room ${hallRooms(h.id)}` : `joins rooms ${hallRooms(h.id)}`;
    lines.push(`${hallName(h.id)}: ${count(h.cells.length, 'square')} (${h.cells.length * ft} ft of passage), ${serves}.`);
  }
  if (d.halls.length === 0) lines.push('none: rooms open straight into each other');
  return lines.join('\n');
}

/** The rooms a hallway reaches other than `roomId`, as "rooms 4 and 5". */
function hallRoomsExcept(d, hallId, roomId, num) {
  const label = (r) => d.rooms[r].label;
  const others = d.halls[hallId].rooms.filter((r) => r !== roomId).sort((a, b) => label(a) - label(b));
  if (others.length === 0) return 'no other room';
  return `${others.length === 1 ? 'room' : 'rooms'} ${list(others.map((r) => String(num(r))))}`;
}

/**
 * A dungeon of several levels: what they have in common, the stairs, then each level as a dungeon of its own (see
 * describeDungeon). Rooms are named by level and number, "2-5" being room 5 of level 2, as on the map.
 */
function describeLevels(d, { id, edited } = {}) {
  const dm = load();
  const n = dm.levelCount(d);
  const ft = d.cellSizeFt;
  const rooms = dm.allRooms(d);
  const tag = (level, roomId) => dm.roomTag(dm.floorView(d, level).rooms[roomId]);
  const lines = [];
  const title = `${id ? `Dungeon ${id}` : 'Dungeon'}${dm.cleanName(d.name) ? `, "${dm.cleanName(d.name)}"` : ''}`;
  // the levels start with the same number of rooms, but rooms added or deleted by hand make them differ
  const perLevel = [];
  for (let level = 1; level <= n; level++) perLevel.push(dm.floorView(d, level).rooms.length);
  const sameCount = perLevel.every((c) => c === perLevel[0]);
  const roomsText = sameCount
    ? `${count(n, 'level')} of ${count(perLevel[0], 'room')} each (${count(rooms.length, 'room')} in all)`
    : `${count(n, 'level')} (${perLevel.map((c, i) => `${count(c, 'room')} on level ${i + 1}`).join(', ')}; ${count(rooms.length, 'room')} in all)`;
  lines.push(`${title} (seed ${d.seed}${edited ? ', edited by hand in this session' : ''}): ${roomsText}, ${d.width}×${d.height} squares (${d.width * ft}×${d.height * ft} ft) on every level.`);
  lines.push(`One square is ${ft} ft. North is up. Squares are written (x,y), counted from the top left corner (0,0): x grows to the east, y to the south. Every level has the same size of map, and a square (x,y) is the same place on every level.`);
  lines.push('Level 1 is the top, with the entrances from outside; stairs lead down to level 2, and so on. Rooms are numbered by level and number as on the map: "2-5" is room 5 of level 2.');
  if (d.building) lines.push(buildingLine(d.building, n));
  if (encountersOn(d)) lines.push(encounterSummary(d));
  lines.push('edit_dungeon changes one level at a time: give the "level" of each edit. The doors and hallways of a level are written as (x,y) squares of the shared map, and if a hallway makes the map bigger every level and every stair moves with it.');
  for (const w of d.warnings) lines.push(`Note: ${w}`);

  lines.push('', 'STAIRS (each is one square, in a room, at the same (x,y) on the two levels it joins)');
  for (const s of d.stairs) {
    lines.push(`- ${s.letter}: at (${s.x},${s.y}), room ${tag(s.upper, s.upperRoom)} on level ${s.upper} (down) to room ${tag(s.lower, s.lowerRoom)} on level ${s.lower} (up)`);
  }
  if (d.stairs.length === 0) lines.push('- none');

  for (let level = 1; level <= n; level++) {
    const floor = dm.floorView(d, level);
    lines.push('', `==== LEVEL ${level} of ${n} ====`);
    const here = dm.floorStairs(d, level);
    for (const s of here) {
      const room = floor.rooms[s.room];
      lines.push(`Stair ${s.letter} (${s.dir === 'down' ? 'down to' : 'up to'} level ${s.to}): in room ${dm.roomTag(room)}, at (${s.x},${s.y})`);
    }
    lines.push(describeDungeon(floor, { part: true }));
  }
  return lines.join('\n');
}

/** Does the dungeon (or the dungeon a floor belongs to) have encounters switched on? */
const encountersOn = (d) => !!(d._model || d).encounters;

/** The line about the encounters at the top: their settings and how many rooms have one. */
function encounterSummary(d) {
  const dm = load();
  const root = d._model || d;
  const s = root.encounters.settings;
  const list = dm.encounterList(root);
  const chance = dm.ENCOUNTER_CHANCES.find((c) => c.id === s.chance);
  return `Encounters (the Encounter Roller): a party of ${s.party.length} (levels ${s.party.join(', ')}), ${s.difficulty}, ${chance ? chance.odds : s.chance} chance a room has something, ${s.zone !== 'neutral' ? `zone ${s.zone}${s.zone === 'bandits' ? ` (${s.gang})` : ''}, ` : ''}table ${s.table}${s.env ? `, ${s.env}` : ''}${s.books ? ', its own choice of source books' : ''}${dm.encounterTypesInUse(s).length ? `, only ${s.types.join(' and ')} creatures` : ''}. ` +
    `${list.rooms.length} of ${dm.allRooms(root).length} rooms have something: ${list.fights} fights and ${list.loot} finds of loot, ${list.xp} XP in all. Each is listed under its room; roll_encounters changes them.`;
}

/** A room's encounter, as lines under the room. */
function encounterLines(e) {
  if (e.loot) return [`  - encounter: loot, ${e.loot.name}. ${e.loot.text} ${e.loot.use}  [roller seed ${e.code}]`];
  const lines = [`  - encounter: ${e.type}, ${e.ok ? e.theme : 'nothing in the roster fits the budget'}. ${e.text || ''}${e.faction ? ` (${e.faction})` : ''}`.trimEnd()];
  for (const c of e.creatures || []) lines.push(`    - ${c.count}× ${c.name} (CR ${c.cr}, ${c.xp} XP each, ${c.source})${c.url ? ` ${c.url}` : ''}`);
  lines.push(`    - ${e.xp} XP, ${e.difficulty}${e.spot ? `; ${e.spot.name}: ${e.spot.effect}` : ''}  [roller seed ${e.code}]`);
  return lines;
}

module.exports = { describeDungeon, ref, SIDES, SIDE_LETTERS, STYLES };
