/*
 * Encounters in the rooms: each room can have an encounter from the Encounter Roller
 * (github.com/bmg50barrett/duckweeds-encounter-roller).
 *
 * The roller is not part of this app: it has its own repo, and its monster catalog is its own. The page and the MCP server
 * load the roller's headless build (dist/encounters.js, which defines
 * `Encounters`) from the user's own copy, and these functions are handed it as `E`. Without it, everything else works as
 * before: the settings are kept, and a dungeon that already has encounters (in its data, or kept on this device) still shows them.
 *
 * Encounters never change the map. Each room's roll has a seed of its own, made from the dungeon's seed, the room's level and
 * id, and how many times that room has been rerolled, so the same dungeon with the same encounter settings gets the same
 * encounters. A share link holds the settings and the rerolls (see encodeEncounters). Settings are used only when rooms are
 * rolled (Reroll, Reroll all, or a new dungeon), so rooms can be rolled with different settings: the dungeon keeps the
 * settings of its last Reroll all, and a room rerolled with others keeps those (`dungeon.encounters.rooms`).
 * Each room's result is kept on the room (`room.encounter`), so the JSON file and a kept dungeon have them as rolled, whatever happens to the roller later.
 *
 * Pure functions, no page, so they can be tested without a browser (with a stand-in roller).
 */
