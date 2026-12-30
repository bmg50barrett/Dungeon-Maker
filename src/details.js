/*
 * What is in each room, in words, for the page of details that is printed after the map: its name, encounter, treasure,
 * secrets, and the doors and stairs worth a note. Pure functions, no page, so they can be tested without a browser.
 */
(function () {
  const DM = (globalThis.DM = globalThis.DM || {});

  const fmt = (n) => Number(n || 0).toLocaleString('en-US');

  /** Where in its room a spot is, as seen on the map: "upper left", "middle"... (used where a room has several). */
  function whereInRoom(room, spot) {
    const b = room.bbox;
    const third = (at, from, size, names) => names[Math.min(2, Math.floor((3 * (at + 0.5 - from)) / size))];
    const v = third(spot.y, b.y, b.h, ['upper', '', 'lower']);
    const h = third(spot.x, b.x, b.w, ['left', '', 'right']);
    return `${v} ${h}`.trim() || 'middle';
  }

  /** The encounter of a room, as parts of its details (the fight, and its loot if that was rolled). */
  function encounterDetails(e) {
    if (e.loot) return [{ title: `Loot: ${e.loot.name}`, lines: [e.loot.text, e.loot.use].filter(Boolean), list: [] }];
    if (!e.ok) return [{ title: `Encounter: ${e.type}`, lines: [`Nothing fits (${e.summary}).`], list: [] }];
    const lines = [];
    if (e.text) lines.push(`${e.text}${e.faction ? ` ${e.faction}.` : ''}`);
    const list = e.creatures.map((c) => `${c.count}× ${c.name} (CR ${c.cr}, ${c.source}), ${fmt(c.xp)} XP${c.count > 1 ? ' each' : ''}`);
    const after = [`${fmt(e.xp)} XP, ${e.difficulty}.`];
    if (e.spot) after.push(`${e.spot.name}. ${e.spot.effect}`);
    const out = [{ title: `Encounter: ${e.theme}`, lines, list, after }];
    if (e.treasure) out.push({ title: 'Loot of the encounter', lines: [`${e.treasure.summary}.`], list: e.treasure.list.map((x) => x.text) });
    return out;
  }

  /** A treasure or a secret on the map. */
  function spotDetails(room, spot) {
    const where = room.treasure.length > 1 ? ` (${whereInRoom(room, spot)})` : '';
    if (DM.isSecretSpot(spot)) return { title: `Secret${where}`, lines: [`Found with ${DM.checkText(spot.check)}.`, spot.text.trim()].filter(Boolean), list: [] };
    return {
      title: `${spot.check ? 'Secret treasure' : 'Treasure'}${where}`,
      lines: [...(spot.check ? [`Found with ${DM.checkText(spot.check)}.`] : []), `${DM.treasureLine(spot)}.`],
      list: spot.loot ? spot.loot.list.map((x) => x.text) : [],
    };
  }

  /** The ways in and out worth a note: secret and locked doors, entrances and stairs, a line each. `floor` is a DM.floorView. */
  function wayLines(floor, room) {
    const lines = [];
    const tagOf = (id) => DM.roomTag(floor.rooms.find((r) => r.id === id));
    for (const e of floor.entrances) if (e.room === room.id) lines.push(`${e.kind === 'stairs' ? 'Stairs entrance' : 'Entrance'} ${e.label}`);
    for (const s of floor.stairs || []) if (s.room === room.id) lines.push(`Stairs ${s.letter} ${s.dir} to level ${s.to}`);
    for (const c of floor.connections) {
      for (const o of c.openings) {
        if (o.style !== 'secret' && o.style !== 'locked') continue;
        const between = c.type === 'door'; // straight from room to room; otherwise the door is between one room and the hallway
        if (between ? !c.rooms.includes(room.id) : o.room !== room.id) continue;
        const to = between ? `room ${tagOf(c.rooms.find((id) => id !== room.id))}` : 'the hallway';
        lines.push(`${o.style === 'secret' ? 'Secret' : 'Locked'} door to ${to}`);
      }
    }
    return [...new Set(lines)].map((line) => {
      const n = lines.filter((l) => l === line).length;
      return n > 1 ? `${line} (${n})` : line;
    });
  }

  /**
   * The details of the rooms on the levels asked for: { rooms: [{ level, tag, name, ways, parts }], bare: [tags] }. `parts` is
   * [{ title, lines, list, after }]: encounter, loot, treasure, secrets. `bare` are the rooms with nothing to tell. Rooms go by
   * level, then number. With nothing in any room but entrances and stairs, `rooms` is empty: the map says it all.
   */
  function roomDetails(dungeon, levels) {
    const rooms = [];
    const bare = [];
    let worth = false;
    for (const n of levels) {
      const floor = DM.floorView(dungeon, n);
      for (const room of [...floor.rooms].sort((a, b) => a.label - b.label)) {
        const name = typeof room.name === 'string' ? room.name.trim() : '';
        const ways = wayLines(floor, room);
        const parts = [...(room.encounter ? encounterDetails(room.encounter) : []), ...(room.treasure || []).map((s) => spotDetails(room, s))];
        if (name || parts.length || ways.some((w) => /^(Secret|Locked)/.test(w))) worth = true;
        if (name || parts.length || ways.length) rooms.push({ level: n, tag: DM.roomTag(room), name, ways, parts });
        else bare.push(DM.roomTag(room));
      }
    }
    return worth ? { rooms, bare } : { rooms: [], bare: [] };
  }

  DM.roomDetails = roomDetails;
})();
