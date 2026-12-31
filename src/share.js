/*
 * Getting a dungeon out of the app and back in: the text of a share link, the JSON file, file
 * names, and the line of details that goes under an exported picture.
 *
 * A share link holds everything needed to rebuild the same dungeon (the inputs, with the seed that
 * was actually used, even if the seed box was blank) and how the map is drawn (label position,
 * grid, room numbers, colors). It lives in the part of the address after "#", so it is never sent
 * to a server. It only holds what differs from the page's usual starting values (FORM_DEFAULTS for the inputs, the
 * usual look for the display), so a link reads like  #ent=2&shapes=rect,L&seed=482910337  and what it leaves out is the
 * usual. (A page that opens a link has to put the usual values back for everything the link leaves out: DM.formDefaults().)
 *
 * The edited dungeon is also kept on the device between visits (see encodeKept): the whole dungeon as it now is, with what the
 * page needs to tell, afterwards, what has been changed since it was built.
 *
 * Pure functions, no page, so they can be tested without a browser.
 */
(function () {
  const DM = (globalThis.DM = globalThis.DM || {});

  /**
   * The page's starting values, version by version. Every link names the version it was made with (v=N), and leaves out each
   * input that has that version's starting value, so a link is read with the starting values it was made with and keeps
   * building the same dungeon after the page's starting values change. A link with no version is version 1: links from before
   * versions were added, which used the version 1 values.
   *
   * To change a starting value: add a version at the end, naming only what changed, and change index.html (and the MCP server's
   * APP_DEFAULTS) to match, then pin the new version's links with `node tools/pin-links.js --add`. Never edit an earlier version:
   * links made with it would change. tests/run.js pins each version's starting values and links.
   */
  const VERSIONS = [
    {
      v: 1,
      values: {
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
        hallWidth: 1,
        levels: 1,
        levelStairs: 1,
        entrances: 1,
        edgeEntrancesOnly: true,
      },
    },
    { v: 2, date: '2026-11', changes: { hallWidth: 2 }, note: 'hallways start 2 squares (10 ft) wide' },
    // (no starting value changed: the generator did. Links from before it build short hallways that may bend: see BENDS_UNTIL)
    { v: 3, date: '2026-12', changes: {}, note: 'short hallways are straight, and shorter than Long Straight ones' },
    // (no starting value changed: a new input came in, Double doors. Links from before it have none: see DOUBLES_FROM)
    { v: 4, date: '2026-12', changes: {}, note: 'double doors into hallways 2 or more squares wide' },
    // (no starting value changed: room encounters use the roller's filled-in habitats. Links from before it don't: see HABITATS_FROM)
    { v: 5, date: '2026-12', changes: {}, note: 'room encounters use the filled-in habitats' },
    // (no starting value changed: the creatures of a room's encounter share a habitat, and beasts, oozes and plants carry no coins. Links from before it: see TOGETHER_FROM)
    { v: 6, date: '2026-12', changes: {}, note: 'creatures in a room encounter share a habitat, and beasts, oozes and plants carry no coins' },
    // (no starting value changed: the generator did. Links from before it have archways 1 square wide: see WIDE_ARCHWAYS_FROM)
    { v: 7, date: '2026-12', changes: {}, note: 'Double doors sets the width of open archways too' },
    // (no starting value changed: the generator did. Links from before it have a door between any two rooms that touch: see OPEN_DOORWAYS_FROM)
    { v: 8, date: '2026-12', changes: {}, note: 'Doors sets the doors between rooms too' },
    // (no starting value changed: the usual look did. Links from before it have no hatched edges unless they name them: see HATCHED_FROM)
    { v: 9, date: '2026-12', changes: {}, note: 'hatched edges start on' },
  ];
  const LINK_VERSION = VERSIONS[VERSIONS.length - 1].v;
  // links of this version and earlier were made when short hallways could bend round what was in the way: opening one builds
  // them that way (shortBends), so it builds what it built
  const BENDS_UNTIL = 2;
  // links from before this version were made when every door was a single door: opening one builds no double doors (doubleDoors
  // 'none'), so it builds what it built. From this version on, a link names Double doors only when it is not the usual.
  const DOUBLES_FROM = 4;
  const USUAL_DOUBLE_DOORS = 'less';
  // links from before this version rolled room encounters with D&D Beyond's habitats only: opening one rolls them that way
  // (encounter settings habitats false, for the dungeon and every room's own settings), so it rolls what it rolled
  const HABITATS_FROM = 5;
  // links from before this version could put creatures in one encounter that share none of the habitats picked, and gave beasts,
  // oozes and plants coins: opening one rolls them that way (encounter settings habitats true, in the same places)
  const TOGETHER_FROM = 6;
  // links from before this version were made when Double doors only counted openings with a door, and every open archway was 1
  // square wide: opening one builds them that way (narrowArchways), so it builds what it built
  const WIDE_ARCHWAYS_FROM = 7;
  // links from before this version were made when Doors was only about hallways, and a doorway between two rooms always had its
  // door: opening one builds them that way (closedDoorways), so it builds what it built. (On All there is no difference.)
  const OPEN_DOORWAYS_FROM = 8;
  // links from before this version were made when hatched edges started off: one that does not name them opens without them, so
  // it looks as it did. From this version on, a link names them only when they are off.
  const HATCHED_FROM = 9;

  /** The starting values of version v (the latest if v is unknown or newer than this page knows). */
  function startingValues(v = LINK_VERSION) {
    const out = {};
    for (const step of VERSIONS) {
      if (step.v > v) break;
      Object.assign(out, step.values || {}, step.changes || {});
    }
    for (const k of Object.keys(out)) if (Array.isArray(out[k])) out[k] = out[k].slice();
    return out;
  }

  /** What the page starts with (see index.html; tests/mcp.js checks these against it, and against the MCP server's own copy). */
  const FORM_DEFAULTS = startingValues(LINK_VERSION);

  /** A fresh copy of the page's starting values, to change as you like. */
  function formDefaults() {
    return { ...FORM_DEFAULTS, roomShapes: FORM_DEFAULTS.roomShapes.slice(), hallTypes: FORM_DEFAULTS.hallTypes.slice() };
  }

  /** Is this the usual value for the input? (Typed text counts: '12' is the usual 12. A list is the same whatever its order.) */
  function isUsual(name, value, usualValues = FORM_DEFAULTS) {
    const usual = usualValues[name];
    if (Array.isArray(usual)) return Array.isArray(value) && [...value].sort().join() === [...usual].sort().join();
    return String(value) === String(usual);
  }

  // [key in the link, name of the input]
  const NUMBERS = [
    ['rooms', 'roomCount'],
    ['size', 'avgRoomSize'],
    ['minw', 'minRoomWidth'],
    ['minl', 'minRoomLength'],
    ['var', 'sizeVariance'],
    ['ent', 'entrances'],
    ['rand', 'connectionRandomness'],
    ['hallw', 'hallWidth'],
    ['levels', 'levels'],
    ['lstairs', 'levelStairs'],
  ];

  // inputs that are fine on their own, used to check one value at a time (it takes a whole set to validate)
  const BASE = { roomCount: 12, avgRoomSize: 30, sizeVariance: 30, entrances: 2, connectionType: 'door', connectionRandomness: 0 };

  const MAX_DUNGEON_NAME = 60;

  /** A dungeon's name as it is kept: one line of text, no spaces round it, not too long ('' for anything that is not a name). */
  function cleanName(name) {
    const text = typeof name === 'string' ? name.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim() : '';
    return [...text].slice(0, MAX_DUNGEON_NAME).join('').trim();
  }

  const pair = (key, value) => `${key}=${encodeURIComponent(value).replace(/%2C/g, ',')}`;

  /**
   * The text for after the "#" of a link.
   * @param {object} state
   * @param {object} state.params   the dungeon's validated inputs (dungeon.params, which includes the seed)
   * @param {object} [state.display] { labelPosition, showGrid, showLabels, hatching, caveWalls, colors: { categoryId: '#rrggbb' } }
   * @param {object} [state.encounters] { settings, rerolls } (see src/encounters.js): only named when switched on
   * @param {object[]} [state.treasure] the treasure spots, as DM.treasureForLink gives them (see src/treasure.js)
   * @param {string} [state.name]  the dungeon's name, if it has one (it does not change the map, so it needs no link version)
   */
  function encodeShare({ params = {}, display = {}, encounters = null, treasure = null, name = '' } = {}) {
    // every link starts with the version of the starting values it leaves out (see VERSIONS)
    const parts = [`v=${LINK_VERSION}`];
    // an input is left out when it has the usual value (or none)
    // Building mode sets the overall layout, room shapes, spacing, hallway types and connections itself, so its links leave those out
    const BUILDING_SET = ['layout', 'roomShapes', 'spacing', 'hallTypes', 'connectionType'];
    const differs = (name) =>
      params[name] !== undefined && params[name] !== null && !isUsual(name, params[name]) &&
      !(params.building === true && BUILDING_SET.includes(name));
    for (const [key, name] of NUMBERS) {
      if (differs(name)) parts.push(pair(key, params[name]));
    }
    if (params.connectionType && differs('connectionType')) parts.push(pair('conn', params.connectionType));
    // short hallways that may bend (as before version 3): only from an older link, never chosen on the page
    if (params.shortBends === true) parts.push(pair('bend', 1));
    // open archways always 1 square wide (as before version 7): likewise
    if (params.narrowArchways === true) parts.push(pair('arch', 1));
    // a door in every doorway between rooms, whatever Doors says (as before version 8): likewise
    if (params.closedDoorways === true) parts.push(pair('dway', 1));
    if (typeof params.edgeEntrancesOnly === 'boolean' && differs('edgeEntrancesOnly')) parts.push(pair('edge', params.edgeEntrancesOnly ? 1 : 0));
    // building mode is off unless named; its footprint and circulation go with it
    if (params.building === true) {
      parts.push(pair('bld', 1));
      if (params.footprint && params.footprint !== 'rect') parts.push(pair('fp', params.footprint));
      if (params.circulation && params.circulation !== 'corridor') parts.push(pair('circ', params.circulation));
    }
    if (Array.isArray(params.roomShapes) && differs('roomShapes')) parts.push(pair('shapes', params.roomShapes.join(',')));
    if (Array.isArray(params.hallTypes) && differs('hallTypes')) parts.push(pair('halls', params.hallTypes.join(',')));
    if (params.hallDoors && differs('hallDoors')) parts.push(pair('doors', params.hallDoors));
    if (params.doubleDoors && params.doubleDoors !== USUAL_DOUBLE_DOORS) parts.push(pair('dbl', params.doubleDoors));
    if (params.spacing && differs('spacing')) parts.push(pair('spacing', params.spacing));
    if (params.layout && differs('layout')) parts.push(pair('layout', params.layout));
    if (params.seed !== undefined && params.seed !== null && String(params.seed) !== '') parts.push(pair('seed', params.seed));
    if (cleanName(name)) parts.push(pair('name', cleanName(name)));
    // the encounters in the rooms (see src/encounters.js): they do not change the map
    if (DM.encodeEncounters) for (const [key, value] of DM.encodeEncounters(encounters)) parts.push(pair(key, value));
    if (DM.encodeTreasure) for (const [key, value] of DM.encodeTreasure(treasure)) parts.push(pair(key, value));

    // how it is drawn: only what is not the usual
    if (display.labelPosition && display.labelPosition !== 'inside') parts.push(pair('label', display.labelPosition));
    if (display.showGrid === false) parts.push(pair('grid', 0));
    if (display.showLabels === false) parts.push(pair('nums', 0));
    if (display.hatching === false) parts.push(pair('hatch', 0));
    if (display.caveWalls === true) parts.push(pair('cave', 1));
    const defaults = DM.defaultColors ? DM.defaultColors() : {};
    for (const [id, hex] of Object.entries(display.colors || {})) {
      if (Object.prototype.hasOwnProperty.call(defaults, id) && DM.isHexColor(hex) && hex.toLowerCase() !== defaults[id]) parts.push(pair(`color.${id}`, hex.slice(1).toLowerCase()));
    }
    return parts.join('&');
  }

  /**
   * Read a link's text (with or without the "#") back into settings. Never throws: anything it
   * cannot make sense of (a missing key, a value out of range, a name it does not know) is left
   * out, so the page falls back to its usual value for it.
   * @returns {{ form: object, display: object, hasSettings: boolean }}
   *   form: the inputs found, as generateDungeon takes them (roomCount, ..., roomShapes, hallTypes, seed). Only the inputs the
   *   link names: the rest have their usual values (DM.formDefaults()).
   *   display: { labelPosition?, showGrid?, showLabels?, hatching?, caveWalls?, colors: { categoryId: '#rrggbb' } }
   */
  /**
   * Read a link (or kept settings) back into the inputs it names.
   * For a link, an input it leaves out had its version's starting value: where that differs from today's, the form gets the
   * link's value, so the link builds what it built when it was made. Kept settings are what the page was set to, not a promise of
   * a dungeon, so with `kept` an input left at its starting value takes today's (only what was changed is kept).
   * @returns {{ form, display, encounters, hasSettings, version, newer, tileMode }}  newer: made by a later version of the page than this one;
   *   tileMode: made with Tile mode, removed in December 2026, so it builds an ordinary dungeon and the page says so;
   *   encounters: { settings, rerolls } when the link switches encounters on, else null; treasure: the treasure spots it names;
   *   name: the dungeon's name, or ''
   */
  function decodeShare(text, { kept = false } = {}) {
    const form = {};
    const display = { colors: {} };
    let q;
    try {
      q = new URLSearchParams(String(text || '').replace(/^[#?]/, ''));
    } catch (err) {
      return { form, display, encounters: null, treasure: [], name: '', hasSettings: false, version: 1, newer: false, tileMode: false };
    }
    const vText = q.get('v');
    const version = vText !== null && /^\d{1,4}$/.test(vText) && Number(vText) >= 1 ? Number(vText) : 1;
    // accept a value only if the generator accepts it (checked on its own, among inputs that are fine)
    const accept = (name, value) => {
      const errors = DM.validateParams({ ...BASE, [name]: value }).errors;
      if (errors[name] === undefined) form[name] = value;
    };

    for (const [key, name] of NUMBERS) {
      const value = q.get(key);
      if (value !== null && /^\d{1,4}$/.test(value)) accept(name, Number(value));
    }
    if (q.get('conn') !== null) accept('connectionType', q.get('conn'));
    if (q.get('doors') !== null) accept('hallDoors', q.get('doors'));
    if (q.get('dbl') !== null) accept('doubleDoors', q.get('dbl'));
    if (q.get('spacing') !== null) accept('spacing', q.get('spacing'));
    if (q.get('layout') !== null) accept('layout', q.get('layout'));
    if (q.get('shapes') !== null) accept('roomShapes', q.get('shapes').split(',').filter(Boolean));
    if (q.get('halls') !== null) accept('hallTypes', q.get('halls').split(',').filter(Boolean));
    if (q.get('edge') === '1' || q.get('edge') === '0') form.edgeEntrancesOnly = q.get('edge') === '1';
    if (q.get('bend') === '1') form.shortBends = true;
    if (q.get('arch') === '1') form.narrowArchways = true;
    if (q.get('dway') === '1') form.closedDoorways = true;
    if (q.get('bld') === '1') {
      form.building = true;
      form.footprint = q.get('fp') || 'rect';
      form.circulation = q.get('circ') || 'corridor';
    }
    const seed = q.get('seed');
    if (seed !== null && seed.trim() !== '' && seed.length <= 100) form.seed = seed;

    const label = q.get('label');
    if (label !== null && DM.LABEL_POSITIONS && DM.LABEL_POSITIONS.includes(label)) display.labelPosition = label;
    if (q.get('grid') === '0' || q.get('grid') === '1') display.showGrid = q.get('grid') === '1';
    if (q.get('nums') === '0' || q.get('nums') === '1') display.showLabels = q.get('nums') === '1';
    if (q.get('hatch') === '0' || q.get('hatch') === '1') display.hatching = q.get('hatch') === '1';
    if (q.get('cave') === '1') display.caveWalls = true;
    for (const cat of DM.COLOR_CATEGORIES || []) {
      const hex = q.get(`color.${cat.id}`);
      if (hex !== null && /^[0-9a-f]{6}$/i.test(hex)) display.colors[cat.id] = `#${hex.toLowerCase()}`;
    }

    const encounters = DM.decodeEncounters ? DM.decodeEncounters(q) : null;
    const hasSettings = Object.keys(form).length > 0 || Object.keys(display).some((k) => k !== 'colors') || Object.keys(display.colors).length > 0 || !!encounters;
    // an input the link left out had the starting value of the link's version; where that is not today's, say so in the form
    if (hasSettings && !kept && version <= BENDS_UNTIL) form.shortBends = true;
    if (hasSettings && !kept && version < DOUBLES_FROM && form.doubleDoors === undefined) form.doubleDoors = 'none';
    if (hasSettings && !kept && version < WIDE_ARCHWAYS_FROM && form.doubleDoors !== 'none') form.narrowArchways = true;
    if (hasSettings && !kept && version < OPEN_DOORWAYS_FROM && (form.hallDoors || startingValues(version).hallDoors) !== 'all') form.closedDoorways = true;
    if (hasSettings && !kept && version < HATCHED_FROM && display.hatching === undefined) display.hatching = false;
    if (encounters && !kept && version < TOGETHER_FROM) {
      for (const s of [encounters.settings, ...Object.values(encounters.rooms || {})]) s.habitats = version >= HABITATS_FROM && s.habitats !== false;
    }
    if (hasSettings && !kept) {
      const then = startingValues(version);
      for (const [name, value] of Object.entries(then)) {
        if (form[name] === undefined && !isUsual(name, value)) form[name] = Array.isArray(value) ? value.slice() : value;
      }
    }
    return { form, display, encounters, treasure: DM.decodeTreasure ? DM.decodeTreasure(q) : [], name: cleanName(q.get('name')), hasSettings, version, newer: version > LINK_VERSION, tileMode: q.get('tile') === '1' };
  }

  const KEPT_VERSION = 1;

  const isFloor = (f) => !!f && typeof f === 'object' && ['rooms', 'halls', 'connections', 'entrances'].every((k) => Array.isArray(f[k]));

  /**
   * The text that keeps a dungeon on this device: { dungeon, asBuilt, floors, builtMs }. `asBuilt` and `floors` are the page's record of
   * the dungeon as it was built (DM.editState), so that a dungeon brought back still knows it has been edited.
   */
  function encodeKept({ dungeon, asBuilt, floors, builtMs }) {
    return JSON.stringify({ v: KEPT_VERSION, dungeon, asBuilt, floors, builtMs: Number(builtMs) || 0 });
  }

  /** What encodeKept made, or null if the text is not that (nothing kept, damaged, or from a different version of the page). */
  function decodeKept(text) {
    if (typeof text !== 'string' || text === '') return null;
    let kept;
    try {
      kept = JSON.parse(text);
    } catch (err) {
      return null;
    }
    if (!kept || kept.v !== KEPT_VERSION || typeof kept.asBuilt !== 'string' || !Array.isArray(kept.floors) || !kept.floors.every((f) => typeof f === 'string')) return null;
    const d = kept.dungeon;
    if (!isFloor(d) || !Number.isInteger(d.width) || !Number.isInteger(d.height) || d.width < 1 || d.height < 1) return null;
    if (d.levels > 1 && !(Array.isArray(d.floors) && d.floors.length === d.levels - 1 && d.floors.every(isFloor) && Array.isArray(d.stairs))) return null;
    return { dungeon: d, asBuilt: kept.asBuilt, floors: kept.floors, builtMs: Number.isFinite(kept.builtMs) ? kept.builtMs : 0 };
  }

  const fileSafe = (text, length) =>
    text
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, length);

  /**
   * A file name for an export, made safe: a dungeon with a name has it, such as "The-Sunken-Crypt.png", and one without has its
   * seed, "dungeon-482910337.png". `kind` tells one file of a dungeon from another: "The-Sunken-Crypt-treasure.md" or
   * "treasure-482910337.md". The players' kind is 'player', which never has the seed: "dungeon-player.png".
   */
  function exportFileName(dungeon, extension, kind = '') {
    // (letters lose their accents; an apostrophe goes, so that "Rocko's Hall" is "Rockos-Hall")
    const name = fileSafe(cleanName(dungeon && dungeon.name).normalize('NFD').replace(/[\u0300-\u036f'\u2019]/g, ''), 60);
    if (name) return `${name}${kind && `-${kind}`}.${extension}`;
    if (kind === 'player') return `dungeon-player.${extension}`;
    const seed = fileSafe(String(dungeon && dungeon.seed !== undefined ? dungeon.seed : ''), 40);
    return `${kind || 'dungeon'}-${seed || 'map'}.${extension}`;
  }

  const floorsOf = (d) => [d, ...(d.floors || [])];

  /**
   * What the players can walk to without finding a secret door: for each level, a Set of the rooms and hallways (the objects
   * themselves). It starts at every entrance (or, in a dungeon with none, at the lowest numbered room of the first level that has
   * rooms) and goes through every opening but a secret door, and up and down the stairs. A locked door does not stop it: the
   * players see that door. So a room with two ways in, one of them secret, is found by the other.
   */
  function openAreas(dungeon) {
    const floors = floorsOf(dungeon);
    const key = (x, y) => `${x},${y}`;
    const at = floors.map((f) => {
      const map = new Map();
      for (const area of [...f.rooms, ...f.halls]) for (const [x, y] of area.cells) map.set(key(x, y), area);
      return map;
    });
    const next = new Map(); // an area -> the areas beside it, as [level index, area]
    const link = (i, a, j, b) => {
      if (!a || !b) return;
      for (const [from, to] of [[a, [j, b]], [b, [i, a]]]) next.set(from, [...(next.get(from) || []), to]);
    };
    const { DX, DY } = DM.DIRS;
    floors.forEach((f, i) => {
      for (const c of f.connections) {
        for (const o of c.openings) if (o.style !== 'secret') link(i, at[i].get(key(o.x, o.y)), i, at[i].get(key(o.x + DX[o.d], o.y + DY[o.d])));
      }
    });
    for (const s of dungeon.stairs || []) {
      if (at[s.upper - 1] && at[s.lower - 1]) link(s.upper - 1, at[s.upper - 1].get(key(s.x, s.y)), s.lower - 1, at[s.lower - 1].get(key(s.x, s.y)));
    }
    let todo = floors.flatMap((f, i) => f.entrances.map((e) => [i, at[i].get(key(e.x, e.y))])).filter(([, area]) => area);
    if (todo.length === 0) {
      const i = floors.findIndex((f) => f.rooms.length > 0);
      if (i >= 0) todo = [[i, floors[i].rooms.reduce((a, b) => (b.label < a.label ? b : a))]];
    }
    const seen = floors.map(() => new Set());
    while (todo.length > 0) {
      const [i, area] = todo.pop();
      if (seen[i].has(area)) continue;
      seen[i].add(area);
      todo.push(...(next.get(area) || []));
    }
    return seen;
  }

  /** How many rooms the player version leaves out, on every level. */
  function hiddenRooms(dungeon) {
    const seen = openAreas(dungeon);
    return floorsOf(dungeon).reduce((n, f, i) => n + f.rooms.filter((r) => !seen[i].has(r)).length, 0);
  }

  /**
   * A copy of the dungeon that is safe to show the players. Rooms and hallways that can only be reached through a secret door are
   * not in it, and nothing says they are missing: no room has a number or a name (the dungeon keeps its own, as a title), the map is only as big as what is left, and the
   * seed and the settings (which build the whole dungeon) are gone. Nor does it have treasure, secrets or encounters; a secret
   * door is only wall, and a locked door an ordinary door. The dungeon itself is not touched. A level with nothing left has no rooms.
   */
  function playerVersion(dungeon) {
    const d = JSON.parse(JSON.stringify(dungeon));
    const seen = openAreas(d);
    const floors = floorsOf(d);
    for (const key of ['seed', 'params', 'building']) delete d[key];
    const cellsOf = (area) => new Set(area.cells.map(([x, y]) => `${x},${y}`));
    const { DX, DY } = DM.DIRS;
    floors.forEach((f, i) => {
      for (const key of ['encounters', 'stats', 'warnings']) delete f[key];
      f.rooms = f.rooms.filter((r) => seen[i].has(r));
      f.halls = f.halls.filter((h) => seen[i].has(h));
      f.rooms.forEach((r, id) => {
        r.id = id;
        for (const key of ['label', 'name', 'treasure', 'encounter']) delete r[key];
      });
      f.halls.forEach((h, id) => (h.id = id));
      const squares = f.rooms.map(cellsOf);
      const hallSquares = f.halls.map(cellsOf);
      const find = (list, x, y) => list.findIndex((set) => set.has(`${x},${y}`));
      f.entrances.forEach((e) => (e.room = find(squares, e.x, e.y)));
      // the connections name only what is left (a hallway goes on past a secret door, and must not say to where)
      f.connections = f.connections.filter((c) => {
        const rooms = new Set();
        let hall = -1;
        c.openings = c.openings.filter((o) => {
          if (o.style === 'secret') return false;
          const sides = [[o.x, o.y], [o.x + DX[o.d], o.y + DY[o.d]]];
          const inRooms = sides.map(([x, y]) => find(squares, x, y));
          const inHalls = sides.map(([x, y]) => find(hallSquares, x, y));
          if (sides.some((_, k) => inRooms[k] < 0 && inHalls[k] < 0)) return false;
          if (o.style === 'locked') o.style = 'door';
          if (o.room !== undefined) o.room = inRooms[0] >= 0 ? inRooms[0] : inRooms[1];
          inRooms.filter((id) => id >= 0).forEach((id) => rooms.add(id));
          hall = Math.max(hall, ...inHalls);
          return true;
        });
        c.rooms = [...rooms];
        if (c.hall !== undefined && c.hall !== null) c.hall = hall;
        return c.openings.length > 0;
      });
      f.connections.forEach((c, id) => (c.id = id));
      for (const h of f.halls) {
        const own = f.connections.filter((c) => c.hall === h.id);
        h.rooms = [...new Set(own.flatMap((c) => c.rooms))];
        h.connection = own.length ? own[0].id : null;
      }
    });
    if (d.stairs) {
      const roomAt = (level, s) => floors[level - 1].rooms.findIndex((r) => r.cells.some(([x, y]) => x === s.x && y === s.y));
      d.stairs = d.stairs.map((s) => ({ ...s, upperRoom: roomAt(s.upper, s), lowerRoom: roomAt(s.lower, s) })).filter((s) => s.upperRoom >= 0 && s.lowerRoom >= 0);
      d.stairs.forEach((s, i) => Object.assign(s, { id: i, letter: DM.stairLetter(i) })); // (a missing letter would tell)
    }
    // levels with nothing left, below the last one the players can reach, are not there at all
    while (d.floors && d.floors.length > 0 && d.floors[d.floors.length - 1].rooms.length === 0) d.floors.pop();
    if (d.floors) {
      d.levels = d.floors.length + 1;
      if (d.levels === 1) for (const key of ['floors', 'levels', 'stairs']) delete d[key];
    }
    fitToWhatIsLeft(d);
    return d;
  }

  /** Make the map as big as its rooms and hallways, on every level together (so that the stairs stay over each other). */
  function fitToWhatIsLeft(d) {
    const floors = floorsOf(d);
    const cells = floors.flatMap((f) => [...f.rooms, ...f.halls].flatMap((area) => area.cells));
    if (cells.length === 0) return;
    const span = (k) => cells.reduce(([lo, hi], c) => [Math.min(lo, c[k]), Math.max(hi, c[k])], [Infinity, -Infinity]);
    const [x0, x1] = span(0);
    const [y0, y1] = span(1);
    for (const f of floors) {
      DM.moveFloor(f, -x0, -y0);
      f.width = x1 - x0 + 1;
      f.height = y1 - y0 + 1;
    }
    for (const s of d.stairs || []) {
      s.x -= x0;
      s.y -= y0;
    }
  }

  /** How many secret doors the dungeon has, on every level. */
  function secretDoors(dungeon) {
    return floorsOf(dungeon).flatMap((f) => f.connections.flatMap((c) => c.openings)).filter((o) => o.style === 'secret').length;
  }

  /** The dungeon as JSON text, with each part (rooms, halls, ...) on its own line. */
  function dungeonJson(dungeon) {
    const lines = Object.keys(dungeon).map((key) => `  ${JSON.stringify(key)}: ${JSON.stringify(dungeon[key])}`);
    return `{\n${lines.join(',\n')}\n}\n`;
  }

  /** The line of details under an exported picture. */
  function exportCaption(dungeon) {
    const ft = (n) => n * dungeon.cellSizeFt;
    const rooms = dungeon.rooms.length;
    const seed = dungeon.seed === undefined ? '' : `Seed ${dungeon.seed} · `; // (the player version has none)
    return `${seed}${rooms} ${rooms === 1 ? 'room' : 'rooms'} · ${dungeon.width}×${dungeon.height} squares (${ft(dungeon.width)}×${ft(dungeon.height)} ft)`;
  }

  DM.FORM_DEFAULTS = FORM_DEFAULTS;
  DM.formDefaults = formDefaults;
  DM.LINK_VERSION = LINK_VERSION;
  DM.LINK_VERSIONS = VERSIONS;
  DM.startingValues = startingValues;
  DM.encodeShare = encodeShare;
  DM.decodeShare = decodeShare;
  DM.encodeKept = encodeKept;
  DM.decodeKept = decodeKept;
  DM.MAX_DUNGEON_NAME = MAX_DUNGEON_NAME;
  DM.cleanName = cleanName;
  DM.exportFileName = exportFileName;
  DM.playerVersion = playerVersion;
  DM.hiddenRooms = hiddenRooms;
  DM.secretDoors = secretDoors;
  DM.dungeonJson = dungeonJson;
  DM.exportCaption = exportCaption;
})();
