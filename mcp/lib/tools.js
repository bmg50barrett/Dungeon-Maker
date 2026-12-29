'use strict';
/*
 * The tools Claude can call. Each is { name, description, inputSchema, annotations, run(args) }, and run
 * returns { text, png? }: words, and optionally a picture (a PNG Buffer). server.js turns that into MCP
 * messages; nothing here knows about the protocol, so the tools can be tried directly.
 */
const { load, renderPng, loadRoller } = require('./dm');
const { describeDungeon, SIDES, STYLES } = require('./describe');
const { Store } = require('./store');
const { ToolError } = require('./errors');
/** What the app starts with (see index.html), so a call with no settings gives the dungeon the page would. */
const APP_DEFAULTS = {
  roomCount: 12,
  avgRoomSize: 30,
  minRoomWidth: 3,
  minRoomLength: 3,
  sizeVariance: 30,
  spacing: 'compact',
  layout: 'random',
  roomShapes: ['rect', 'chamfer'],
  connectionType: 'hall',
  connectionRandomness: 14,
  hallTypes: ['short', 'spine', 'branching'],
  hallDoors: 'all',
  hallWidth: 2,
  levels: 1,
  levelStairs: 1,
  entrances: 1,
  edgeEntrancesOnly: true,
};

const MAX_EDITS = 50;
const MAX_NAME = 60; // longest room name, in characters
const MAX_POINTS = 200;
const MAX_STROKE = 5000; // squares one hallway stroke may cover, as in the page

// ---- the shapes of what Claude may send ------------------------------------------------------------

const int = (minimum, maximum, description) => ({ type: 'integer', minimum, maximum, description });

const SETTINGS = {
  roomCount: int(1, 99, 'How many rooms (default 12).'),
  avgRoomSize: int(1, 999, 'Average room size in squares of floor; one square is 5 ft by 5 ft, so 30 is about 750 sq ft (default 30).'),
  minRoomWidth: int(1, 30, 'Least a room measures across the map (east-west), in squares (default 3; 1 means no minimum).'),
  minRoomLength: int(1, 30, 'Least a room measures up and down the map (north-south), in squares (default 3; 1 means no minimum).'),
  sizeVariance: int(0, 100, 'How much room sizes vary, as a percentage of the average (default 30).'),
  spacing: { type: 'string', enum: ['compact', 'normal', 'spaced'], description: 'How far apart rooms are: compact (rooms may touch; default), normal or spaced.' },
  layout: { type: 'string', enum: ['random', 'cathedral', 'ring', 'spiral', 'gauntlet', 'radial', 'mainst', 'square', 'long', 'wide'], description: 'The overall shape the dungeon leans towards: random (default, no shape), cathedral (a long nave crossed by a transept), ring (rooms circling an empty middle, closed into a loop), spiral (rooms winding outward from the first room to a tip; the first two entrances are at the two ends where they can be on the outside), gauntlet (one chain of rooms, each joined only to the next, snaking back and forth: no spines or loops; with Branching on, a hallway can fork to a single dead-end side room while the chain goes on), radial (the biggest room in the middle, every hallway running out from it like the spokes of a wheel and the other rooms along them; all hallways, no doorways between rooms unless hallways are switched off), mainst (Main St.: one very long straight hallway, up and down the map, with the rooms along its sides and on branches off it; all hallways), square, long (taller than wide) or wide (wider than tall).' },
  roomShapes: {
    type: 'array',
    items: { type: 'string', enum: ['rect', 'chamfer', 'L', 'T', 'U', 'H', 'Z', 'plus'] },
    description: 'Room shapes that may be used (default ["rect","chamfer"]): rect, chamfer (cut corners), L, T, U, H, Z, plus.',
  },
  connectionType: { type: 'string', enum: ['hall', 'door'], description: '"hall": rooms are joined by hallways (default). "door": rooms are joined by doorways straight through shared walls.' },
  connectionRandomness: int(0, 100, 'Percent of connections that use the other type from connectionType (default 14, about 1 in 7).'),
  hallTypes: {
    type: 'array',
    items: { type: 'string', enum: ['short', 'spine', 'curly', 'branching'] },
    description: 'Hallway types that may be built (default ["short","spine","branching"]): short (Short Straight on the page: a straight passage shorter than a spine), spine (Long Straight on the page: a long straight passage with rooms along it), curly (winding), branching (hallways fork, and rooms hang off any hallway). At least one of short, spine or curly is needed if hallways are built.',
  },
  hallDoors: { type: 'string', enum: ['none', 'less', 'more', 'all'], description: 'How many hallway openings into rooms have a door rather than an open archway (default "all").' },
  doubleDoors: { type: 'string', enum: ['none', 'less', 'more', 'all'], description: 'For hallways 2 or more squares wide: how many of their doors are double doors, two side by side, both between the hallway and the room (default "less", about 1 in 3; "all" is every door where two fit). Ignored when hallWidth is 1.' },
  hallWidth: int(1, 10, 'How many squares across the generated hallways are (default 2, so 10 ft; 1 is 5 ft). Wider hallways make a bigger dungeon. Hallways added later with edit_dungeon are always 1 wide.'),
  levels: int(1, 20, 'How many floors the dungeon has (default 1). Every floor is built from the same settings and has the same size of map, and rooms are then numbered by level, such as 2-5 for room 5 of level 2. Level 1 is the top and has the entrances; the floors below are reached by stairs only. edit_dungeon changes a dungeon of several levels one level at a time (give its "level").'),
  levelStairs: int(1, 10, 'How many stairs join each floor to the one below it (default 1; only matters with more than one level). A stair is one square in a room, at the same place on both floors, and away from doors. Where the floors have no room for that many, there are fewer, and the answer says so.'),
  entrances: int(1, 10, 'How many ways in from outside (default 1).'),
  edgeEntrancesOnly: { type: 'boolean', description: 'Entrances only as doors in the outer walls (default true). If false, some may be stairs inside the dungeon.' },
  building: { type: 'boolean', description: 'Lay the dungeon out like architecture (default false): a neat outline (see footprint) cut into rectangular rooms that share walls, with a few blocks of solid stone, joined by the circulation chosen. Rooms are reached through corridors, a great hall or one another; entrances are doors in the outer wall. Every level of a building has the same outline and the stairs line up; only level 1 has an open courtyard (below it the space is a hall). layout, roomShapes, spacing, hallTypes and connectionType are ignored. Cannot be used with tileMode.' },
  footprint: { type: 'string', enum: ['rect', 'courtyard', 'random'], description: 'With building: the outline. rect = a rectangle, square to about 2:1; courtyard = rooms round an open courtyard (a room of its own, numbered); random = either. Default rect.' },
  circulation: { type: 'string', enum: ['corridor', 'hall', 'rooms', 'mix'], description: 'With building: how rooms are reached. corridor = corridors with rooms off both sides (a cloister round a courtyard); hall = one great hall, or the courtyard, that most rooms open off; rooms = no corridors, rooms open into one another; mix = a corridor leading to a great hall (with a courtyard: a cloister on three sides, and the rooms on the south side open straight onto the courtyard). Default corridor. Very small buildings fall back to simpler circulation and say so.' },
  tileDoors: { type: 'string', enum: ['printed', 'markers'], description: 'With tileMode: how doors are shown. printed (default) = doorways printed on the room tiles, so they go only where the tiles have them, and only the 4x4, 5x5, 5x6 and 5x7 tiles can be used; markers = doorless room tiles in any of the tileSizes, with door markers stood on the wall where each doorway is, so a doorway can go anywhere along a wall. With markers, tile_list counts the door markers needed.' },
  tileSizes: { type: 'array', items: { type: 'string', enum: ['4x4', '4x5', '4x6', '4x7', '4x8', '5x5', '5x6', '5x7', '5x8', '6x6'] }, minItems: 1, description: 'With tileMode: which printed room tiles to build from, in squares (default ["4x4", "5x5"], the original square tiles). Long rooms are turned either way. With printed doors only 4x4, 5x5, 5x6 and 5x7 are allowed; with tileDoors markers, all ten. Rooms are picked evenly among the sizes given.' },
  tileMode: { type: 'boolean', description: 'Build only what the printed Dungeon Tiles set (bmg50barrett/Dungeon-Tiles) can make (default false): every room is the size of a room tile (4x4 or 5x5 squares unless tileSizes says otherwise) with its doors where the room tiles have them (the middle of an odd-length wall; one square clockwise of the middle on an even one), hallways are 1 square (5 ft) wide, and rooms joined directly by a doorway sit so both doors line up. When true, avgRoomSize, minRoomWidth, minRoomLength, sizeVariance, roomShapes and hallWidth are ignored. A very big dungeon may not fit every room (each room has only 4 door spots); the answer says so.' },
  seed: { type: 'string', description: 'Any text or number. The same settings and seed always give the same dungeon. Leave out for a random one.' },
};

