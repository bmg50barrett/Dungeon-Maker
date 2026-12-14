/*
 * Encounters in the rooms: each room can have an encounter from Duckweed's Encounter Roller
 * (github.com/bmg50barrett/duckweeds-encounter-roller).
 *
 * The roller is not part of this app: it has its own repo, and its monster catalog is its own. The page and the MCP server
 * load the roller's headless build (dist/encounters.js, which defines
 * `Encounters`) from the user's own copy, and these functions are handed it as `E`. Without it, everything else works as
 * before: the settings are kept, and a dungeon that already has encounters (in its data, or kept on this device) still shows them.
 *
 * Encounters never change the map. Each room's roll has a seed of its own, made from the dungeon's seed, the room's level and
 * id, and how many times that room has been rerolled, so the same dungeon with the same encounter settings gets the same
 * encounters. A share link holds the settings and the rerolls (see encodeEncounters). Each room's result is kept on the room
 * (`room.encounter`), so the JSON file and a kept dungeon have them as rolled, whatever happens to the roller later.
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
   * The settings a page starts with: off, a party of four at level 3, Moderate, a 1 in 3 chance per room, no faction, the
   * roller's own (Coville overland) 2d6 table and every creature type. `table` is one of the roller's tables (crypt,
   * underdark, ...); `types` keeps encounters to those creature types (none: every type); `env` is an environment (a
   * habitat such as underdark or swamp) that the roller's filtered themes keep to ('' for any).
   */
  const ENCOUNTER_DEFAULTS = Object.freeze({ on: false, party: [3, 3, 3, 3], difficulty: 'moderate', chance: 'dangerous', zone: 'neutral', gang: 'kingless', table: 'coville', types: [], env: '' });
  const encounterDefaults = () => ({ ...ENCOUNTER_DEFAULTS, party: ENCOUNTER_DEFAULTS.party.slice(), types: [] });
  const TYPE_RE = /^[a-z]{2,20}$/;

  const NAME_RE = /^[a-z][a-z0-9_-]{0,23}$/; // a zone or gang key (the lists themselves are the roller's)

  /** Settings cleaned up: anything missing or not valid takes its starting value. */
  function cleanSettings(s = {}) {
    const out = encounterDefaults();
    if (s.on === true) out.on = true;
    if (Array.isArray(s.party) && s.party.length >= 1 && s.party.length <= 12 && s.party.every((n) => Number.isInteger(n) && n >= 1 && n <= 20)) out.party = s.party.slice();
    if (DIFFICULTIES.some((d) => d.id === s.difficulty)) out.difficulty = s.difficulty;
    if (CHANCES.some((c) => c.id === s.chance)) out.chance = s.chance;
    if (typeof s.zone === 'string' && NAME_RE.test(s.zone)) out.zone = s.zone;
    if (typeof s.gang === 'string' && NAME_RE.test(s.gang)) out.gang = s.gang;
    if (typeof s.table === 'string' && NAME_RE.test(s.table)) out.table = s.table;
    if (typeof s.env === 'string' && (s.env === '' || TYPE_RE.test(s.env))) out.env = s.env;
    if (Array.isArray(s.types) && s.types.length <= 20 && s.types.every((t) => typeof t === 'string' && TYPE_RE.test(t))) out.types = [...new Set(s.types)].sort();
    return out;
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
  // enca (w, d, t, c), encz (zone), encg (gang), enct (the roller's 2d6 table), ency (creature types, by commas), encv
  // (environment), encr
  // (rerolls: level-id.count, by commas). Pages from before encounters
  // ignore these keys, and nothing about the dungeon itself changes, so no link version is needed.

  /** The link pairs for the encounters, or [] when they are off. */
  function encodeEncounters(enc) {
    if (!enc || !enc.settings || enc.settings.on !== true) return [];
    const s = cleanSettings(enc.settings);
    const d = ENCOUNTER_DEFAULTS;
    const parts = [['enc', '1']];
    if (s.party.join('-') !== d.party.join('-')) parts.push(['encp', s.party.join('-')]);
    if (s.difficulty !== d.difficulty) parts.push(['encd', DIFFICULTIES.find((x) => x.id === s.difficulty).key]);
    if (s.chance !== d.chance) parts.push(['enca', CHANCES.find((x) => x.id === s.chance).key]);
    if (s.zone !== d.zone) parts.push(['encz', s.zone]);
    if (s.gang !== d.gang) parts.push(['encg', s.gang]);
    if (s.table !== d.table) parts.push(['enct', s.table]);
    if (s.types.length) parts.push(['ency', s.types.join(',')]);
    if (s.env) parts.push(['encv', s.env]);
    const rerolls = Object.entries(enc.rerolls || {}).filter(([k, n]) => /^\d+-\d+$/.test(k) && Number.isInteger(n) && n > 0);
    if (rerolls.length) parts.push(['encr', rerolls.sort(([a], [b]) => byRoomKey(a, b)).map(([k, n]) => `${k}.${n}`).join(',')]);
    return parts;
  }

  /** The encounters a link names ({ settings, rerolls }), or null when it names none. Never throws: what is not valid is left out. */
  function decodeEncounters(q) {
    if (q.get('enc') !== '1') return null;
    const s = { on: true };
    const party = q.get('encp');
    if (party !== null) s.party = parseParty(party);
    const pick = (list, key) => (list.find((x) => x.key === key) || {}).id;
    if (q.get('encd') !== null) s.difficulty = pick(DIFFICULTIES, q.get('encd'));
    if (q.get('enca') !== null) s.chance = pick(CHANCES, q.get('enca'));
    if (q.get('encz') !== null) s.zone = q.get('encz');
    if (q.get('encg') !== null) s.gang = q.get('encg');
    if (q.get('enct') !== null) s.table = q.get('enct');
    if (q.get('ency') !== null) s.types = q.get('ency').split(',').filter(Boolean);
    if (q.get('encv') !== null) s.env = q.get('encv');
    const rerolls = {};
    for (const item of String(q.get('encr') || '').split(',')) {
      const m = /^(\d{1,2}-\d{1,4})\.(\d{1,3})$/.exec(item);
      if (m && Number(m[2]) > 0) rerolls[m[1]] = Number(m[2]);
    }
    return { settings: cleanSettings(s), rerolls };
  }

  // ---- rolling --------------------------------------------------------------------------------------------------------

  /** A room's key in rerolls: "level-id", like "2-5". (The id, not the number on the map, which edits can change.) */
  const roomKey = (room) => `${room.level || 1}-${room.id}`;
  function byRoomKey(a, b) {
    const [la, ia] = a.split('-').map(Number);
    const [lb, ib] = b.split('-').map(Number);
    return la - lb || ia - ib;
  }

  /** The text a room's roll is seeded from: the dungeon's seed, the room, and how many times it has been rerolled. */
  const rollSeedText = (dungeon, room, rerolls = 0) => `${dungeon.seed}|encounter|${roomKey(room)}|${rerolls}`;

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
    const ask = { levels: s.party, difficulty: s.difficulty, area: 'certain', zone: s.zone, gang: s.gang, seed: rollSeedText(dungeon, room, rerolls) };
    if (s.table !== 'coville') ask.table = s.table;
    if (s.types.length) ask.types = s.types;
    if (s.env) ask.env = s.env;
    let r = E.roll(ask);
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
        creatures: e.groups.map((g) => ({ count: g.count, name: g.monster.name, cr: g.monster.cr, xp: g.monster.xp, source: g.monster.source, url: g.monster.url || '' })),
      });
    }
    if (r.loot) out.loot = { name: r.loot.name, text: r.loot.text, use: r.loot.use };
    if (r.spot) out.spot = { name: r.spot.name, effect: r.spot.effect };
    return out;
  }

  /**
   * Roll (or roll again) the encounters of a dungeon, every level, and keep them on it: `dungeon.encounters`
   * ({ settings, rerolls }) and each room's `encounter` (none where the check came up empty). With the settings off,
   * every encounter is taken away. With `only` (a room key), just that room is rolled. Returns how many rooms have one.
   */
  function rollEncounters(E, dungeon, { settings, rerolls = {}, only = null } = {}) {
    const s = cleanSettings(settings);
    const rooms = DM.allRooms(dungeon);
    if (!s.on) {
      for (const room of rooms) delete room.encounter;
      delete dungeon.encounters;
      return 0;
    }
    if (!usableRoller(E)) throw new Error('The encounter roller is not loaded.');
    const keep = {};
    for (const [k, n] of Object.entries(rerolls)) if (Number.isInteger(n) && n > 0) keep[k] = n;
    dungeon.encounters = { settings: s, rerolls: keep };
    for (const room of rooms) {
      if (only && roomKey(room) !== only) continue;
      const enc = rollRoom(E, dungeon, room, s, keep[roomKey(room)] || 0);
      if (enc) room.encounter = enc;
      else delete room.encounter;
    }
    return rooms.filter((r) => r.encounter).length;
  }

  /** Roll one room again (the next reroll of it), keeping the count in dungeon.encounters.rerolls for the link. */
  function rerollRoom(E, dungeon, room) {
    const enc = dungeon.encounters;
    if (!enc) throw new Error('This dungeon has no encounters switched on.');
    const k = roomKey(room);
    enc.rerolls[k] = (enc.rerolls[k] || 0) + 1;
    rollEncounters(E, dungeon, { settings: enc.settings, rerolls: enc.rerolls, only: k });
    return room.encounter || null;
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
    const L = ['---', 'type: dungeon-encounters', `seed: ${JSON.stringify(String(dungeon.seed))}`, `party: [${s.party.join(', ')}]`,
      `difficulty: ${(DIFFICULTIES.find((d) => d.id === s.difficulty) || DIFFICULTIES[1]).name}`, `chance: ${chance.name}`, `zone: ${s.zone}`,
      `table: ${s.table}`, `creature-types: [${s.types.join(', ')}]`, `environment: ${s.env || 'any'}`, '---', ''];
    L.push(`# Encounters, dungeon ${dungeon.seed}`, '');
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
      }
      L.push(`* **Seed.** \`${e.code}\` replays this roll in Duckweed's Encounter Roller.`, '');
    }
    return L.join('\n');
  }

  DM.ENCOUNTER_DEFAULTS = ENCOUNTER_DEFAULTS;
  DM.ENCOUNTER_CHANCES = CHANCES;
  DM.ENCOUNTER_DIFFICULTIES = DIFFICULTIES;
  DM.encounterDefaults = encounterDefaults;
  DM.cleanEncounterSettings = cleanSettings;
  DM.parseParty = parseParty;
  DM.encodeEncounters = encodeEncounters;
  DM.decodeEncounters = decodeEncounters;
  DM.encounterRoomKey = roomKey;
  DM.encounterSeedText = rollSeedText;
  DM.usableRoller = usableRoller;
  DM.rollEncounters = rollEncounters;
  DM.rerollRoom = rerollRoom;
  DM.encounterList = encounterList;
  DM.encounterLine = encounterLine;
  DM.encounterMarkdown = encounterMarkdown;
})();
