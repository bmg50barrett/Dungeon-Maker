/*
 * Treasure and secrets on the map: spots on squares of the rooms. Treasure comes from the Loot Generator
 * (github.com/bmg50barrett/Loot-Generator); a secret is anything else worth finding, in the user's own words.
 *
 * The generator is not part of this app: its loot.js is loaded by the page (as for the loot of an encounter, see
 * encounters.js) and handed to these functions as `L`. Each spot has settings of its own, the generator's options: a hoard,
 * individual treasure or magic items, and what each of those takes. Changing them rolls nothing; Roll does.
 *
 * A room keeps its spots in `room.treasure`: [{ x, y, options, seed, loot }]. `loot` is what was rolled, cut down to what the
 * app shows, with the settings it was rolled with (`loot.code`), so a kept dungeon and the JSON file have it whatever happens to
 * the generator later. The same settings and seed give the same treasure here and on the generator's own page.
 *
 * A secret is in the same list, as { x, y, type: 'secret', check: { skill, dc }, text }. Treasure that is secret has a `check`
 * too: the skill check that finds it. Everything about squares (placing, moving, going with a room) is the same for both.
 *
 * Pure functions, no page, so they can be tested without a browser.
 */
(function () {
  const DM = (globalThis.DM = globalThis.DM || {});

  // The kinds of treasure, and which of the generator's options each uses (the same ones its page shows for it)
  const KINDS = [
    { id: 'hoard', key: 'h', name: 'Hoard', uses: ['cr', 'level', 'theme', 'multiplier', 'average', 'hoarder', 'coinsOnly'] },
    { id: 'individual', key: 'i', name: 'Individual', uses: ['cr', 'count', 'multiplier', 'average'] },
    { id: 'items', key: 'm', name: 'Magic items', uses: ['level', 'theme', 'items', 'rarity'] },
  ];
  const DEFAULTS = Object.freeze({ mode: 'hoard', cr: 3, level: 3, theme: 'any', count: 1, items: 1, rarity: 'roll', multiplier: 1, average: false, hoarder: false, coinsOnly: false });
  // [option, letter in a settings code, lowest, highest]
  const NUMBERS = [['cr', 'c', 0, 30], ['level', 'l', 1, 20], ['count', 'n', 1, 100], ['items', 'q', 1, 20]];
  const WORDS = [['theme', 't'], ['rarity', 'r']];
  const SWITCHES = [['average', 'a'], ['hoarder', 'd'], ['coinsOnly', 'o']];
  const MAX_IN_LINK = 200;

  const kindOf = (mode) => KINDS.find((k) => k.id === mode) || KINDS[0];

  /** Settings cleaned up: numbers kept in their range, and anything missing or not valid at its starting value. */
  function cleanOptions(o = {}) {
    const out = { ...DEFAULTS };
    if (KINDS.some((k) => k.id === o.mode)) out.mode = o.mode;
    for (const [name, , lo, hi] of NUMBERS) {
      const n = o[name] === '' || o[name] === null ? NaN : Math.round(Number(o[name]));
      if (Number.isFinite(n)) out[name] = Math.min(hi, Math.max(lo, n));
    }
    for (const [name] of WORDS) if (typeof o[name] === 'string' && /^[a-z-]{1,20}$/.test(o[name])) out[name] = o[name];
    const x = Number(o.multiplier);
    if (Number.isFinite(x) && x > 0) out.multiplier = Math.min(10, Math.max(0.1, Math.round(x * 100) / 100));
    for (const [name] of SWITCHES) out[name] = o[name] === true;
    return out;
  }

  /** The settings as one short code: the kind, then what it uses that is not the starting value, by dots, like h.c5.l7.tarcana.x150. */
  function optionsCode(options) {
    const o = cleanOptions(options);
    const kind = kindOf(o.mode);
    const differs = (name) => kind.uses.includes(name) && o[name] !== DEFAULTS[name];
    const parts = [kind.key];
    for (const [name, letter] of [...NUMBERS, ...WORDS]) if (differs(name)) parts.push(letter + o[name]);
    if (differs('multiplier')) parts.push(`x${Math.round(o.multiplier * 100)}`);
    for (const [name, letter] of SWITCHES) if (differs(name)) parts.push(letter);
    return parts.join('.');
  }

  /** The settings a code from optionsCode names. What is not valid takes its starting value. */
  function parseOptionsCode(code) {
    const [key, ...parts] = String(code || '').split('.');
    const o = { mode: (KINDS.find((k) => k.key === key) || KINDS[0]).id };
    for (const part of parts) {
      const named = [...NUMBERS, ...WORDS].find(([, letter]) => letter === part[0]);
      const flag = SWITCHES.find(([, letter]) => letter === part);
      if (flag) o[flag[0]] = true;
      else if (part[0] === 'x') o.multiplier = Number(part.slice(1)) / 100;
      else if (named && part.length > 1) o[named[0]] = part.slice(1);
    }
    return cleanOptions(o);
  }

  /** The settings of a first spot: a hoard for the party of the Encounters column (its average level, as the generator counts it). */
  function firstOptions(party = []) {
    const level = party.length ? Math.floor(party.reduce((a, b) => a + b, 0) / party.length) : DEFAULTS.level;
    return cleanOptions({ cr: level, level });
  }

  // The skill checks that find a secret: the four of the Search action first, then every other skill, by name
  const SEARCH_SKILLS = [['perception', 'Perception', 'WIS'], ['insight', 'Insight', 'WIS'], ['medicine', 'Medicine', 'WIS'], ['survival', 'Survival', 'WIS']];
  const OTHER_SKILLS = [
    ['acrobatics', 'Acrobatics', 'DEX'], ['animal', 'Animal Handling', 'WIS'], ['arcana', 'Arcana', 'INT'], ['athletics', 'Athletics', 'STR'],
    ['deception', 'Deception', 'CHA'], ['history', 'History', 'INT'], ['intimidation', 'Intimidation', 'CHA'], ['investigation', 'Investigation', 'INT'],
    ['nature', 'Nature', 'INT'], ['performance', 'Performance', 'CHA'], ['persuasion', 'Persuasion', 'CHA'], ['religion', 'Religion', 'INT'],
    ['sleight', 'Sleight of Hand', 'DEX'], ['stealth', 'Stealth', 'DEX'],
  ];
  const SKILLS = [...SEARCH_SKILLS, ...OTHER_SKILLS];
  const MAX_DC = 30;
  const MAX_TEXT = 2000;

  /** A skill check cleaned up: there is always a skill and a DC from 1 to 30 (Perception DC 15 to start). */
  function cleanCheck(c) {
    const { skill, dc } = c || {};
    const n = dc === '' || dc === null || dc === undefined ? NaN : Math.round(Number(dc));
    return { skill: SKILLS.some(([id]) => id === skill) ? skill : 'perception', dc: Number.isFinite(n) ? Math.min(MAX_DC, Math.max(1, n)) : 15 };
  }
  /** A check in words, like "Perception (WIS) DC 15". */
  function checkText(check) {
    const { skill, dc } = cleanCheck(check);
    const [, name, ability] = SKILLS.find(([id]) => id === skill);
    return `${name} (${ability}) DC ${dc}`;
  }
  /** The details of a secret, as kept: no longer than it may be, and without half characters (which cannot go in a link). */
  const cleanText = (t) => String(t === undefined || t === null ? '' : t).slice(0, MAX_TEXT).replace(/\p{Surrogate}/gu, '');
  const isSecret = (spot) => spot.type === 'secret';

  const newSeed = () => Array.from({ length: 6 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 31)]).join('');

  // ---- the spots of a floor (d is a dungeon, or a floor of one: DM.floorView) -----------------------------------------

  /** The spot on square (x, y), as { room, spot }, or null. */
  function treasureAt(d, x, y) {
    for (const room of d.rooms) for (const spot of room.treasure || []) if (spot.x === x && spot.y === y) return { room, spot };
    return null;
  }

  /** Why treasure cannot go on square (x, y), or '' if it can. */
  function treasureProblem(d, x, y) {
    if (!DM.roomAt(d, x, y)) return 'that is not a square inside a room.';
    const at = treasureAt(d, x, y);
    if (at) return `there is ${isSecret(at.spot) ? 'a secret' : 'treasure'} on that square already.`;
    if (stairsOn(d).some((s) => s.x === x && s.y === y)) return 'there are stairs on that square.';
    return '';
  }
  const stairsOn = (d) => [...(d.stairs || []), ...d.entrances.filter((e) => e.kind === 'stairs')];

  /** The number of a room keeps clear of its treasure, as it does of stairs. */
  const settle = (d, rooms) => DM.settleLabels({ rooms }, stairsOn(d));

  /** Put treasure on square (x, y) (with a `check`, secret treasure). It has nothing in it until it is rolled. Returns { ok, room, spot } or { ok: false, reason }. */
  const addTreasure = (d, x, y, options, seed = newSeed(), check = null) => addSpot(d, { x, y, options: cleanOptions(options), seed, ...(check ? { check: cleanCheck(check) } : {}) });
  /** Put a secret on square (x, y): the skill check that finds it, and its details. Returns the same. */
  const addSecret = (d, x, y, { check, text } = {}) => addSpot(d, { x, y, type: 'secret', check: cleanCheck(check), text: cleanText(text) });
  function addSpot(d, spot) {
    const { x, y } = spot;
    const reason = treasureProblem(d, x, y);
    if (reason) return { ok: false, reason };
    const room = DM.roomAt(d, x, y);
    room.treasure = [...(room.treasure || []), spot];
    settle(d, [room]);
    return { ok: true, room, spot };
  }

  function takeOut(room, spot) {
    room.treasure = room.treasure.filter((s) => s !== spot);
    if (!room.treasure.length) delete room.treasure;
  }

  /** Take away the spot on square (x, y). Returns { ok, room, spot } or { ok: false, reason }. */
  function removeTreasure(d, x, y) {
    const at = treasureAt(d, x, y);
    if (!at) return { ok: false, reason: 'there is no treasure on that square.' };
    takeOut(at.room, at.spot);
    settle(d, [at.room]);
    return { ok: true, ...at };
  }

  /** Move the spot on square (x, y) to square (x2, y2), in the same room or another one. Returns { ok, room, spot } or { ok: false, reason }. */
  function moveTreasure(d, x, y, x2, y2) {
    const at = treasureAt(d, x, y);
    if (!at) return { ok: false, reason: 'there is no treasure on that square.' };
    const reason = treasureProblem(d, x2, y2);
    if (reason) return { ok: false, reason };
    const room = DM.roomAt(d, x2, y2);
    takeOut(at.room, at.spot);
    at.spot.x = x2;
    at.spot.y = y2;
    room.treasure = [...(room.treasure || []), at.spot];
    settle(d, [at.room, room]);
    return { ok: true, room, spot: at.spot };
  }

  /** Every spot, level by level, by room number: [{ level, room, spot }]. With a level, only the ones on it. */
  function treasureList(dungeon, level = null) {
    return DM.allRooms(dungeon)
      .filter((r) => r.treasure && (level === null || (r.level || 1) === level))
      .sort((a, b) => (a.level || 1) - (b.level || 1) || a.label - b.label)
      .flatMap((room) => room.treasure.map((spot) => ({ level: room.level || 1, room, spot })));
  }

  // ---- rolling ------------------------------------------------------------------------------------------------------

  const usable = (L) => !!L && typeof L.roll === 'function';
  /** Have the settings been changed since the spot was rolled (or was it never rolled)? */
  const treasurePending = (spot) => !isSecret(spot) && (!spot.loot || spot.loot.code !== optionsCode(spot.options));

  function lootOf(L, spot, code) {
    const o = L.roll({ ...parseOptionsCode(code), seed: spot.seed });
    return { code, title: o.title, total: o.total, list: DM.lootLines(L, o), link: DM.LOOT_PAGE + o.link };
  }
  /** Roll a spot with its settings and fresh dice. */
  function rollTreasureSpot(L, spot, seed = newSeed()) {
    if (!usable(L)) throw new Error('The Loot Generator is not loaded.');
    spot.seed = seed;
    spot.loot = lootOf(L, spot, optionsCode(spot.options));
    return spot.loot;
  }
  /** Roll the spots that have nothing yet (from a link, or placed before the generator was loaded), from the seeds they have. Returns how many. */
  function applyTreasureSpots(L, dungeon) {
    if (!usable(L)) return 0;
    const waiting = treasureList(dungeon).filter(({ spot }) => !isSecret(spot) && !spot.loot);
    for (const { spot } of waiting) spot.loot = lootOf(L, spot, optionsCode(spot.options));
    return waiting.length;
  }

  // ---- in a link, and in what says whether a dungeon has been edited ------------------------------------------------------
  // trs: level-x-y~settings~seed, by commas, with ~skill.dc after it for secret treasure. sec, once for each secret:
  // level-x-y~skill.dc~details. Pages from before treasure ignore it. The dungeon a link builds has none of the
  // edits made by hand, so a link names only the spots in rooms that are where the generator put them (treasureForLink).

  /** The roll of a treasure spot, as a link has it. */
  const treasureCode = (spot) => ({ code: spot.loot ? spot.loot.code : optionsCode(spot.options), seed: spot.seed });
  /** The spots a link can name, out of `dungeon`, given the dungeon that link will build: { spots: [{ level, x, y, code, seed }], left }. */
  function treasureForLink(dungeon, rebuilt) {
    const squares = (r) => r.cells.map((c) => c.join()).sort().join(';');
    const there = new Set(DM.allRooms(rebuilt).map((r) => `${r.level || 1}|${squares(r)}`));
    const all = treasureList(dungeon);
    const kept = all.filter(({ level, room }) => there.has(`${level}|${squares(room)}`)).slice(0, MAX_IN_LINK);
    const spots = kept.map(({ level, spot }) => ({ level, x: spot.x, y: spot.y, ...(spot.check ? { check: spot.check } : {}), ...(isSecret(spot) ? { type: 'secret', text: spot.text } : treasureCode(spot)) }));
    return { spots, left: all.length - spots.length };
  }
  /** The link pairs for those spots. */
  function encodeTreasure(spots) {
    const at = (s) => `${s.level}-${s.x}-${s.y}`;
    const found = (s) => `${s.check.skill}.${s.check.dc}`;
    const treasure = (spots || []).filter((s) => !isSecret(s));
    const secrets = (spots || []).filter(isSecret);
    return [
      ...(treasure.length ? [['trs', treasure.map((s) => `${at(s)}~${s.code}~${s.seed}${s.check ? `~${found(s)}` : ''}`).join(',')]] : []),
      ...secrets.map((s) => ['sec', `${at(s)}~${found(s)}~${s.text}`]),
    ];
  }
  /** The spots a link names. Never throws: what is not valid is left out. */
  function decodeTreasure(q) {
    const out = [];
    for (const item of String(q.get('trs') || '').split(',').slice(0, MAX_IN_LINK)) {
      const m = /^(\d{1,2})-(\d{1,4})-(\d{1,4})~([a-z0-9.-]{1,80})~([a-z0-9]{1,16})(?:~([a-z]{1,20})\.(\d{1,2}))?$/.exec(item);
      if (m) out.push({ level: Number(m[1]), x: Number(m[2]), y: Number(m[3]), code: m[4], seed: m[5], ...(m[6] ? { check: cleanCheck({ skill: m[6], dc: m[7] }) } : {}) });
    }
    for (const item of q.getAll('sec').slice(0, MAX_IN_LINK)) {
      const m = /^(\d{1,2})-(\d{1,4})-(\d{1,4})~([a-z]{1,20})\.(\d{1,2})~([^]*)$/.exec(item);
      if (m) out.push({ level: Number(m[1]), x: Number(m[2]), y: Number(m[3]), type: 'secret', check: cleanCheck({ skill: m[4], dc: m[5] }), text: cleanText(m[6]) });
    }
    return out;
  }
  /** Put a link's spots in the dungeon it built (one that is not on a room square is left out). Returns how many went in. */
  function placeTreasure(dungeon, spots) {
    let n = 0;
    for (const s of spots || []) {
      if (s.level < 1 || s.level > DM.levelCount(dungeon)) continue;
      const floor = DM.floorView(dungeon, s.level);
      if ((isSecret(s) ? addSecret(floor, s.x, s.y, s) : addTreasure(floor, s.x, s.y, parseOptionsCode(s.code), s.seed, s.check)).ok) n++;
    }
    return n;
  }

  /** A room's treasure in the text that tells whether a dungeon has been edited (DM.editState), '' for none; and that text without any treasure. */
  const stateOf = (s) => `${s.check ? `${s.check.skill}.${s.check.dc}~` : ''}${isSecret(s) ? encodeURIComponent(s.text) : `${optionsCode(s.options)}~${s.seed}`}`;
  const treasureState = (room) => (room.treasure || []).map((s) => `$${s.x}.${s.y}~${stateOf(s)}`).sort().join('');
  const withoutTreasure = (state) => state.replace(/\$\d+\.\d+~[\w.!~*'()%-]*/g, '');

  // ---- in words -----------------------------------------------------------------------------------------------------

  /** One line for a spot, like "Treasure Hoard, CR 3: 1,240 GP", or "Secret: Perception (WIS) DC 15". */
  function treasureLine(spot) {
    if (isSecret(spot)) return `Secret: ${checkText(spot.check)}`;
    if (!spot.loot) return `${kindOf(spot.options.mode).name}, not rolled yet`;
    return `${spot.loot.title}: ${Number(spot.loot.total).toLocaleString('en-US')} GP`;
  }

  /** The treasure as a Markdown note (for Obsidian), room by room. */
  function treasureMarkdown(dungeon) {
    const name = DM.cleanName(dungeon.name);
    const out = ['---', 'type: dungeon-treasure', ...(name ? [`dungeon: ${JSON.stringify(name)}`] : []), `seed: ${JSON.stringify(String(dungeon.seed))}`, '---', '', `# Treasure and secrets${name ? `, ${name}` : ''}`, ''];
    let last = null;
    for (const { room, spot } of treasureList(dungeon)) {
      if (room !== last) out.push(`## Room ${DM.roomTag(room)}${room.name ? `: ${room.name}` : ''}`, '');
      last = room;
      out.push(`**${treasureLine(spot)}** (square ${spot.x + 1} across, ${spot.y + 1} down)`, '');
      if (isSecret(spot)) out.push(...(spot.text.trim() ? [spot.text.trim(), ''] : []));
      else if (spot.check) out.push(`Secret: ${checkText(spot.check)}`, '');
      if (spot.loot) {
        for (const l of spot.loot.list) out.push(`- ${l.url && l.name ? `[${l.name}](${l.url})${l.text.slice(l.name.length)}` : l.text}`);
        out.push('', `[Open in the Loot Generator](${spot.loot.link})`, '');
      }
    }
    return `${out.join('\n').trimEnd()}\n`;
  }

  Object.assign(DM, {
    TREASURE_KINDS: KINDS,
    treasureKind: kindOf,
    cleanTreasureOptions: cleanOptions,
    treasureOptionsCode: optionsCode,
    parseTreasureOptions: parseOptionsCode,
    firstTreasureOptions: firstOptions,
    SEARCH_SKILLS, OTHER_SKILLS, SECRET_TEXT_MAX: MAX_TEXT, cleanCheck, checkText, cleanSecretText: cleanText, isSecretSpot: isSecret,
    treasureAt, treasureProblem, addTreasure, addSecret, removeTreasure, moveTreasure, treasureList,
    treasurePending, rollTreasureSpot, applyTreasureSpots,
    treasureForLink, encodeTreasure, decodeTreasure, placeTreasure, treasureState, withoutTreasure,
    treasureLine, treasureMarkdown,
  });
})();