// the encounters in the rooms, from the Encounter Roller (see src/encounters.js)
const ENCOUNTERS = {
  type: 'object',
  description:
    "Encounters in the rooms, from the Encounter Roller: each room gets the roller's encounter check, and on a hit a themed group of creatures built to the party's XP budget (or a find of loot). " +
    'They never change the map. Give the object (even {}) to switch them on; every field is optional.',
  properties: {
    party: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 20 }, minItems: 1, maxItems: 12, description: 'Character levels, one per character (default [3, 3, 3, 3]).' },
    difficulty: { type: 'string', description: 'Encounter difficulty by the 2024 XP budgets: low, moderate or high, or several joined by + in that order, such as "low+high", and each room picks one of them (default "low+moderate+high").' },
    chance: { type: 'string', enum: ['wilderness', 'dangerous', 'treacherous', 'certain'], description: 'How likely a room is to have something: wilderness 1 in 6, dangerous 1 in 3 (default), treacherous 1 in 2, certain every room.' },
    table: { type: 'string', description: "The roller's 2d6 table: shapes (Random encounter: group shapes such as a pack, rivals, or predator and prey, from any creature the types and env leave; the default, as in the roller's Single encounter mode), random (Random monsters), or a theme that picks its own creatures: wilds (Wilderness), crypt, underdark, hideout (bandit hideout), temple (fiendish temple), lair (monster lair) or vault (arcane vault)." },
    env: { type: 'string', description: 'The habitat the creatures live in: arctic, coastal, desert, forest, grassland, hill, mountain, planar, swamp, underdark, underwater or urban, or several joined by +, such as "forest+hill" (any of them) (default: any).' },
    types: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'With table shapes or random only: keep the creatures to these types, such as ["undead", "ooze"] (default: every type). A theme picks its own creatures, and types are not used.' },
    books: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 40, description: "The source books creatures come from, by the roller's keys, such as [\"MM 2024\", \"ToB1\"] (default: the core books the roller starts with). Named rosters, as in some themes, are not limited to them." },
  },
  additionalProperties: false,
};

/** The encounter settings Claude sent, checked, switched on. */
function readEncounters(v) {
  if (!isObject(v)) throw new ToolError('"encounters" must be an object such as {"party":[3,3,3,3],"difficulty":"moderate"}.');
  only(v, Object.keys(ENCOUNTERS.properties), '"encounters"');
  const dm = load();
  const s = dm.cleanEncounterSettings({ ...v, on: true });
  for (const k of Object.keys(v)) {
    if (k === 'books') continue; // (checked below: the roller has the list)
    const list = k === 'party' || k === 'types';
    if (k === 'env' && typeof v.env === 'string' && s.env === [...new Set(v.env.split('+'))].sort().join('+')) continue; // (in any order)
    const got = list ? JSON.stringify(k === 'types' ? s.types : s.party) : s[k];
    const want = list ? JSON.stringify(k === 'types' && Array.isArray(v.types) ? [...new Set(v.types)].sort() : v[k]) : v[k];
    if (got !== want) throw new ToolError(`"encounters.${k}" is not valid: ${JSON.stringify(v[k])}. ${ENCOUNTERS.properties[k].description}`);
  }
  const { E, problem } = loadRoller();
  if (problem) throw new ToolError(problem);
  if (!E.ZONES[s.zone]) throw new ToolError(`"${s.zone}" is not one of the roller's zones: ${Object.keys(E.ZONES).join(', ')}.`);
  if (!E.GANGS[s.gang]) throw new ToolError(`"${s.gang}" is not one of the roller's gangs: ${Object.keys(E.GANGS).join(', ')}.`);
  const tables = E.TABLES ? Object.keys(E.TABLES) : ['wilds'];
  if (!tables.includes(s.table)) throw new ToolError(`"${s.table}" is not one of the roller's tables: ${tables.join(', ')}.`);
  const unknown = s.env.split('+').filter((e) => e && !(E.ENVIRONMENTS || []).includes(e));
  if (unknown.length) throw new ToolError(`"${unknown.join('", "')}" is not an environment the roller knows${E.ENVIRONMENTS ? `: ${E.ENVIRONMENTS.join(', ')}` : ' (update your copy of the roller)'}.`);
  const bad = s.types.filter((t) => !(E.CREATURE_TYPES || []).includes(t));
  if (bad.length) throw new ToolError(`Not a creature type the roller knows: ${bad.join(', ')}.${E.CREATURE_TYPES ? ` They are: ${E.CREATURE_TYPES.join(', ')}.` : ' (This copy of the roller is too old for type filters: update it.)'}`);
  if (v.books !== undefined) {
    const keys = E.BOOK_KEYS || [];
    const unknown = Array.isArray(v.books) && v.books.length ? v.books.filter((b) => !keys.includes(b)) : [v.books];
    if (unknown.length) throw new ToolError(`"encounters.books" must be a list of the roller's source books: ${(E.BOOKS || []).map(([k, name]) => `"${k}" (${name})`).join(', ')}. Not: ${JSON.stringify(unknown)}.`);
    s.books = dm.encounterBooksCode(E, v.books);
  }
  return { settings: s, E };
}

const COLORS = ['background', 'rooms', 'hallways', 'lines', 'grid', 'doors', 'entrances'];

const LOOK = {
  legend: { type: 'boolean', description: 'Put a strip under the map with the seed, a scale bar and a key (default true).' },
  labelPosition: { type: 'string', enum: ['inside', 'outside'], description: 'Room numbers on the rooms (default) or just outside their walls.' },
  showGrid: { type: 'boolean', description: 'Draw the 5 ft grid (default true).' },
  showRoomNumbers: { type: 'boolean', description: 'Draw the room numbers (default true).' },
  level: int(1, 20, 'A dungeon of several levels: draw only this level (default: every level, one above the other).'),
  showCoordinates: { type: 'boolean', description: 'Number the squares along the top (x) and left (y) edges of the map, the same x and y that edit_dungeon takes (default false). Use it to read off where a door or hallway should go.' },
  colors: {
    type: 'object',
    description: 'Colours as #rrggbb. Any of: background, rooms, hallways, lines, grid, doors, entrances. The rest keep the usual parchment colours.',
    properties: Object.fromEntries(COLORS.map((c) => [c, { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }])),
    additionalProperties: false,
  },
};