(function () {
  const DM = (globalThis.DM = globalThis.DM || {});

  // How likely a room is to have an encounter: the roller's 1d6 encounter check, by its area danger.
  const CHANCES = [
    { id: 'wilderness', key: 'w', name: 'Wilderness', odds: '1 in 6', needs: 6 },
    { id: 'dangerous', key: 'd', name: 'Dangerous', odds: '1 in 3', needs: 5 },
    { id: 'treacherous', key: 't', name: 'Treacherous', odds: '1 in 2', needs: 4 },
    { id: 'certain', key: 'c', name: 'Every room', odds: 'every room', needs: 1 },
  ];
  const DIFFICULTIES = [
    { id: 'low', key: 'l', name: 'Low' },
    { id: 'moderate', key: 'm', name: 'Moderate' },
    { id: 'high', key: 'h', name: 'High' },
  ];

  /**
   * The settings a page starts with: off, a party of four at level 3, any difficulty, a 1 in 3 chance per room, no faction,
   * the roller's Random encounter table (group shapes, as in its Single encounter mode) and every creature type and habitat.
   * `difficulty` is one difficulty id or several joined by + (each room picks one of them, from its own seed); `table` is one
   * of the roller's tables (shapes, crypt, underdark, ...); `types` keeps encounters to those creature types (none: every
   * type); `books` is the source books creatures come from, as the roller's own short code for a set of them (the books part of
   * its seed codes, see encounterBooks), '' for the ones the roller starts with; `env` is a habitat such as underdark, or several joined by + (any of them), ('' for any). `habitats`: rolls use the
   * roller's filled-in habitats (for creatures D&D Beyond lists none for). 3: and the creatures of a group share one of the habitats
   * picked, and individual loot goes by the rules that came with that (Nilbogs count as goblinoids; beasts, oozes and plants
   * carry no coins). true: links of version 5, from before 3. false: links from before version 5 (see share.js), without the
   * filled-in habitats. Rooms rolled with an older value keep it, so they roll what they rolled; a change in the Encounters
   * column goes back to 3.
   */
  const ENCOUNTER_DEFAULTS = Object.freeze({ on: false, party: [3, 3, 3, 3], difficulty: 'low+moderate+high', chance: 'dangerous', zone: 'neutral', gang: 'kingless', table: 'shapes', types: [], env: '', books: '', habitats: 3 });
  // The difficulty a link (or a room's settings code) means when it names none: Moderate, the starting difficulty before
  // several could be picked. Kept so every older link rolls the same rooms.
  const LINK_DIFFICULTY = 'moderate';
  /** A difficulty (one id, or several joined by +) in Low, Moderate, High order, or null if any part is not one. */
  function cleanDifficulty(v) {
    if (typeof v !== 'string') return null;
    const want = v.split('+');
    if (!want.length || want.some((x) => !DIFFICULTIES.some((d) => d.id === x))) return null;
    return DIFFICULTIES.filter((d) => want.includes(d.id)).map((d) => d.id).join('+');
  }
  const difficultyKeys = (v) => v.split('+').map((id) => DIFFICULTIES.find((x) => x.id === id).key).join('');
  /** The difficulty that link keys (like m, or lh) name, or Moderate when they are not valid (as before several could be picked). */
  const difficultyFromKeys = (keys) => {
    const ids = [...String(keys)].map((k) => (DIFFICULTIES.find((x) => x.key === k) || {}).id);
    return ids.length && ids.every(Boolean) ? cleanDifficulty(ids.join('+')) : LINK_DIFFICULTY;
  };
  const ENV_RE = /^[a-z]{2,20}(\+[a-z]{2,20}){0,19}$/;
  // The table a link (or a room's settings code) means when it names none: the roller's Countryside table (key coville), the
  // starting table before Wilderness. Kept so every older link rolls the same rooms; a link names any other table.
  const LINK_TABLE = 'coville';
  const encounterDefaults = () => ({ ...ENCOUNTER_DEFAULTS, party: ENCOUNTER_DEFAULTS.party.slice(), types: [] });
  const BOOKS_RE = /^[1-9a-z][0-9a-z]{0,11}$/;
  const TYPE_RE = /^[a-z]{2,20}$/;

  const NAME_RE = /^[a-z][a-z0-9_-]{0,23}$/;
  // The roller's Random monsters and Random encounter (group shapes) tables: no theme, so the creature types are the player's
  // to pick. Any other table (theme, from an older link) picks its own creatures, and the creature types are kept in the
  // settings but not used.
  const RANDOM_TABLE = 'random';
  const SHAPES_TABLE = 'shapes';
  /** The creature types a roll with these (clean) settings keeps to: none (every type) unless the table has no theme. */
  const typesInUse = (s) => (s.table === RANDOM_TABLE || s.table === SHAPES_TABLE ? s.types : []); // a zone or gang key (the lists themselves are the roller's)

  /** Settings cleaned up: anything missing or not valid takes its starting value. */
  function cleanSettings(s = {}) {
    const out = encounterDefaults();
    if (s.on === true) out.on = true;
    if (Array.isArray(s.party) && s.party.length >= 1 && s.party.length <= 12 && s.party.every((n) => Number.isInteger(n) && n >= 1 && n <= 20)) out.party = s.party.slice();
    if (cleanDifficulty(s.difficulty)) out.difficulty = cleanDifficulty(s.difficulty);
    if (CHANCES.some((c) => c.id === s.chance)) out.chance = s.chance;
    if (typeof s.zone === 'string' && NAME_RE.test(s.zone)) out.zone = s.zone;
    if (typeof s.gang === 'string' && NAME_RE.test(s.gang)) out.gang = s.gang;
    if (typeof s.table === 'string' && NAME_RE.test(s.table)) out.table = s.table;
    if (typeof s.env === 'string' && (s.env === '' || ENV_RE.test(s.env))) out.env = [...new Set(s.env.split('+'))].filter(Boolean).sort().join('+');
    if (Array.isArray(s.types) && s.types.length <= 20 && s.types.every((t) => typeof t === 'string' && TYPE_RE.test(t))) out.types = [...new Set(s.types)].sort();
    if (typeof s.books === 'string' && BOOKS_RE.test(s.books)) out.books = s.books;
    if (s.habitats === false || s.habitats === true) out.habitats = s.habitats;
    return out;
  }

  // The roller's code for a set of books is a number with a bit for each of its BOOKS, in base 36, and its list only ever grows, so
  // a code keeps its meaning. It is made and read by the roller itself.
  const usualBooks = (E) => (E.BOOKS || []).filter((b) => b[2]).map((b) => b[0]);
  /** The books (the roller's keys) that a `books` setting names, or the roller's starting ones when it names none it knows. */
  function encounterBooks(E, code) {
    let books = [];
    try {
      if (code) books = E.decodeSeed(`C1.3.1100..${code}.1.`).s.b;
    } catch (err) {
      // (not a code this roller can read)
    }
    return books.length ? books : usualBooks(E);
  }
  /** The `books` setting for a set of books: '' for the roller's starting ones (in any order). */
  function encounterBooksCode(E, books) {
    const of = (list) => E.roll({ books: list, seed: 1 }).code.split('.')[4];
    return of(books) === of(usualBooks(E)) ? '' : of(books);
  }

  /** Party levels typed as text ("3, 3, 4" or "3 3 4") to a list, or null if they are not 1 to 12 levels from 1 to 20. */
  function parseParty(text) {
    const parts = String(text || '').split(/[\s,;/-]+/).filter(Boolean);
    if (parts.length < 1 || parts.length > 12 || !parts.every((p) => /^\d{1,2}$/.test(p))) return null;
    const levels = parts.map(Number);
    return levels.every((n) => n >= 1 && n <= 20) ? levels : null;
  }

  // ---- in a link ----------------------------------------------------------------------------------------------------
  // enc=1 switches encounters on; the rest only when not the starting value: encp (party, like 3-3-4), encd (l, m, h),
  // enca (w, d, t, c), encz (zone), encg (gang), enct (the roller's 2d6 table; none means Countryside, key coville, see LINK_TABLE), ency (creature types, by commas; only with the Random monsters table), encv
  // (environment), encb (source books, see encounterBooks; none means the roller's starting ones), ench (0 or 1: rolled with older habitat rules, `habitats` false or true, from links before version 5 or 6, see share.js), encr
  // (rerolls: level-id.count, by commas) and encs (rooms rolled with other settings: level-id~code, by commas, the code as
  // settingsCode makes it) and encl (loot rolled in rooms: level-id.<i or h><times>, by commas, i individual and h hoard,
  // see rollTreasure) and encx (rooms whose encounter was removed: level-id, by commas, see removeEncounter). Pages from before encounters
  // ignore these keys, and nothing about the dungeon itself changes, so no link version is needed.

  /** The link pairs for the encounters, or [] when they are off. */
  function encodeEncounters(enc) {
    if (!enc || !enc.settings || enc.settings.on !== true) return [];
    const s = cleanSettings(enc.settings);
    const d = ENCOUNTER_DEFAULTS;
    const parts = [['enc', '1']];
    if (s.party.join('-') !== d.party.join('-')) parts.push(['encp', s.party.join('-')]);
    if (s.difficulty !== LINK_DIFFICULTY) parts.push(['encd', difficultyKeys(s.difficulty)]);
    if (s.chance !== d.chance) parts.push(['enca', CHANCES.find((x) => x.id === s.chance).key]);
    if (s.zone !== d.zone) parts.push(['encz', s.zone]);
    if (s.gang !== d.gang) parts.push(['encg', s.gang]);
    if (s.table !== LINK_TABLE) parts.push(['enct', s.table]);
    if (typesInUse(s).length) parts.push(['ency', s.types.join(',')]);
    if (s.env) parts.push(['encv', s.env]);
    if (s.books) parts.push(['encb', s.books]);
    if (s.habitats !== d.habitats) parts.push(['ench', s.habitats ? '1' : '0']);
    const rerolls = Object.entries(enc.rerolls || {}).filter(([k, n]) => /^\d+-\d+$/.test(k) && Number.isInteger(n) && n > 0);
    if (rerolls.length) parts.push(['encr', rerolls.sort(([a], [b]) => byRoomKey(a, b)).map(([k, n]) => `${k}.${n}`).join(',')]);
    const rooms = Object.entries(enc.rooms || {}).filter(([k]) => /^\d+-\d+$/.test(k));
    if (rooms.length) parts.push(['encs', rooms.sort(([a], [b]) => byRoomKey(a, b)).map(([k, o]) => `${k}~${settingsCode(o)}`).join(',')]);
    const loot = Object.entries(cleanTreasure(enc.treasure));
    if (loot.length) parts.push(['encl', loot.sort(([a], [b]) => byRoomKey(a, b)).map(([k, t]) => `${k}.${t.kind === 'hoard' ? 'h' : 'i'}${t.n}`).join(',')]);
    const removed = cleanRemoved(enc.removed);
    if (removed.length) parts.push(['encx', removed.join(',')]);
    return parts;
  }

  /** The encounters a link names ({ settings, rerolls }), or null when it names none. Never throws: what is not valid is left out. */
  function decodeEncounters(q) {
    if (q.get('enc') !== '1') return null;
    const s = { on: true };
    const party = q.get('encp');
    if (party !== null) s.party = parseParty(party);
    const pick = (list, key) => (list.find((x) => x.key === key) || {}).id;
    s.difficulty = q.get('encd') !== null ? difficultyFromKeys(q.get('encd')) : LINK_DIFFICULTY;
    if (q.get('enca') !== null) s.chance = pick(CHANCES, q.get('enca'));
    if (q.get('encz') !== null) s.zone = q.get('encz');
    if (q.get('encg') !== null) s.gang = q.get('encg');
    s.table = q.get('enct') !== null ? q.get('enct') : LINK_TABLE;
    if (q.get('ency') !== null) s.types = q.get('ency').split(',').filter(Boolean);
    if (q.get('encv') !== null) s.env = q.get('encv');
    if (q.get('encb') !== null) s.books = q.get('encb');
    if (q.get('ench') === '0' || q.get('ench') === '1') s.habitats = q.get('ench') === '1';
    const rerolls = {};
    for (const item of String(q.get('encr') || '').split(',')) {
      const m = /^(\d{1,2}-\d{1,4})\.(\d{1,3})$/.exec(item);
      if (m && Number(m[2]) > 0) rerolls[m[1]] = Number(m[2]);
    }
    const out = { settings: cleanSettings(s), rerolls };
    const rooms = {};
    for (const item of String(q.get('encs') || '').split(',')) {
      const m = /^(\d{1,2}-\d{1,4})~([a-z0-9_.+-]{0,400})$/.exec(item);
      if (m) rooms[m[1]] = parseSettingsCode(m[2]);
    }
    if (Object.keys(rooms).length) out.rooms = rooms;
    const treasure = {};
    for (const item of String(q.get('encl') || '').split(',')) {
      const m = /^(\d{1,2}-\d{1,4})\.([ih])(\d{1,3})$/.exec(item);
      if (m && Number(m[3]) > 0) treasure[m[1]] = { kind: m[2] === 'h' ? 'hoard' : 'individual', n: Number(m[3]) };
    }
    if (Object.keys(treasure).length) out.treasure = treasure;
    const removed = cleanRemoved(String(q.get('encx') || '').split(','));
    if (removed.length) out.removed = removed;
    return out;
  }

  /**
   * Settings as one short code for a room in a link, only what is not the starting value, by dots: p (party, like p5-5-4),
   * d and a (difficulty and chance keys), z (zone), g (gang), t (table; none means LINK_TABLE), y (creature types, by _), v (environment), b (source books),
   * h (0 or 1: older habitat rules, as ench).
   */
  function settingsCode(settings) {
    const s = cleanSettings(settings);
    const d = ENCOUNTER_DEFAULTS;
    const parts = [];
    if (s.party.join('-') !== d.party.join('-')) parts.push(`p${s.party.join('-')}`);
    if (s.difficulty !== LINK_DIFFICULTY) parts.push(`d${difficultyKeys(s.difficulty)}`);
    if (s.chance !== d.chance) parts.push(`a${CHANCES.find((x) => x.id === s.chance).key}`);
    if (s.zone !== d.zone) parts.push(`z${s.zone}`);
    if (s.gang !== d.gang) parts.push(`g${s.gang}`);
    if (s.table !== LINK_TABLE) parts.push(`t${s.table}`);
    if (typesInUse(s).length) parts.push(`y${s.types.join('_')}`);
    if (s.env) parts.push(`v${s.env}`);
    if (s.books) parts.push(`b${s.books}`);
    if (s.habitats !== d.habitats) parts.push(s.habitats ? 'h1' : 'h0');
    return parts.join('.');
  }
  /** The settings a code from settingsCode names (switched on). What is not valid takes its starting value. */
  function parseSettingsCode(code) {
    const s = { on: true, table: LINK_TABLE, difficulty: LINK_DIFFICULTY };
    const pick = (list, key) => (list.find((x) => x.key === key) || {}).id;
    for (const part of String(code || '').split('.').filter(Boolean)) {
      const v = part.slice(1);
      switch (part[0]) {
        case 'p': s.party = parseParty(v); break;
        case 'd': s.difficulty = difficultyFromKeys(v); break;
        case 'a': s.chance = pick(CHANCES, v); break;
        case 'z': s.zone = v; break;
        case 'g': s.gang = v; break;
        case 't': s.table = v; break;
        case 'y': s.types = v.split('_').filter(Boolean); break;
        case 'v': s.env = v; break;
        case 'b': s.books = v; break;
        case 'h': if (v === '0' || v === '1') s.habitats = v === '1'; break;
        default: break;
      }
    }
    return cleanSettings(s);
  }
  /** Do two sets of settings roll the same (switched on or not)? */
  const sameSettings = (a, b) => settingsCode(a) === settingsCode(b);

  // ---- rolling --------------------------------------------------------------------------------------------------------

  /** A room's key in rerolls: "level-id", like "2-5". (The id, not the number on the map, which edits can change.) */
  const roomKey = (room) => `${room.level || 1}-${room.id}`;
  function byRoomKey(a, b) {
    const [la, ia] = a.split('-').map(Number);
    const [lb, ib] = b.split('-').map(Number);
    return la - lb || ia - ib;
  }

  /** The keys of rooms whose encounter was removed, in order, each once; what is not a room key is left out. */
  const cleanRemoved = (list) => [...new Set(Array.isArray(list) ? list : [])].filter((k) => /^\d{1,2}-\d{1,4}$/.test(k)).sort(byRoomKey);

  /** The text a room's roll is seeded from: the dungeon's seed, the room, and how many times it has been rerolled. */
  const rollSeedText = (dungeon, room, rerolls = 0) => `${dungeon.seed}|encounter|${roomKey(room)}|${rerolls}`;

  /**
   * The difficulty a room is rolled at: the settings' one, or with several, one of them picked from the room's own seed text
   * (so a room keeps its pick, and a reroll picks again).
   */
  function roomDifficulty(s, dungeon, room, rerolls) {
    const list = s.difficulty.split('+');
    if (list.length === 1) return list[0];
    let h = 2166136261; // (FNV-1a)
    for (const ch of `${rollSeedText(dungeon, room, rerolls)}|difficulty`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    return list[h % list.length];
  }

  /** Is E a roller this app can use? */
  const usableRoller = (E) => !!E && typeof E.roll === 'function' && typeof E.hashSeed === 'function';

  /**
   * One room's roll, cut down to what the app keeps: null when the encounter check comes up empty. When nothing on the rolled
   * line of the table fits the party's budget (or only a crowd of more than 20 small creatures does), the 2d6 is rolled again (the roller's "Reroll the 2d6", up to 5 times), and
   * that is in the seed code too, so the code still replays exactly this.
   */
  function rollRoom(E, dungeon, room, settings, rerolls = 0) {
    const s = cleanSettings(settings);
    // Rolled as the roller's single encounter (a Certain area, no hex), so its seed code opens in Single encounter mode; the
    // room's chance is then the same d6 the roll starts with, against the chance's number (so a room gets the same
    // encounter it would get from a Wilderness, Dangerous or Treacherous roll).
    const ask = { levels: s.party, difficulty: roomDifficulty(s, dungeon, room, rerolls), area: 'certain', zone: s.zone, gang: s.gang, seed: rollSeedText(dungeon, room, rerolls) };
    if (s.table !== 'coville') ask.table = s.table;
    if (typesInUse(s).length) ask.types = s.types;
    if (s.env) ask.env = s.env;
    if (s.books) ask.books = encounterBooks(E, s.books);
    if (s.habitats) ask.habitats = s.habitats; // (a roller from before filled habitats ignores it)
    let r = E.roll(ask);
    if (s.habitats === 3 && !/\.h3$/.test(r.code)) r = E.roll(Object.assign(ask, { habitats: true })); // (a roller from before 3)
    for (let ops = 't'; r.encounter && (!r.encounter.ok || r.encounter.crowded) && ops.length <= 5; ops += 't') r = E.roll({ ...ask, ops });
    if (!r.check || r.check.roll < (CHANCES.find((c) => c.id === s.chance) || CHANCES[1]).needs) return null;
    const out = { code: r.code, summary: r.summary, type: r.type ? r.type.name : '', reroll: rerolls };
    const e = r.encounter;
    if (e) {
      Object.assign(out, {
        ok: !!e.ok,
        difficulty: e.difficulty,
        xp: e.total,
        theme: e.theme ? e.theme.name : '',
        text: e.theme ? e.theme.text : '',
        faction: e.label || '',
        window: e.window ? { floor: e.window.floor, ceil: e.window.ceil } : null,
        creatures: e.groups.map((g) => ({ count: g.count, name: g.monster.name, cr: g.monster.cr, xp: g.monster.xp, type: g.monster.type || '', source: g.monster.source, url: g.monster.url || '', ...(s.habitats === 3 && g.monster.subtype ? { subtype: g.monster.subtype } : {}) })),
      });
    }
    if (r.loot) out.loot = { name: r.loot.name, text: r.loot.text, use: r.loot.use };
    if (r.spot) out.spot = { name: r.spot.name, effect: r.spot.effect };
    return out;
  }

  /**
   * Roll (or roll again) the encounters of a dungeon, every level, and keep them on it: `dungeon.encounters`
   * ({ settings, rerolls, rooms }) and each room's `encounter` (none where the check came up empty). `rooms` holds the
   * settings of rooms rolled with other settings than the dungeon's (by room key). With the settings off, every encounter
   * is taken away. `removed` lists the rooms (by room key) whose encounter was removed: they get none. With `only` (a room
   * key), just that room is rolled. Returns how many rooms have one.
   */
  function rollEncounters(E, dungeon, { settings, rerolls = {}, rooms = {}, only = null, treasure = null, loot = null, removed = [] } = {}) {
    const s = cleanSettings(settings);
    const all = DM.allRooms(dungeon);
    if (!s.on) {
      for (const room of all) delete room.encounter;
      delete dungeon.encounters;
      return 0;
    }
    if (!usableRoller(E)) throw new Error('The encounter roller is not loaded.');
    const keep = {};
    for (const [k, n] of Object.entries(rerolls)) if (Number.isInteger(n) && n > 0) keep[k] = n;
    const own = {};
    for (const [k, o] of Object.entries(rooms || {})) if (/^\d+-\d+$/.test(k) && o && !sameSettings(o, s)) own[k] = { ...cleanSettings(o), on: true };
    const prize = cleanTreasure(treasure || (dungeon.encounters && dungeon.encounters.treasure));
    dungeon.encounters = { settings: s, rerolls: keep };
    if (Object.keys(own).length) dungeon.encounters.rooms = own;
    const gone = cleanRemoved(removed);
    if (gone.length) dungeon.encounters.removed = gone;
    for (const room of all) {
      if (only && roomKey(room) !== only) continue;
      const enc = gone.includes(roomKey(room)) ? null : rollRoom(E, dungeon, room, own[roomKey(room)] || s, keep[roomKey(room)] || 0);
      if (enc) room.encounter = enc;
      else delete room.encounter;
    }
    // loot rolled in rooms (see rollTreasure): kept for rooms that still have a fight, and rolled again if the Loot Generator is here
    for (const room of all) {
      const k = roomKey(room);
      if (!prize[k]) continue;
      if (!room.encounter || !room.encounter.ok) { delete prize[k]; continue; }
      if (usableLoot(loot) && (!only || only === k)) room.encounter.treasure = treasureFor(loot, dungeon, room, prize[k]);
    }
    if (Object.keys(prize).length) dungeon.encounters.treasure = prize;
    return all.filter((r) => r.encounter).length;
  }

  /**
   * Roll one room again (the next reroll of it), keeping the count in dungeon.encounters.rerolls for the link. With
   * `settings`, the room is rolled with those (kept in dungeon.encounters.rooms when they are not the dungeon's). A room whose
   * encounter was removed can have one again.
   */
  function rerollRoom(E, dungeon, room, settings = null) {
    const enc = dungeon.encounters;
    if (!enc) throw new Error('This dungeon has no encounters switched on.');
    const k = roomKey(room);
    enc.rerolls[k] = (enc.rerolls[k] || 0) + 1;
    if (enc.treasure) delete enc.treasure[k]; // (a new encounter has no loot until it is rolled)
    const rooms = { ...(enc.rooms || {}) };
    if (settings) {
      if (sameSettings(settings, enc.settings)) delete rooms[k];
      else rooms[k] = settings;
    }
    rollEncounters(E, dungeon, { settings: enc.settings, rerolls: enc.rerolls, rooms, only: k, removed: cleanRemoved(enc.removed).filter((x) => x !== k) });
    return room.encounter || null;
  }

  /**
   * Take a room's encounter away, with its loot. The room is kept in dungeon.encounters.removed, so that a link leaves it
   * empty too; rerolling it (or every room) rolls it again. Returns whether there was one.
   */
  function removeEncounter(dungeon, room) {
    const enc = dungeon.encounters;
    if (!enc || !room.encounter) return false;
    const k = roomKey(room);
    delete room.encounter;
    if (enc.treasure) {
      delete enc.treasure[k];
      if (!Object.keys(enc.treasure).length) delete enc.treasure;
    }
    enc.removed = cleanRemoved([...(enc.removed || []), k]);
    return true;
  }

  /** Was this room's encounter placed by hand (placeEncounter)? */
  const isPlaced = (room) => !!(room.encounter && room.encounter.placed);
  /** These settings, for a room that is to have an encounter whatever the chance per room is. */
  const certainly = (settings) => ({ ...cleanSettings(settings), on: true, chance: 'certain' });

  /**
   * Place an encounter in a room (or roll a placed one again): rolled with these settings, but always one. In a dungeon with
   * no encounters yet this switches them on, with every other room left empty (as if each had been removed). The encounter
   * is marked `placed`: rolled again, that room always gets another. A link holds the room's own settings, so it brings the
   * encounter back. Returns the encounter, or null if nothing fits the settings (the room then has none).
   */
  function placeEncounter(E, dungeon, room, settings) {
    if (!usableRoller(E)) throw new Error('The encounter roller is not loaded.');
    const fresh = !dungeon.encounters;
    if (fresh) dungeon.encounters = { settings: { ...cleanSettings(settings), on: true }, rerolls: {}, removed: cleanRemoved(DM.allRooms(dungeon).map(roomKey)) };
    for (let i = 0; i < 5; i++) if ((rerollRoom(E, dungeon, room, certainly(settings)) || {}).ok) break;
    if (room.encounter && room.encounter.ok) {
      room.encounter.placed = true;
      return room.encounter;
    }
    if (fresh) {
      delete room.encounter;
      delete dungeon.encounters;
    } else removeEncounter(dungeon, room);
    return null;
  }

  /** Roll every room again with fresh dice and these settings, which become the dungeon's (a room with a placed encounter always gets another). */
  function rerollAll(E, dungeon, settings) {
    const rerolls = { ...((dungeon.encounters && dungeon.encounters.rerolls) || {}) };
    const placed = DM.allRooms(dungeon).filter(isPlaced);
    for (const room of DM.allRooms(dungeon)) rerolls[roomKey(room)] = (rerolls[roomKey(room)] || 0) + 1;
    const rooms = Object.fromEntries(placed.map((room) => [roomKey(room), certainly(settings)]));
    const n = rollEncounters(E, dungeon, { settings: { ...cleanSettings(settings), on: true }, rerolls, rooms, treasure: {} });
    for (const room of placed) if (room.encounter) room.encounter.placed = true;
    return n;
  }

  // ---- loot ---------------------------------------------------------------------------------------------------------
  // A room with a fight can have loot from the Loot Generator (github.com/bmg50barrett/Loot-Generator), loaded like the
  // roller: its loot.js defines `Loot`, handed to these functions. Loot.forEncounter takes the same party levels and
  // creatures as the roller gives. Each room's loot is seeded from its encounter's seed code (plus ":loot", and ":<n>" from
  // the second roll on), so the same room gets the same loot, here and in the Encounter Roller's Roll loot. Rolling loot
  // never changes an encounter; rerolling a room's encounter takes its loot away. dungeon.encounters.treasure holds
  // { kind, n } by room key (in a link as encl), and the room keeps what was rolled (room.encounter.treasure).

  const usableLoot = (L) => !!L && typeof L.forEncounter === 'function';
  function cleanTreasure(t) {
    const out = {};
    for (const [k, v] of Object.entries(t || {})) {
      if (/^\d+-\d+$/.test(k) && v && Number.isInteger(v.n) && v.n > 0) out[k] = { kind: v.kind === 'hoard' ? 'hoard' : 'individual', n: v.n };
    }
    return out;
  }
  /** The loot for a room's encounter, cut down to what the app keeps (with the text and links it shows). */
  function treasureFor(L, dungeon, room, { kind, n }) {
    const e = room.encounter;
    const settings = (dungeon.encounters.rooms && dungeon.encounters.rooms[roomKey(room)]) || dungeon.encounters.settings;
    const input = { code: e.code, levels: cleanSettings(settings).party, monsters: (e.creatures || []).map((c) => ({ name: c.name, cr: c.cr, count: c.count, type: c.type, subtype: c.subtype, xp: c.xp })) };
    const r = L.forEncounter(input, { kind, seed: `${e.code}:loot${n > 1 ? `:${n}` : ''}` });
    if (!r) return null;
    const list = [];
    if (r.kind === 'hoard') {
      list.push(...lootLines(L, r.parts[0]));
    } else {
      for (const o of r.parts) list.push({ text: `${o.creature}${o.count > 1 ? ` (${o.count})` : ''}: ${fmt(o.money[0].amount)} ${o.money[0].unit.toUpperCase()}` });
      for (const o of r.without || []) list.push({ text: `${o.creature}${o.count > 1 ? ` (${o.count})` : ''}: no coins` });
    }
    return { kind: r.kind, n, summary: r.summary, total: r.total, list, link: r.kind === 'hoard' ? LOOT_PAGE + r.parts[0].link : '' };
  }
  /** What one roll of the Loot Generator gave, a line for each pile of coins, valuable and magic item: [{ text, name?, url? }]. */
  function lootLines(L, o) {
    const list = [];
    for (const c of o.money) list.push({ text: `${fmt(c.amount)} ${c.unit.toUpperCase()}` });
    for (const v of o.valuables) list.push({ text: `${L.lineText(v)} (${fmt(L.lineGp(v))} GP)` });
    for (const it of o.items) list.push({ text: `${it.name} (${L.RARITY_LABEL[it.rarity]}, ${fmt(it.value)} GP)`, name: it.name, url: L.ddbUrl(it.name) || '' });
    if (o.mode === 'hoard' && !o.items.length) list.push({ text: 'No magic items' });
    return list;
  }
  const LOOT_PAGE = 'https://loot.duckweed.dev/';
  /** Roll (or roll again) a room's loot: kind 'individual' or 'hoard'. Returns what the room now has, or null. */
  function rollTreasure(L, dungeon, room, kind = 'individual') {
    if (!usableLoot(L)) throw new Error('The Loot Generator is not loaded.');
    const enc = dungeon.encounters;
    if (!enc || !room.encounter || !room.encounter.ok) return null;
    const k = roomKey(room);
    const t = (enc.treasure = cleanTreasure(enc.treasure));
    t[k] = { kind: kind === 'hoard' ? 'hoard' : 'individual', n: ((t[k] && t[k].n) || 0) + 1 };
    room.encounter.treasure = treasureFor(L, dungeon, room, t[k]);
    return room.encounter.treasure;
  }
  /** Roll the loot a dungeon names (from a link or a kept dungeon) for rooms that do not have it yet. */
  function applyTreasure(L, dungeon) {
    if (!usableLoot(L) || !dungeon.encounters) return;
    const t = cleanTreasure(dungeon.encounters.treasure);
    for (const room of DM.allRooms(dungeon)) {
      const k = roomKey(room);
      if (t[k] && room.encounter && room.encounter.ok && !room.encounter.treasure) room.encounter.treasure = treasureFor(L, dungeon, room, t[k]);
    }
  }

  /**
   * How often these settings find something that fits, from `tries` trial rolls (always a fight, not the room's chance):
   * { tries, fits }. Fits 0 means the theme, creature types, environment and party leave nothing to roll.
   */
  function trialRolls(E, settings, tries = 24) {
    const s = cleanSettings(settings);
    const room = { level: 1, id: 0 };
    let fits = 0;
    for (let i = 0; i < tries; i++) {
      const enc = rollRoom(E, { seed: `trial|${i}` }, room, { ...s, chance: 'certain' });
      if (enc && (enc.loot || enc.ok)) fits++;
    }
    return { tries, fits };
  }

  /** The rooms with an encounter, in level then number order, and the XP of them all. */
  function encounterList(dungeon) {
    const rooms = DM.allRooms(dungeon)
      .filter((r) => r.encounter)
      .sort((a, b) => (a.level || 1) - (b.level || 1) || a.label - b.label);
    const xp = rooms.reduce((n, r) => n + (r.encounter.xp || 0), 0);
    const fights = rooms.filter((r) => r.encounter.creatures && r.encounter.ok).length;
    return { rooms, xp, fights, loot: rooms.filter((r) => r.encounter.loot).length };
  }

  const fmt = (n) => Number(n || 0).toLocaleString('en-US');

  /** The address that opens an encounter in the Encounter Roller, by its seed code. */
  const rollerLink = (code) => `https://encounter.duckweed.dev/dist/#${encodeURI(code)}`;

  /** One line for a room's encounter, like "Duergar raiders: 1× Duergar Warlord, 3× Duergar (1,100 XP, Moderate)". */
  function encounterLine(enc) {
    if (!enc) return 'No encounter';
    if (enc.loot) return `Loot: ${enc.loot.name}`;
    if (!enc.ok) return `${enc.type}: nothing fits (${enc.summary})`;
    return `${enc.theme}: ${enc.creatures.map((c) => `${c.count}× ${c.name}`).join(', ')} (${fmt(enc.xp)} XP, ${enc.difficulty})`;
  }

  /** The dungeon's encounters as a Markdown note (for Obsidian), room by room, with D&D Beyond links. */
  function encounterMarkdown(dungeon) {
    const enc = dungeon.encounters;
    const list = encounterList(dungeon);
    const s = enc ? enc.settings : encounterDefaults();
    const chance = CHANCES.find((c) => c.id === s.chance) || CHANCES[1];
    const L = ['---', 'type: dungeon-encounters', ...(DM.cleanName(dungeon.name) ? [`dungeon: ${JSON.stringify(DM.cleanName(dungeon.name))}`] : []), `seed: ${JSON.stringify(String(dungeon.seed))}`, `party: [${s.party.join(', ')}]`,
      `difficulty: ${s.difficulty.split('+').map((id) => DIFFICULTIES.find((d) => d.id === id).name).join(', ')}`, `chance: ${chance.name}`, ...(s.zone !== 'neutral' ? [`zone: ${s.zone}`] : []),
      `table: ${s.table}`, `creature-types: [${typesInUse(s).join(', ')}]`, `habitat: ${s.env ? s.env.split('+').join(', ') : 'any'}`, '---', ''];
    L.push(`# Encounters, ${DM.cleanName(dungeon.name) || `dungeon ${dungeon.seed}`}`, '');
    L.push(`${list.rooms.length} of ${DM.allRooms(dungeon).length} rooms have something (${list.fights} fights, ${list.loot} loot), ${fmt(list.xp)} XP in all. Chance per room: ${chance.odds}.`, '');
    for (const room of list.rooms) {
      const e = room.encounter;
      const title = e.loot ? e.loot.name : e.theme || e.type;
      L.push(`## ${DM.roomTag ? DM.roomTag(room) : room.label}${room.name ? ` ${room.name}` : ''}: ${title}`);
      if (e.loot) {
        L.push(`* **Loot.** ${e.loot.text}`, `* **What's in it.** ${e.loot.use}`);
      } else {
        if (e.text) L.push(`* **${e.type}.** ${e.text}${e.faction ? ` ${e.faction}.` : ''}`);
        if (!e.ok) L.push(`* Nothing in this roster fits the budget. Reroll the room, or roll it in the Encounter Roller with the seed below.`);
        for (const c of e.creatures || []) {
          const name = c.url ? `[${c.name}](${c.url})` : `[[${c.name}]]`;
          L.push(`* ${c.count}× ${name} (CR ${c.cr}, ${c.source}), ${fmt(c.xp)} XP${c.count > 1 ? ` each, ${fmt(c.xp * c.count)} total` : ''}`);
        }
        if (e.ok) L.push(`* **Difficulty.** ${fmt(e.xp)} XP, ${e.difficulty}.`);
        if (e.spot) L.push(`* **Who spots who.** ${e.spot.name}. ${e.spot.effect}`);
        if (e.treasure) {
          L.push(`* **Loot.** ${e.treasure.summary}.${e.treasure.link ? ` [Open in the Loot Generator](${e.treasure.link})` : ''}`);
          for (const x of e.treasure.list) L.push(`\t* ${x.url ? x.text.replace(x.name, `[${x.name}](${x.url})`) : x.text}`);
        }
      }
      L.push(`* **Seed.** \`${e.code}\` replays this roll in the [Encounter Roller](${rollerLink(e.code)}).`, '');
    }
    return L.join('\n');
  }

  DM.ENCOUNTER_DEFAULTS = ENCOUNTER_DEFAULTS;
  DM.ENCOUNTER_CHANCES = CHANCES;
  DM.ENCOUNTER_DIFFICULTIES = DIFFICULTIES;
  DM.encounterDefaults = encounterDefaults;
  DM.ENCOUNTER_LINK_TABLE = LINK_TABLE;
  DM.cleanEncounterSettings = cleanSettings;
  DM.parseParty = parseParty;
  DM.encounterBooks = encounterBooks;
  DM.encounterBooksCode = encounterBooksCode;
  DM.encodeEncounters = encodeEncounters;
  DM.decodeEncounters = decodeEncounters;
  DM.encounterRoomKey = roomKey;
  DM.encounterRollerLink = rollerLink;
  DM.encounterSeedText = rollSeedText;
  DM.usableRoller = usableRoller;
  DM.rollEncounters = rollEncounters;
  DM.rerollRoom = rerollRoom;
  DM.removeEncounter = removeEncounter;
  DM.placeEncounter = placeEncounter;
  DM.isPlacedEncounter = isPlaced;
  DM.ENCOUNTER_RANDOM_TABLE = RANDOM_TABLE;
  DM.ENCOUNTER_SHAPES_TABLE = SHAPES_TABLE;
  DM.ENCOUNTER_LINK_DIFFICULTY = LINK_DIFFICULTY;
  DM.encounterTypesInUse = (settings) => typesInUse(cleanSettings(settings));
  DM.rerollAllEncounters = rerollAll;
  DM.trialEncounterRolls = trialRolls;
  DM.encounterSettingsCode = settingsCode;
  DM.parseEncounterSettingsCode = parseSettingsCode;
  DM.sameEncounterSettings = sameSettings;
  DM.encounterList = encounterList;
  DM.encounterLine = encounterLine;
  DM.encounterMarkdown = encounterMarkdown;
  DM.usableLoot = usableLoot;
  DM.lootLines = lootLines;
  DM.LOOT_PAGE = LOOT_PAGE;
  DM.rollTreasure = rollTreasure;
  DM.applyTreasure = applyTreasure;
})();