const ID = { type: 'string', description: 'Which dungeon: the id (such as "d1") that generate_dungeon or open_dungeon gave. Leave out for the one last used.' };
const PICTURE = { type: 'boolean', description: 'Include a picture of the map (default true).' };

// ---- reading what Claude sent ----------------------------------------------------------------------

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Only these keys; anything else is a typo Claude should hear about, not have ignored. */
function only(args, allowed, what) {
  const unknown = Object.keys(args).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new ToolError(`${what} has no ${unknown.map((k) => `"${k}"`).join(', ')}. It takes: ${allowed.join(', ')}.`);
}

function readLook(args) {
  const dm = load();
  const look = {};
  if (args.legend !== undefined) {
    if (typeof args.legend !== 'boolean') throw new ToolError('"legend" must be true or false.');
    look.legend = args.legend;
  }
  if (args.labelPosition !== undefined) {
    if (!['inside', 'outside'].includes(args.labelPosition)) throw new ToolError('"labelPosition" must be "inside" or "outside".');
    look.labelPosition = args.labelPosition;
  }
  if (args.level !== undefined) {
    if (!Number.isInteger(args.level) || args.level < 1) throw new ToolError('"level" must be a whole number from 1.');
    look.level = args.level;
  }
  for (const [from, to] of [['showGrid', 'showGrid'], ['showRoomNumbers', 'showLabels'], ['showCoordinates', 'showCoordinates']]) {
    if (args[from] === undefined) continue;
    if (typeof args[from] !== 'boolean') throw new ToolError(`"${from}" must be true or false.`);
    look[to] = args[from];
  }
  if (args.colors !== undefined) {
    if (!isObject(args.colors)) throw new ToolError('"colors" must be an object such as {"rooms":"#ffffff"}.');
    for (const [name, hex] of Object.entries(args.colors)) {
      if (!COLORS.includes(name)) throw new ToolError(`"${name}" is not a colour to set. They are: ${COLORS.join(', ')}.`);
      if (typeof hex !== 'string' || !dm.isHexColor(hex)) throw new ToolError(`The colour for "${name}" must look like #c0392b.`);
    }
    look.colors = args.colors;
  }
  return look;
}

/** Which side of a square is meant: N, E, S, W or the word. Returns 0..3. */
function readSide(side) {
  const i = typeof side === 'string' ? ['n', 'e', 's', 'w'].indexOf(side.trim().charAt(0).toLowerCase()) : -1;
  if (i < 0) throw new ToolError('"side" must be one of N, E, S, W (or north, east, south, west).');
  return i;
}

const needInt = (v, name) => {
  if (!Number.isInteger(v)) throw new ToolError(`"${name}" must be a whole number.`);
  return v;
};

// ---- the tools -------------------------------------------------------------------------------------

function createTools({ store = new Store() } = {}) {
  const dm = () => load();

  /** What most tools answer with: the dungeon in words, and its picture unless that was turned off. */
  function answer(item, { picture = true, intro = '', look } = {}) {
    const text = [intro, describeDungeon(item.dungeon, { id: item.id, edited: store.isEdited(item) })].filter(Boolean).join('\n\n');
    return picture ? { text, png: renderPng(item.dungeon, look) } : { text };
  }

  const wantsPicture = (args) => {
    if (args.picture !== undefined && typeof args.picture !== 'boolean') throw new ToolError('"picture" must be true or false.');
    return args.picture !== false;
  };

  const tools = [];

  tools.push({
    name: 'generate_dungeon',
    description:
      "Make a new dungeon map with Dungeon Drafter: rooms of several shapes on a 5 ft grid, joined by hallways and doors, with entrances from outside. " +
      'Every setting is optional (the defaults are the app\'s). The same settings and seed always give the same dungeon. ' +
      'With levels above 1 it makes a dungeon of several floors joined by stairs (a stair is the same square on both floors it joins). ' +
      'Answers with a picture of the map and a room-by-room description using the numbers printed on the map, so the content you write for each room matches it. ' +
      'The dungeon is kept under an id (d1, d2, ...) for the other tools.',
    inputSchema: { type: 'object', properties: { ...SETTINGS, encounters: ENCOUNTERS, picture: PICTURE }, additionalProperties: false },
    annotations: { title: 'Generate a dungeon', readOnlyHint: true, openWorldHint: false },
    run(args) {
      only(args, [...Object.keys(SETTINGS), 'encounters', 'picture'], 'generate_dungeon');
      const enc = args.encounters !== undefined ? readEncounters(args.encounters) : null;
      const picture = wantsPicture(args);
      const raw = { ...APP_DEFAULTS };
      for (const k of Object.keys(SETTINGS)) if (args[k] !== undefined) raw[k] = args[k];
      const check = dm().validateParams(raw);
      if (!check.ok) throw new ToolError(`These settings do not work: ${Object.values(check.errors).join(' ')}`);
      let dungeon;
      try {
        dungeon = dm().generateDungeon(check.params);
      } catch (err) {
        throw new ToolError(`The dungeon could not be made: ${err.message}`);
      }
      if (enc) dm().rollEncounters(enc.E, dungeon, { settings: enc.settings });
      return answer(store.add(dungeon), { picture });
    },
  });

  tools.push({
    name: 'open_dungeon',
    description:
      'Open a dungeon that was saved as a "Data (JSON)" file, from the app\'s Data (JSON) button or from save_dungeon, so it can be described, edited and drawn here. ' +
      'A bare file name is looked for in the maps folder first. Answers like generate_dungeon.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Full path of the .json file, or just its name if it is in the maps folder.' }, picture: PICTURE },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: { title: 'Open a saved dungeon', readOnlyHint: true, openWorldHint: false },
    run(args) {
      only(args, ['path', 'picture'], 'open_dungeon');
      const picture = wantsPicture(args);
      return answer(store.open(args.path), { picture });
    },
  });

  tools.push({
    name: 'describe_dungeon',
    description:
      'The dungeon in words, without a picture: every room by the number on the map (shape, size in feet, where it is), its doors and what they lead to, the hallways and the entrances. ' +
      'Use it to write content for a dungeon you already have.',
    inputSchema: { type: 'object', properties: { id: ID }, additionalProperties: false },
    annotations: { title: 'Describe a dungeon', readOnlyHint: true, openWorldHint: false },
    run(args) {
      only(args, ['id'], 'describe_dungeon');
      return answer(store.get(args.id), { picture: false });
    },
  });

  tools.push({
    name: 'tile_list',
    description:
      'Which printed Dungeon Tiles (github.com/bmg50barrett/Dungeon-Tiles) a dungeon needs: the tiles by ID and how many, which room takes which tile, ' +
      'what to print (fewest sheets, single-sided and double-sided), and anything no tile can make, listed rather than dropped. ' +
      'Made for dungeons built with tileMode; a dungeon made without it will mostly not match. A dungeon of several levels needs the most any one level needs.',
    inputSchema: {
      type: 'object',
      properties: { id: ID, doubleSided: { type: 'boolean', description: 'Plan the printing for double-sided sheets only (true) or single-sided only (false). Leave out for both.' } },
      additionalProperties: false,
    },
    annotations: { title: 'List the tiles a dungeon needs', readOnlyHint: true, openWorldHint: false },
    run(args) {
      only(args, ['id', 'doubleSided'], 'tile_list');
      if (args.doubleSided !== undefined && typeof args.doubleSided !== 'boolean') throw new ToolError('"doubleSided" must be true or false.');
      const item = store.get(args.id);
      const DM = load();
      const cat = DM.TILE_CATALOG;
      const list = DM.tileList(item.dungeon, cat);
      const sides = args.doubleSided === undefined ? [false, true] : [args.doubleSided];
      const plans = sides.map((two) => ({ ...DM.tilePrintPlan(list.needs, cat, two), doubleSided: two }));
      const intro = item.dungeon.params.tileMode ? '' : 'This dungeon was not made with tileMode, so much of it may not match a tile.\n\n';
      return { text: `${intro}Tile list for ${item.id}:\n${DM.tileListText(list, cat, plans)}` };
    },
  });

  tools.push({
    name: 'draw_map',
    description:
      'A picture of the dungeon\'s map (the same picture as the app\'s "Picture (PNG)" button). Choose whether the legend, grid and room numbers show, ' +
      'whether room numbers sit on the rooms or outside their walls, and the colours.',
    inputSchema: { type: 'object', properties: { id: ID, ...LOOK }, additionalProperties: false },
    annotations: { title: 'Draw the map', readOnlyHint: true, openWorldHint: false },
    run(args) {
      only(args, ['id', ...Object.keys(LOOK)], 'draw_map');
      const look = readLook(args);
      const item = store.get(args.id);
      checkLevel(item.dungeon, look);
      return { text: `Map of dungeon ${item.id} (seed ${item.dungeon.seed}).`, png: renderPng(item.dungeon, look) };
    },
  });

  tools.push({
    name: 'edit_dungeon',
    description:
      'Change a dungeon by hand, as the app\'s Edit mode does. Give a list of edits, applied in order; each has a "type":\n' +
      '- "door": change one door. Give "x", "y" and "side" (N, E, S or W) as written next to the door in the description, e.g. "(12,7) east" is x 12, y 7, side E, and "state": door, locked, secret (drawn as solid wall with an S) or open (an archway with no door). Entrance doors cannot be changed.\n' +
      '- "add_door": put a door in a wall that has none. Give "x", "y" and "side" (N, E, S, W): the room square and the side of it that is the wall. If a hallway is beside the wall it opens into it; if another room is, the two rooms get a doorway; and if nothing is beside it, it becomes an entrance (level 1 only, in an outer wall: the rules of add_entrance). The door is a plain one: use "door" to change it.\n' +
      '- "remove_door": take a door out of the wall for good, so the wall is solid there. Give "x", "y" and "side" as for "door". The door can be of any kind, an archway too. A hallway it led into stays (and serves one room fewer, maybe none); a doorway between two rooms is gone. Entrance doors cannot be removed: use remove_entrance.\n' +
      '- "draw_hallway": draw a hallway. Give "points", a list of [x, y] squares to pass through; the squares between them are filled in (straight runs along rows and columns are best; a diagonal comes out as a staircase). ' +
      'Squares that touch a hallway join it, so starting at one makes a branch; a hallway may be a dead end. Where it ends against a room\'s wall it opens into that room (a door or an archway, following the dungeon\'s Hallway doors setting). Rooms cannot be drawn over. The map grows to fit.\n' +
      '- "delete_hallway": delete hallway and the doors on it. Either give "hall", a hallway\'s number from the description (3 for H3), to delete all of that hallway, or give "x" and "y" of any square to delete just one stretch of it (up to the next junction, side door or dead end). Hall numbers in one call are those before the call, even though hallways are numbered again afterwards.\n' +
      '- "add_entrance": add a way in from outside. Give "x", "y" (a room square) and "side" (N, E, S or W): a door in that outer wall of the room. The wall must face open ground with a clear line out of the map (no other room or hallway in the way). Or give "kind": "stairs" to put stairs on the room floor at that square, climbing toward that side.\n' +
      '- "remove_entrance": remove an entrance. Give "entrance", its number (2 for E2). At least one entrance must remain, and entrances are numbered E1, E2, ... again afterwards. To move an entrance, add the new one first, then remove the old one.\n' +
      '- "renumber_room": change a room\'s number. Give "room" (its number on the map now) and "number" (the number it should have). Numbers always stay 1 to N, so the room that had that number takes the old one of this room (they swap). Later renumber_room edits in the same call see the numbers as the earlier ones left them.\n' +
      '- "name_room": give a room a name. Give "room" (its number on the map) and "name", e.g. "Foyer". The map still shows numbers; a key under the picture lists "number - name" for every named room, and the description shows the name beside the number. An empty name removes it. A room keeps its name if it is renumbered.\n' +
      'A dungeon of several levels is edited one level at a time: give "level" with each edit (or once, at the top, for all of them). Rooms, hallways, doors and entrances of an edit are those of that level, and "room" is the number on that level\'s map (the 5 of 2-5). ' +
      'Only level 1 has entrances. All levels share one map, so if a hallway makes it bigger every level moves together, and so do the stairs; no door can be put on a square where stairs lead to another level.\n' +
      '- "add_room": draw a rectangular room. Give "x", "y" and "x2", "y2": two opposite corner squares (any two, so the room covers every square between them; at most 60 across). Every square must be empty (no room, no hallway, and not the square just outside an entrance door); the map grows to fit. It gets the next number (after the last room) and no doors: draw a hallway to it, or let one end against it.\n' +
      '- "move_room": slide a room. Give "room" (its number on the map) and "dx", "dy": how many squares east and south (negative for west and north). The squares it moves onto must be empty. Its doors go with it where a hallway (or the room a doorway joins) is still against them, and the others are taken away, as are entrance doors that would no longer be in an outer wall; the answer says how many. A room with stairs to another level cannot be moved: remove the stairs first. Hallways stay where they are.\n' +
      '- "delete_room": delete a room, with its doors, its entrances and any stairs in it. The rooms after it are numbered again (they close up), and later edits in the same call see the new numbers. Hallways stay (as dead ends if they led only there). The dungeon keeps at least one room and one entrance, and each pair of levels at least one stair.\n' +
      '- "add_stair": put stairs between two levels of a dungeon of several levels. Give "level" (the upper one: the stairs join it and the level below), and "x" and "y": a square that is a room square on both levels, with no door, opening or entrance on it and no other stairs. They get the next free letter.\n' +
      '- "move_stair": move stairs to another square. Give "stair" (its letter, A for the stairs marked A) and "x" and "y" (the new square, with the same conditions as add_stair; it stays between the same two levels). No "level" is needed.\n' +
      '- "remove_stair": remove stairs. Give "stair" (the letter). Each pair of levels keeps at least one stair, so every level can be reached.\n' +
      'Coordinates in one call are all read against the map as it was before the call. If a hallway reaches past the top or left edge, the map grows and every coordinate moves; the answer says so and gives the new description.',
    inputSchema: {
      type: 'object',
      properties: {
        id: ID,
        level: int(1, 20, 'A dungeon of several levels: the level the edits are made to, unless an edit gives its own "level".'),
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_EDITS,
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['door', 'add_door', 'remove_door', 'draw_hallway', 'delete_hallway', 'add_entrance', 'remove_entrance', 'renumber_room', 'name_room', 'add_room', 'move_room', 'delete_room', 'add_stair', 'move_stair', 'remove_stair'] },
              stair: { type: 'string', description: 'move_stair, remove_stair: the stairs\' letter (A, B, ...), as in the description' },
              level: int(1, 20, 'A dungeon of several levels: the level this edit is made to (default: the "level" at the top).'),
              name: { type: 'string', description: `name_room: the room's name (up to ${MAX_NAME} characters); empty text removes it` },
              hall: { type: 'integer', description: 'delete_hallway: the hallway\'s number (3 for H3), to delete all of it' },
              kind: { type: 'string', enum: ['door', 'stairs'], description: 'add_entrance: a door in an outer wall (default) or stairs on the floor' },
              entrance: { type: 'integer', description: 'remove_entrance: the entrance\'s number (2 for E2)' },
              room: { type: 'integer', description: 'renumber_room, name_room, move_room, delete_room: the room\'s current number on the map' },
              x2: { type: 'integer', description: 'add_room: the x of the opposite corner' },
              y2: { type: 'integer', description: 'add_room: the y of the opposite corner' },
              dx: { type: 'integer', description: 'move_room: squares to move east (negative: west)' },
              dy: { type: 'integer', description: 'move_room: squares to move south (negative: north)' },
              number: { type: 'integer', description: 'renumber_room: the number it should have (1 to the number of rooms)' },
              x: { type: 'integer', description: 'door, add_entrance, add_room, delete_hallway (a stretch): the square\'s x (east-west, from the left edge)' },
              y: { type: 'integer', description: 'door, add_entrance, add_room, delete_hallway (a stretch): the square\'s y (north-south, from the top edge)' },
              side: { type: 'string', description: 'door, add_door, remove_door, add_entrance: which side of that square the door is on: N, E, S or W' },
              state: { type: 'string', enum: ['door', 'locked', 'secret', 'open'], description: 'door: what it becomes' },
              points: { type: 'array', items: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 }, description: 'draw_hallway: [x, y] squares to pass through, in order' },
            },
            required: ['type'],
          },
        },
        picture: PICTURE,
      },
      required: ['edits'],
      additionalProperties: false,
    },
    annotations: { title: 'Edit a dungeon', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run(args) {
      only(args, ['id', 'level', 'edits', 'picture'], 'edit_dungeon');
      const picture = wantsPicture(args);
      if (!Array.isArray(args.edits) || args.edits.length === 0) throw new ToolError('"edits" must be a list with at least one edit.');
      if (args.edits.length > MAX_EDITS) throw new ToolError(`At most ${MAX_EDITS} edits at a time.`);
      const item = store.get(args.id);
      const d = item.dungeon;
      const levels = dm().levelCount(d);
      if (args.level !== undefined && (!Number.isInteger(args.level) || args.level < 1)) throw new ToolError('"level" must be a whole number from 1.');
      const before = item.history.snapshot(d); // (for undo_edit)
      const shift = { x: 0, y: 0 }; // how far the map has moved so far in this call
      // a square of each hallway of each level, to find it again by its H number
      const snap = { hallCells: Array.from({ length: levels }, (_, i) => dm().floorView(d, i + 1).halls.map((h) => h.cells[0])) };
      const report = [];
      let done = 0;
      let hallwaysChanged = false;
      args.edits.forEach((edit, i) => {
        try {
          if (!isObject(edit)) throw new ToolError('an edit must be an object with a "type".');
          const level = edit.level !== undefined ? edit.level : args.level;
          const needsLevel = edit.type !== 'move_stair' && edit.type !== 'remove_stair';
          if (levels > 1 && needsLevel && level === undefined) throw new ToolError(`this dungeon has ${levels} levels: say which one with "level".`);
          if (level !== undefined && (!Number.isInteger(level) || level < 1 || level > levels)) throw new ToolError(`this dungeon has ${levels === 1 ? 'one level' : `${levels} levels`}, so there is no level ${level}.`);
          // the floor as it is now (the map may have moved since the last edit)
          report.push(`${i + 1}. ${applyEdit(dm().floorView(d, level || 1), edit, shift, snap)}`);
          done++;
          if (edit.type === 'draw_hallway' || edit.type === 'delete_hallway') hallwaysChanged = true;
        } catch (err) {
          if (!(err instanceof ToolError)) throw err;
          report.push(`${i + 1}. FAILED, nothing changed: ${err.message}`);
        }
      });
      if (done === 0) throw new ToolError(`None of the edits could be made.\n${report.join('\n')}`);
      const kinds = [...new Set(args.edits.filter(isObject).map((e) => String(e.type)))];
      item.history.push(d, `${done} edit${done === 1 ? '' : 's'} (${kinds.slice(0, 4).join(', ')}${kinds.length > 4 ? ', ...' : ''})`, before, { dx: shift.x, dy: shift.y });
      const moved = shift.x !== 0 || shift.y !== 0;
      const notes = [];
      if (moved) notes.push(`The map changed size at its top or left, so every square has moved by (${shift.x >= 0 ? '+' : ''}${shift.x},${shift.y >= 0 ? '+' : ''}${shift.y}). Use the coordinates in the description below from now on.`);
      if (hallwaysChanged) notes.push('Hallways are numbered again after a hallway edit, so H1, H2, ... below may not be the ones they were before.');
      return answer(item, { picture, intro: [`${done} of ${args.edits.length} edits made:`, ...report, ...notes].join('\n') });
    },
  });

  tools.push({
    name: 'regenerate_level',
    description:
      'Build one level of a dungeon of several levels again, from other random numbers, and leave every other level as it is. Use it when one floor came out badly. ' +
      'The new level has the same settings as the dungeon (room count, shapes, layout, hallways), its rooms are numbered from 1 and have no names, and any edits made to that level are lost. ' +
      'The stairs to the levels next to it stay where they still fit on the new floor; others are placed again on squares that work for both floors, and the answer says how many. ' +
      'If the new level makes the map bigger or smaller every level moves together, and the answer says by how much. Answers with the new description and picture.',
    inputSchema: {
      type: 'object',
      properties: {
        id: ID,
        level: int(1, 20, 'The level to build again (1 is the top, with the entrances).'),
        seed: { type: 'string', description: 'Optional text to build the level from: the same seed on the same dungeon gives the same level. Default: a random one, so each call gives a different level.' },
        picture: PICTURE,
      },
      required: ['level'],
      additionalProperties: false,
    },
    annotations: { title: 'Build a level again', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    run(args) {
      only(args, ['id', 'level', 'seed', 'picture'], 'regenerate_level');
      const picture = wantsPicture(args);
      if (!Number.isInteger(args.level) || args.level < 1) throw new ToolError('"level" must be a whole number from 1.');
      if (args.seed !== undefined && typeof args.seed !== 'string') throw new ToolError('"seed" must be text.');
      const item = store.get(args.id);
      const d = item.dungeon;
      const dm = load();
      if (dm.levelCount(d) < 2) throw new ToolError('This dungeon has only one level. Make a new one with generate_dungeon, or one with several levels.');
      if (args.level > dm.levelCount(d)) throw new ToolError(`This dungeon has ${dm.levelCount(d)} levels, so there is no level ${args.level}.`);
      const before = item.history.snapshot(d);
      const res = dm.regenerateLevel(d, args.level, args.seed === undefined || args.seed === '' ? {} : { seed: args.seed });
      if (!res.ok) throw new ToolError(`Level ${args.level} was not built again: ${res.reason}`);
      item.history.push(d, `level ${args.level} built again`, before, { dx: res.dx, dy: res.dy });
      const notes = [`Level ${args.level} was built again (seed ${res.seed}): ${res.kept} stair${res.kept === 1 ? '' : 's'} kept where they were, ${res.added} placed anew. The other levels are as they were.`];
      if (res.dx !== 0 || res.dy !== 0) notes.push(`The map changed size at its top or left, so every square has moved by (${res.dx >= 0 ? '+' : ''}${res.dx},${res.dy >= 0 ? '+' : ''}${res.dy}). Use the coordinates in the description below from now on.`);
      return answer(item, { picture, intro: notes.join('\n') });
    },
  });

  for (const [name, verb, past, title] of [['undo_edit', 'undo', 'Undid', 'Undo an edit'], ['redo_edit', 'redo', 'Redid', 'Redo an edit']]) {
    tools.push({
      name,
      description:
        verb === 'undo'
          ? 'Take back the last change made to a dungeon with edit_dungeon or regenerate_level (room names included), putting it back as it was. Can be called again to go further back, and redo_edit makes a change again that was taken back. ' +
            'Answers with what was undone, the new description and the picture. Changes made in the app are not in this history: it holds what was done to the dungeon here, since it was made or opened.'
          : 'Make a change again that undo_edit took back. A new change made after an undo ends what could be redone. Answers with what was redone, the new description and the picture.',
      inputSchema: { type: 'object', properties: { id: ID, picture: PICTURE }, additionalProperties: false },
      annotations: { title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      run(args) {
        only(args, ['id', 'picture'], name);
        const picture = wantsPicture(args);
        const item = store.get(args.id);
        const res = item.history[verb](item.dungeon);
        if (!res.ok) throw new ToolError(`Nothing to ${verb}: ${item.id} has no ${verb === 'undo' ? 'changes made here to take back' : 'undone changes to make again'}.`);
        const notes = [`${past}: ${res.label}.`];
        if (res.dx !== 0 || res.dy !== 0) notes.push(`The map changed size at its top or left, so every square has moved by (${res.dx >= 0 ? '+' : ''}${res.dx},${res.dy >= 0 ? '+' : ''}${res.dy}). Use the coordinates in the description below from now on.`);
        const more = [item.history.canUndo ? `${item.history.undos.length} more to undo` : '', item.history.canRedo ? `${item.history.redos.length} to redo` : ''].filter(Boolean);
        if (more.length) notes.push(`(${more.join(', ')}.)`);
        return answer(item, { picture, intro: notes.join('\n') });
      },
    });
  }

  tools.push({
    name: 'roll_encounters',
    description:
      "Put encounters from the Encounter Roller in a dungeon's rooms, change their settings, reroll some rooms, or take them away. They never change the map. " +
      'With encounters, every room is rolled again with those settings (the same dungeon and settings always give the same encounters). With reroll, just those rooms get fresh dice. ' +
      'With off, every encounter goes. Answers with the description, where each room lists its encounter: creatures with CR, XP and D&D Beyond links, who spots who, and a seed code that replays it in the roller.',
    inputSchema: {
      type: 'object',
      properties: {
        id: ID,
        encounters: ENCOUNTERS,
        reroll: { type: 'array', items: { type: 'string' }, maxItems: 200, description: 'Rooms to roll again, by the numbers on the map ("5", or "2-5" on a dungeon of several levels).' },
        off: { type: 'boolean', description: 'Take every encounter away.' },
        picture: PICTURE,
      },
      additionalProperties: false,
    },
    annotations: { title: 'Roll encounters for the rooms', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run(args) {
      only(args, ['id', 'encounters', 'reroll', 'off', 'picture'], 'roll_encounters');
      const picture = wantsPicture(args);
      const item = store.get(args.id);
      const d = item.dungeon;
      if (args.off !== undefined && typeof args.off !== 'boolean') throw new ToolError('"off" must be true or false.');
      if (args.off === true) {
        if (args.encounters !== undefined || args.reroll !== undefined) throw new ToolError('"off" takes the encounters away: give it alone.');
        dm().rollEncounters(null, d, { settings: { on: false } });
        return answer(item, { picture, intro: 'Every encounter is taken away.' });
      }
      if (args.encounters === undefined && args.reroll === undefined) throw new ToolError('Give "encounters" (settings), "reroll" (rooms) or "off".');
      const notes = [];
      if (args.encounters !== undefined) {
        const { E, settings } = readEncounters(args.encounters);
        const n = dm().rollEncounters(E, d, { settings });
        notes.push(`Rolled every room: ${n} of ${dm().allRooms(d).length} have something.`);
      }
      if (args.reroll !== undefined) {
        if (!Array.isArray(args.reroll) || !args.reroll.every((t) => typeof t === 'string' || Number.isInteger(t))) throw new ToolError('"reroll" must be a list of room numbers like ["5", "2-5"].');
        if (!d.encounters) throw new ToolError('This dungeon has no encounters yet: give "encounters" first.');
        const { E, problem } = loadRoller();
        if (problem) throw new ToolError(problem);
        const rooms = dm().allRooms(d);
        for (const t of args.reroll) {
          const room = rooms.find((r) => String(dm().roomTag(r)) === String(t).trim());
          if (!room) throw new ToolError(`There is no room ${t}. Rooms are named as on the map${dm().levelCount(d) > 1 ? ', with the level first, like "2-5"' : ''}.`);
          dm().rerollRoom(E, d, room);
          notes.push(`Room ${dm().roomTag(room)}: ${dm().encounterLine(room.encounter)}.`);
        }
      }
      return answer(item, { picture, intro: notes.join('\n') });
    },
  });

  tools.push({
    name: 'save_dungeon',
    description:
      'Save the dungeon to the maps folder as two files: the picture (.png, to print or share) and the data (.json, to open again later with open_dungeon). ' +
      'A name that is taken gets -2, -3, ... after it unless overwrite is true. Answers with the paths.',
    inputSchema: {
      type: 'object',
      properties: {
        id: ID,
        name: { type: 'string', description: 'File name without an extension, e.g. "crypt-of-the-pale-king". Default: dungeon-<seed>.' },
        overwrite: { type: 'boolean', description: 'Replace files that already have this name (default false).' },
        ...LOOK,
      },
      additionalProperties: false,
    },
    annotations: { title: 'Save a dungeon', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run(args) {
      only(args, ['id', 'name', 'overwrite', ...Object.keys(LOOK)], 'save_dungeon');
      if (args.name !== undefined && typeof args.name !== 'string') throw new ToolError('"name" must be text.');
      if (args.overwrite !== undefined && typeof args.overwrite !== 'boolean') throw new ToolError('"overwrite" must be true or false.');
      const look = readLook(args);
      const item = store.get(args.id);
      checkLevel(item.dungeon, look);
      const files = store.save(item, { name: args.name, look, overwrite: args.overwrite === true });
      return { text: `Saved dungeon ${item.id}:\nPicture: ${files.png}\nData: ${files.json}\nOpen the data again later with open_dungeon.` };
    },
  });

  tools.push({
    name: 'list_dungeons',
    description: 'The dungeons in use now (with their ids) and the saved maps in the maps folder, newest first.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'List dungeons', readOnlyHint: true, openWorldHint: false },
    run(args) {
      only(args, [], 'list_dungeons');
      const lines = ['IN USE NOW'];
      for (const item of store.items.values()) {
        const d = item.dungeon;
        const levels = load().levelCount(d);
        lines.push(`- ${item.id}: seed ${d.seed}, ${levels > 1 ? `${levels} levels of ${d.rooms.length} rooms` : `${d.rooms.length} rooms`}, ${d.width}×${d.height} squares${store.isEdited(item) ? ', edited' : ''}${item.file ? `, from/saved as ${item.file}` : ', not saved'}`);
      }
      if (store.items.size === 0) lines.push('- none yet');
      lines.push('', `SAVED IN ${store.dir}`);
      const saved = store.saved();
      for (const f of saved) lines.push(`- ${f.name} (${f.modified.toISOString().slice(0, 16).replace('T', ' ')})`);
      if (saved.length === 0) lines.push('- nothing saved yet');
      return { text: lines.join('\n') };
    },
  });

  return tools;
}

/** A level to draw has to be one the dungeon has. */
function checkLevel(d, look) {
  const n = load().levelCount(d);
  if (look.level !== undefined && look.level > n) throw new ToolError(`This dungeon has ${n === 1 ? 'one level' : `${n} levels`}, so there is no level ${look.level}.`);
}

// ---- edits -----------------------------------------------------------------------------------------

/** The opening on the edge of square (x, y) on side dir, whichever of the two squares it is listed from. */
function findOpening(d, x, y, dir) {
  const { DX, DY, OPP } = load().DIRS;
  for (const c of d.connections) {
    for (const o of c.openings) {
      if (o.x === x && o.y === y && o.d === dir) return o;
      if (o.x + DX[o.d] === x && o.y + DY[o.d] === y && OPP[o.d] === dir) return o;
      // either door of a double door
      const leaf = load().doubleLeaf(o);
      if (leaf && leaf.x === x && leaf.y === y && o.d === dir) return o;
      if (leaf && leaf.x + DX[o.d] === x && leaf.y + DY[o.d] === y && OPP[o.d] === dir) return o;
    }
  }
  return null;
}

/** Make one edit; returns a line saying what was done, or throws a ToolError. `shift` follows how far the map moves. */
function applyEdit(d, edit, shift, snap) {
  const dm = load();
  const label = (roomId) => dm.roomTag(d.rooms[roomId]);
  const floorNo = (d.level || 1) - 1;
  switch (edit.type) {
    case 'door': {
      const x = needInt(edit.x, 'x');
      const y = needInt(edit.y, 'y');
      const dir = readSide(edit.side);
      if (!dm.DOOR_STYLES.includes(edit.state)) throw new ToolError(`"state" must be one of: ${dm.DOOR_STYLES.join(', ')}.`);
      const at = `(${x},${y}) ${SIDES[dir]}`;
      const o = findOpening(d, x + shift.x, y + shift.y, dir);
      if (!o) {
        const entrance = d.entrances.some((e) => e.kind !== 'stairs' && e.x === x + shift.x && e.y === y + shift.y && e.d === dir);
        throw new ToolError(entrance ? `${at} is an entrance, and entrance doors cannot be changed.` : `there is no door at ${at}. Doors are written like that in the description.`);
      }
      const from = o.style;
      o.style = edit.state;
      return from === edit.state ? `${at}: already a ${STYLES[from]}.` : `${at}: ${STYLES[from]} became ${STYLES[edit.state]}.`;
    }
    case 'add_door': {
      const { DX, DY, OPP } = dm.DIRS;
      const x = needInt(edit.x, 'x');
      const y = needInt(edit.y, 'y');
      const dir = readSide(edit.side);
      const at = `(${x},${y}) ${SIDES[dir]}`;
      let ax = x + shift.x;
      let ay = y + shift.y;
      let ad = dir;
      // the square beside the wall may be the one named (as the description writes a door from either room)
      if (!dm.roomAt(d, ax, ay) && dm.roomAt(d, ax + DX[ad], ay + DY[ad])) {
        ax += DX[ad];
        ay += DY[ad];
        ad = OPP[ad];
      }
      const res = dm.addDoor(d, ax, ay, ad);
      if (!res.ok) throw new ToolError(`no door added at ${at}: ${res.reason}`);
      shift.x += res.dx;
      shift.y += res.dy;
      if (res.kind === 'entrance') return `${at}: added entrance ${res.entrance.label} (a door from outside).`;
      if (res.kind === 'doorway') return `${at}: added a doorway into the room beside it.`;
      return `${at}: added a door into the hallway beside it.`;
    }
    case 'remove_door': {
      const x = needInt(edit.x, 'x');
      const y = needInt(edit.y, 'y');
      const dir = readSide(edit.side);
      const at = `(${x},${y}) ${SIDES[dir]}`;
      const o = findOpening(d, x + shift.x, y + shift.y, dir);
      if (!o) {
        const entrance = d.entrances.some((e) => e.kind !== 'stairs' && e.x === x + shift.x && e.y === y + shift.y && e.d === dir);
        throw new ToolError(entrance ? `${at} is an entrance: use remove_entrance to take it away.` : `there is no door at ${at}. Doors are written like that in the description.`);
      }
      const res = dm.removeOpening(d, o);
      if (!res.ok) throw new ToolError(res.reason);
      shift.x += res.dx;
      shift.y += res.dy;
      return `${at}: ${STYLES[res.style]} removed; the wall is solid there.`;
    }
    case 'draw_hallway': {
      if (!Array.isArray(edit.points) || edit.points.length === 0) throw new ToolError('"points" must be a list of [x, y] squares.');
      if (edit.points.length > MAX_POINTS) throw new ToolError(`At most ${MAX_POINTS} points in one hallway: split it up.`);
      const points = edit.points.map((p, i) => {
        if (!Array.isArray(p) || p.length !== 2 || !Number.isInteger(p[0]) || !Number.isInteger(p[1])) throw new ToolError(`point ${i + 1} must be [x, y], two whole numbers.`);
        return [p[0] + shift.x, p[1] + shift.y];
      });
      const stroke = [points[0]];
      for (let i = 1; i < points.length; i++) {
        stroke.push(...dm.walkCells(points[i - 1], points[i]));
        if (stroke.length > MAX_STROKE) throw new ToolError(`That hallway runs over ${MAX_STROKE} squares: draw it in pieces.`);
      }
      const plan = dm.planHallway(d, stroke);
      const res = dm.addHallway(d, stroke);
      if (!res.ok) throw new ToolError(res.reason);
      shift.x += res.dx;
      shift.y += res.dy;
      const opened = plan.openings.map((o) => `${STYLES[o.style]} into room ${label(o.room)}'s ${SIDES[o.d]} wall`);
      return `hallway drawn: ${plan.floor.length} new squares${opened.length ? `; opened ${opened.join(', ')}` : '; it opens into no room'}.`;
    }
    case 'delete_hallway': {
      if (edit.hall !== undefined) {
        // whole hallway, by the H number it had before this call
        const n = needInt(edit.hall, 'hall');
        const at = snap && snap.hallCells[floorNo][n - 1];
        if (!at) throw new ToolError(`there is no hallway H${n}.`);
        const now = d.halls.find((h) => h.cells.some(([cx, cy]) => cx === at[0] + shift.x && cy === at[1] + shift.y));
        if (!now) throw new ToolError(`hallway H${n} is already gone.`);
        const size = now.cells.length;
        const res = dm.deleteHall(d, now.id);
        shift.x += res.dx;
        shift.y += res.dy;
        return `deleted hallway H${n}: ${size} squares, with the doors on it.`;
      }
      const x = needInt(edit.x, 'x');
      const y = needInt(edit.y, 'y');
      const res = dm.deleteHallStretch(d, x + shift.x, y + shift.y);
      if (!res.ok) throw new ToolError(`there is no hallway at (${x},${y}).`);
      shift.x += res.dx;
      shift.y += res.dy;
      return `deleted the stretch of hallway at (${x},${y}): ${res.removed.length} squares, with the doors on them.`;
    }
    case 'add_entrance': {
      const x = needInt(edit.x, 'x');
      const y = needInt(edit.y, 'y');
      const dir = readSide(edit.side);
      const kind = edit.kind === undefined ? 'door' : edit.kind;
      if (kind !== 'door' && kind !== 'stairs') throw new ToolError('"kind" must be "door" or "stairs".');
      const res = dm.addEntrance(d, kind, x + shift.x, y + shift.y, dir);
      if (!res.ok) throw new ToolError(`no entrance at (${x},${y}) ${SIDES[dir]}: ${res.reason}`);
      const e = res.entrance;
      return kind === 'stairs'
        ? `added ${e.label}: stairs in room ${label(e.room)} at (${x},${y}), climbing toward its ${SIDES[dir]} wall.`
        : `added ${e.label}: a door in the ${SIDES[dir]} wall of room ${label(e.room)} at (${x},${y}).`;
    }
    case 'remove_entrance': {
      const n = needInt(edit.entrance, 'entrance');
      const res = dm.removeEntrance(d, n - 1);
      if (!res.ok) throw new ToolError(`cannot remove E${n}: ${res.reason}`);
      return `removed E${n} (from room ${label(res.entrance.room)}). Entrances are numbered E1, E2, ... again.`;
    }
    case 'name_room': {
      const num = needInt(edit.room, 'room');
      const r = d.rooms.find((x) => x.label === num);
      if (!r) throw new ToolError(`there is no room ${num}${d.level ? ` on level ${d.level}` : ''}. Rooms are numbered 1 to ${d.rooms.length}, as printed on the map.`);
      if (typeof edit.name !== 'string') throw new ToolError('"name" must be text (an empty one removes the name).');
      // eslint-disable-next-line no-control-regex
      const name = edit.name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (name.length > MAX_NAME) throw new ToolError(`a room name can be at most ${MAX_NAME} characters (this one is ${name.length}).`);
      if (name === '') {
        delete r.name;
        return `room ${dm.roomTag(r)} no longer has a name.`;
      }
      r.name = name;
      return `room ${dm.roomTag(r)} is now named "${name}".`;
    }
    case 'renumber_room': {
      const from = needInt(edit.room, 'room');
      const to = needInt(edit.number, 'number');
      const n = d.rooms.length;
      for (const [v, what] of [[from, 'room'], [to, 'number']]) {
        if (v < 1 || v > n) throw new ToolError(`"${what}" must be a room number from 1 to ${n}, as printed on the map (got ${v}).`);
      }
      const a = d.rooms.find((r) => r.label === from);
      const b = d.rooms.find((r) => r.label === to);
      if (a === b) return `room ${d.level ? `${d.level}-` : ''}${from} already has number ${to}.`;
      // rooms keep numbers 1..N with no repeats, so the room that had the number takes the other's
      a.label = to;
      b.label = from;
      const tag = (k) => (d.level ? `${d.level}-${k}` : String(k));
      return `room ${tag(from)} is now room ${tag(to)}, and the room that was ${tag(to)} is now ${tag(from)}.`;
    }
    case 'add_room': {
      const x = needInt(edit.x, 'x');
      const y = needInt(edit.y, 'y');
      const x2 = needInt(edit.x2, 'x2');
      const y2 = needInt(edit.y2, 'y2');
      const res = dm.addRoom(d, [x + shift.x, y + shift.y], [x2 + shift.x, y2 + shift.y]);
      if (!res.ok) throw new ToolError(`no room from (${x},${y}) to (${x2},${y2}): ${res.reason}`);
      shift.x += res.dx;
      shift.y += res.dy;
      const w = Math.abs(x2 - x) + 1;
      const h = Math.abs(y2 - y) + 1;
      return `drew room ${dm.roomTag(res.room)}: ${w} × ${h} squares (${w * 5} × ${h * 5} ft) from (${Math.min(x, x2)},${Math.min(y, y2)}), with no doors yet.`;
    }
    case 'move_room': {
      const num = needInt(edit.room, 'room');
      const mx = needInt(edit.dx, 'dx');
      const my = needInt(edit.dy, 'dy');
      const r = d.rooms.find((q) => q.label === num);
      if (!r) throw new ToolError(`there is no room ${num}${d.level ? ` on level ${d.level}` : ''}. Rooms are numbered 1 to ${d.rooms.length}, as printed on the map.`);
      const res = dm.moveRoom(d, r.id, mx, my);
      if (!res.ok) throw new ToolError(`cannot move room ${dm.roomTag(r)}: ${res.reason}`);
      shift.x += res.dx;
      shift.y += res.dy;
      const lost = [res.dropped.openings + res.dropped.doorways > 0 && `${res.dropped.openings + res.dropped.doorways} door${res.dropped.openings + res.dropped.doorways === 1 ? '' : 's'}`, res.dropped.entrances > 0 && `${res.dropped.entrances} entrance${res.dropped.entrances === 1 ? '' : 's'}`].filter(Boolean);
      return `moved room ${dm.roomTag(r)} by (${mx >= 0 ? '+' : ''}${mx},${my >= 0 ? '+' : ''}${my})${lost.length ? `; ${lost.join(' and ')} that no longer met anything went` : '; every door still meets what it did'}.`;
    }
    case 'delete_room': {
      const num = needInt(edit.room, 'room');
      const r = d.rooms.find((q) => q.label === num);
      if (!r) throw new ToolError(`there is no room ${num}${d.level ? ` on level ${d.level}` : ''}. Rooms are numbered 1 to ${d.rooms.length}, as printed on the map.`);
      const tag = dm.roomTag(r);
      const res = dm.deleteRoom(d, r.id);
      if (!res.ok) throw new ToolError(`cannot delete room ${tag}: ${res.reason}`);
      shift.x += res.dx;
      shift.y += res.dy;
      const doors = res.removed.openings + res.removed.doorways;
      const went = [doors > 0 && `${doors} door${doors === 1 ? '' : 's'}`, res.removed.entrances > 0 && `${res.removed.entrances} entrance${res.removed.entrances === 1 ? '' : 's'}`, res.removed.stairs.length > 0 && `stairs ${res.removed.stairs.join(', ')}`].filter(Boolean);
      return `deleted room ${tag}${went.length ? ` (${went.join(', ')} went with it)` : ''}. The rooms after it are numbered again.`;
    }
    case 'add_stair': {
      const upper = d.level || 1;
      const x = needInt(edit.x, 'x');
      const y = needInt(edit.y, 'y');
      const res = dm.addStair(d, upper, x + shift.x, y + shift.y);
      if (!res.ok) throw new ToolError(`no stairs at (${x},${y}): ${res.reason}`);
      const s = res.stair;
      const tag = (lv, id) => dm.roomTag(dm.floorView(d._model || d, lv).rooms[id]);
      return `added stairs ${s.letter} at (${x},${y}): room ${tag(s.upper, s.upperRoom)} on level ${s.upper} down to room ${tag(s.lower, s.lowerRoom)} on level ${s.lower}.`;
    }
    case 'move_stair':
    case 'remove_stair': {
      if (typeof edit.stair !== 'string' || !/^[A-Za-z]+$/.test(edit.stair)) throw new ToolError('"stair" must be the stairs\' letter, such as A.');
      const letter = edit.stair.toUpperCase();
      if (edit.type === 'remove_stair') {
        const res = dm.removeStair(d, letter);
        if (!res.ok) throw new ToolError(`cannot remove stairs ${letter}: ${res.reason}`);
        return `removed stairs ${letter} (they joined level ${res.stair.upper} and level ${res.stair.lower}).`;
      }
      const x = needInt(edit.x, 'x');
      const y = needInt(edit.y, 'y');
      const res = dm.moveStair(d, letter, x + shift.x, y + shift.y);
      if (!res.ok) throw new ToolError(`cannot move stairs ${letter} to (${x},${y}): ${res.reason}`);
      return `stairs ${letter} are now at (${x},${y}).`;
    }
    default:
      throw new ToolError(`"type" must be one of: door, add_door, remove_door, draw_hallway, delete_hallway, add_entrance, remove_entrance, renumber_room, name_room, add_room, move_room, delete_room, add_stair, move_stair, remove_stair.`);
  }
}

module.exports = { createTools, APP_DEFAULTS, SETTINGS, applyEdit, findOpening };
