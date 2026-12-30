/*
 * UI glue: reads the form, runs the generator, hands the result to the renderer.
 */
(function () {
  const DM = globalThis.DM;
  const $ = (id) => document.getElementById(id);

  const FIELDS = ['roomCount', 'avgRoomSize', 'minRoomWidth', 'minRoomLength', 'sizeVariance', 'entrances', 'connectionRandomness', 'hallWidth', 'levels', 'levelStairs'];
  const renderer = new DM.DungeonRenderer($('map'));
  DM.renderer = renderer; // handy for poking around in the browser console
  let viewLevel = 1; // the level on the map (from 1), or 'all'

  // ---- collapsible columns ("blades") ----------------------------------------

  const BLADES_KEY = 'dungeonMaker.collapsedColumns';
  const bladeEls = () => Array.from(document.querySelectorAll('.blade'));

  function setBlade(blade, open) {
    const name = blade.querySelector('.blade-title').textContent;
    const toggle = blade.querySelector('.blade-toggle');
    blade.classList.toggle('collapsed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.title = `${open ? 'Collapse' : 'Expand'} ${name}`;
  }

  function saveBlades() {
    try {
      const closed = bladeEls().filter((b) => b.classList.contains('collapsed')).map((b) => b.dataset.blade);
      localStorage.setItem(BLADES_KEY, JSON.stringify(closed));
    } catch (err) {
      // storage can be blocked (private mode, file:// in some browsers): the columns just open afresh next time
    }
  }

  function restoreBlades() {
    let closed = ['rooms', 'encounters', 'treasure', 'export', 'display']; // a first visit starts with only Layout and Hallways open, so a newcomer sees the main controls and the map; once the columns have been used, what was chosen wins
    try {
      const saved = JSON.parse(localStorage.getItem(BLADES_KEY));
      if (Array.isArray(saved)) closed = saved;
    } catch (err) {
      // nothing saved, or unreadable: start as on a first visit
    }
    // without the slide: the first dungeon is fitted to the map right after this, so the map must already have its final width
    const columns = $('params');
    columns.classList.add('restoring');
    for (const blade of bladeEls()) setBlade(blade, !closed.includes(blade.dataset.blade));
    void columns.offsetWidth; // (lays the page out now, before the slide is turned back on)
    columns.classList.remove('restoring');
  }

  /** A collapsed column cannot show its own error messages, so open any column that has one. */
  function openBladesWithErrors() {
    let changed = false;
    for (const blade of bladeEls()) {
      if (blade.classList.contains('collapsed') && blade.querySelector('.error:not(:empty)')) {
        setBlade(blade, true);
        changed = true;
      }
    }
    if (changed) saveBlades();
  }

  for (const blade of bladeEls()) {
    blade.querySelector('.blade-toggle').addEventListener('click', () => {
      setBlade(blade, blade.classList.contains('collapsed'));
      saveBlades();
    });
  }
  restoreBlades();

  // ---- helper text: each field's tip shows from its inset "i" (aeldara.js, shared by the three tools) ----------------------

  function readParams() {
    const params = {};
    for (const f of FIELDS) params[f] = $(f).value;
    params.connectionType = $('connectionTypeSelect').value;
    params.edgeEntrancesOnly = $('edgeEntrancesOnly').checked;
    params.building = $('building').checked;
    if (params.building) {
      params.footprint = $('footprintSelect').value;
      params.circulation = $('circulationSelect').value;
    }
    params.roomShapes = shapeBoxes().filter((box) => box.checked).map((box) => box.value);
    params.hallTypes = hallBoxes().filter((box) => box.checked).map((box) => box.value);
    params.hallDoors = $('hallDoorsSelect').value;
    params.doubleDoors = $('doubleDoorsSelect').value;
    params.spacing = $('spacingSelect').value;
    params.layout = $('layoutSelect').value;
    params.seed = $('seed').value;
    return params;
  }

  function shapeBoxes() {
    return Array.from(document.querySelectorAll('input[name="roomShape"]'));
  }

  function hallBoxes() {
    return Array.from(document.querySelectorAll('input[name="hallType"]'));
  }

  /** Show (or clear) the error under a group of chips and outline the group. */
  function showGroupError(id, msg) {
    $('err-' + id).textContent = msg;
    $(id).classList.toggle('invalid', Boolean(msg));
  }

  function showErrors(errors) {
    for (const f of FIELDS) {
      const msg = errors[f] || '';
      $('err-' + f).textContent = msg;
      $(f).setAttribute('aria-invalid', msg ? 'true' : 'false');
    }
    showGroupError('roomShapes', errors.roomShapes || '');
    showGroupError('hallTypes', errors.hallTypes || '');
    showGroupError('hallDoors', errors.hallDoors || '');
    showGroupError('doubleDoors', errors.doubleDoors || '');
    showGroupError('spacing', errors.spacing || '');
    showGroupError('layout', errors.layout || '');
    openBladesWithErrors();
  }

  function updateShapesHint() {
    const boxes = shapeBoxes();
    const on = boxes.filter((box) => box.checked).length;
    $('shapesHint').textContent = on === 0 ? 'Switch on at least one shape' : `${on} of ${boxes.length} shapes on`;
    if (on > 0) showGroupError('roomShapes', '');
    updateGuard();
  }

  /** Whether the current connection settings can build hallways at all (a blank or bad randomization counts as yes). */
  function hallwaysPossible() {
    const pct = whole('connectionRandomness', 0, 100);
    if (pct === null) return true;
    return DM.hallwaysPossible({ connectionType: $('connectionTypeSelect').value, connectionRandomness: pct });
  }

  const DOORS_HINTS = {
    none: 'Every opening, from a hallway or between rooms, is an open archway',
    less: 'About 1 in 3 openings, from hallways and between rooms, have a door',
    more: 'About 2 in 3 openings, from hallways and between rooms, have a door',
    all: 'Every opening, from a hallway or between rooms, has a door',
  };

  function updateDoorsHint() {
    const choice = $('hallDoorsSelect').value;
    $('hallDoorsHint').textContent = DOORS_HINTS[choice];
    updateDoubleDoors();
  }

  const DOUBLE_HINTS = {
    none: 'Every opening into a wide hallway is 1 square wide',
    less: 'About 1 in 3 openings into wide hallways are 2 squares wide, with or without doors',
    more: 'About 2 in 3 openings into wide hallways are 2 squares wide, with or without doors',
    all: 'Every opening into a wide hallway is 2 squares wide where that fits, with or without doors',
  };

  /** Double doors and wide archways only go into hallways 2 or more squares wide: at a width of 1 the choice is greyed out and not used. */
  function updateDoubleDoors() {
    const width = whole('hallWidth', 1, 10);
    const off = width === 1;
    const select = $('doubleDoorsSelect');
    select.disabled = off;
    $('doubleDoors').classList.toggle('locked', off);
    $('doubleDoorsHint').textContent = off ? 'Not used: hallways are 1 square wide' : DOUBLE_HINTS[select.value];
  }

  const SPACING_HINTS = {
    compact: 'Rooms can touch · rooms a hallway joins are up to 4 squares apart · spines run longer',
    normal: 'Rooms 1–6 squares apart · except rooms joined by a door, which touch · spines run longer',
    spaced: 'Rooms 2–12 squares apart · except rooms joined by a door, which touch · spines run longer',
  };

  const LAYOUT_HINTS = {
    random: 'Rooms grow outward in any direction',
    cathedral: 'A long nave crossed by a transept, like a church floor plan',
    ring: 'Rooms circle an empty courtyard and close into a loop',
    spiral: 'Rooms wind outward in a spiral · the first two entrances are at its two ends',
    gauntlet: 'One chain of rooms, each joined only to the next, snaking back and forth (with Branching on, a hallway can fork to a one-room dead end) · the first two entrances are at its two ends',
    radial: 'The biggest room in the middle, every hallway running out from it like spokes, other rooms along them',
    mainst: 'One very long straight hallway, up and down the map, with the rooms and branches along it',
    square: 'Packed into a square footprint',
    long: 'A tall, narrow dungeon, longer up and down than across',
    wide: 'A wide, shallow dungeon, longer across than up and down',
  };

  function updateLayoutHint() {
    $('layoutHint').textContent = LAYOUT_HINTS[$('layoutSelect').value] || '';
  }

  function updateSpacingHint() {
    $('spacingHint').textContent = SPACING_HINTS[$('spacingSelect').value] || '';
  }

  function updateHallTypesHint() {
    const boxes = hallBoxes();
    const on = boxes.filter((box) => box.checked).map((box) => box.value);
    const starts = on.some((v) => DM.HALL_KINDS.includes(v));
    const possible = hallwaysPossible();
    let text;
    if (!possible) {
      text = 'Not used: every connection is a doorway';
    } else if (!starts) {
      text = `${on.length} of ${boxes.length} types on · none of them can start a hallway`;
    } else {
      const notes = [];
      if (!on.includes('branching')) notes.push(on.includes('spine') ? 'only spines serve more than two rooms' : 'every hallway joins just two rooms');
      text = `${on.length} of ${boxes.length} types on` + (notes.length > 0 ? ` · ${notes.join(' · ')}` : '');
    }
    $('hallTypesHint').textContent = text;
    if (starts || !possible) showGroupError('hallTypes', '');
    updateGuard();
  }


  /** The field's value as a whole number within [lo, hi], or null if it is blank or out of range. */
  function whole(id, lo, hi) {
    const text = $(id).value.trim();
    const n = Number(text);
    return text !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : null;
  }

  function updateHints() {
    const avg = Number($('avgRoomSize').value);
    const sizeHint = $('sizeHint');
    if (Number.isInteger(avg) && avg >= 1 && avg <= 999) {
      const side = Math.sqrt(avg);
      sizeHint.textContent = `${avg} ${avg === 1 ? 'square' : 'squares'} ≈ ${avg * 25} sq ft (about ${Math.round(side * 5)}×${Math.round(side * 5)} ft)`;
    } else {
      sizeHint.textContent = 'Squares per room, 1–999';
    }

    const minW = whole('minRoomWidth', 1, 30);
    const minL = whole('minRoomLength', 1, 30);
    const minHint = $('minSizeHint');
    let base = avg; // what rooms are built around: the average, or the smallest room if that is bigger
    let raised = false;
    if (minW === null || minL === null) {
      minHint.textContent = 'Least a room measures across and up and down, 1–30 squares each';
    } else if (minW === 1 && minL === 1) {
      minHint.textContent = 'No minimum: rooms can be a single square';
    } else {
      const area = minW * minL;
      raised = Number.isInteger(avg) && avg >= 1 && avg < area;
      if (raised) base = area;
      minHint.textContent =
        `Every room is at least ${minW} wide × ${minL} long (${minW * 5}×${minL * 5} ft)` +
        (raised ? `, so rooms are built around ${area} squares instead of ${avg}` : '');
    }

    const pct = Number($('sizeVariance').value);
    const varianceHint = $('varianceHint');
    if (Number.isInteger(pct) && pct >= 0 && pct <= 100 && Number.isInteger(avg) && avg >= 1) {
      const sd = (base * pct) / 100;
      varianceHint.textContent =
        pct === 0
          ? 'Every room the same size'
          : `Std deviation ±${sd < 10 ? sd.toFixed(1) : Math.round(sd)} squares (${pct}% of ${raised ? `the ${base}-square base` : 'the average'})`;
    } else {
      varianceHint.textContent = 'Standard deviation, % of the average (0–100)';
    }

    updateRandomnessHint();
    updateSpacingHint();
    updateLayoutHint();
    updateLevelsHint();
  }

  /** The Levels hint, and the stairs input, which only means something with more than one level. */
  function updateLevelsHint() {
    const n = whole('levels', 1, 20);
    const stairs = whole('levelStairs', 1, 10);
    const many = n === null || n > 1; // (a blank or bad number leaves the stairs input alone)
    $('levelStairs').disabled = !many;
    $('levelsHint').textContent = n === null ? '1–20 floors' : n === 1 ? 'One floor' : `${n} floors, each built from the same settings · level 1 has the entrances`;
    $('levelStairsHint').textContent = !many
      ? 'Needs more than one level'
      : stairs === null
        ? 'Stairs between each pair of floors, 1–10'
        : `${stairs} ${stairs === 1 ? 'stair' : 'stairs'} between each pair of floors, in the same square on both`;
  }

  function updateRandomnessHint() {
    const pct = Number($('connectionRandomness').value);
    const hint = $('randomnessHint');
    const other = $('connectionTypeSelect').value === 'hall' ? 'doorways' : 'hallways';
    const chosen = other === 'doorways' ? 'hallways' : 'doorways';
    if (!Number.isInteger(pct) || pct < 0 || pct > 100 || $('connectionRandomness').value.trim() === '') {
      hint.textContent = 'Chance a connection uses the other type (0–100)';
    } else if (pct === 0) {
      hint.textContent = `Every connection is ${chosen} (where the layout allows)`;
    } else if (pct === 100) {
      hint.textContent = `Every connection is ${other} (where the layout allows)`;
    } else {
      const oneIn = 100 / pct;
      const ratio = Math.abs(oneIn - Math.round(oneIn)) < 0.2 ? `${Math.round(oneIn)}` : oneIn.toFixed(1);
      hint.textContent = `About 1 in ${ratio} connections are ${other} instead of ${chosen}`;
    }
    // whether hallways can occur at all depends on these settings
    updateHallTypesHint();
    updateDoorsHint();
  }

  function updateEdgeOnlyHint() {
    const on = $('edgeEntrancesOnly').checked;
    $('edgeOnlyState').textContent = on ? 'On' : 'Off';
    $('edgeOnlyHint').textContent = on
      ? 'Entrances are doors in the outer walls.'
      : 'Entrances can be in any room. Rooms buried inside get a stairway to the surface.';
  }

  // Building mode sets some inputs itself, so those are switched off (and tinted) while it is on.
  const BUILDING_LOCKED = ['layoutSelect', 'spacingSelect', 'connectionTypeSelect'];
  const FOOTPRINT_TIPS = { rect: 'The outline: a plain rectangle', courtyard: 'The outline: rooms round an open courtyard', random: 'The outline: a rectangle or a courtyard, picked at random' };
  const CIRCULATION_TIPS = {
    corridor: 'Corridors with rooms off both sides (a cloister round a courtyard)',
    hall: 'One great hall (or the courtyard) that most rooms open off',
    rooms: 'No corridors: rooms open into one another',
    mix: 'A corridor leading to a great hall (a three-sided cloister round a courtyard)',
  };
  function updateModes() {
    const building = $('building').checked;
    $('buildingState').textContent = building ? 'On' : 'Off';
    $('buildingHint').textContent = building
      ? 'Laid out like architecture: a neat outline cut into rooms that share walls.'
      : 'Off: rooms are placed one by one, with rock between them.';
    $('buildingOptions').hidden = !building;
    $('footprintHint').textContent = FOOTPRINT_TIPS[$('footprintSelect').value] || '';
    $('circulationHint').textContent = CIRCULATION_TIPS[$('circulationSelect').value] || '';
    const lock = (id, on) => {
      $(id).disabled = on;
      $(id).closest('.field').classList.toggle('locked', on); // tinted, so it is plain which inputs are taken over
    };
    for (const f of BUILDING_LOCKED) lock(f, building);
    for (const box of shapeBoxes()) box.disabled = building;
    $('roomShapes').classList.toggle('locked', building);
    for (const id of ['shapesAll', 'shapesNone']) if ($(id)) $(id).disabled = building;
    for (const box of hallBoxes()) box.disabled = building;
    $('hallTypes').classList.toggle('locked', building);
    for (const btn of $('hallTypes').querySelectorAll('.link-btn')) btn.disabled = building;
    updateGuard(); // (last: it looks at which shapes can be used)
  }

  function row(label, value) {
    return `<dt>${label}</dt><dd>${value}</dd>`;
  }

  function showSummary(d, ms) {
    const s = d.stats;
    const levels = DM.levelCount(d);
    const floors = [d, ...(d.floors || [])]; // every floor's own figures
    const total = (key) => floors.reduce((n, f) => n + f.stats[key], 0);
    const ftW = d.width * d.cellSizeFt;
    const ftH = d.height * d.cellSizeFt;
    const warnings = d.warnings.map((w) => `<p class="warn">${escapeHtml(w)}</p>`).join('');
    const rooms = levels > 1 ? `${total('rooms')} (${s.rooms} on each level)` : s.rooms;
    const mean = floors.reduce((n, f) => n + f.stats.meanRoomArea, 0) / floors.length;
    const halls = total('hallConnections');
    const multi = total('multiRoomHalls');
    $('summary').innerHTML =
      '<dl>' +
      (levels > 1 ? row('Levels', levels) + row('Stairs', d.stairs.length) : '') +
      (d.building ? row('Building', `${{ rect: 'Rectangle', courtyard: 'Courtyard' }[d.building.footprint]}, ${{ corridor: 'corridors', hall: 'great hall', rooms: 'room to room', mix: 'mix' }[d.building.circulation]}`) : '') +
      row('Rooms', rooms) +
      row('Avg room size', `${mean.toFixed(1)} sq`) +
      row('Hallways', multi > 0 ? `${halls} (${multi} serve 3+ rooms)` : halls) +
      row('Doorways', total('doorConnections')) +
      row('Entrances', s.stairsEntrances > 0 ? `${s.entrances} (${s.stairsEntrances} stairs)` : s.entrances) +
      row('Footprint', `${d.width}×${d.height} sq (${ftW}×${ftH} ft)`) +
      row('Seed', escapeHtml(d.seed)) +
      row('Built in', `${Math.max(1, Math.round(ms))} ms`) +
      '</dl>' +
      warnings;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  const generateButtons = [$('generate'), $('generateRandom')];
  const generateLabels = generateButtons.map((b) => b.querySelector('.btn-label').textContent);
  const generateTitles = generateButtons.map((b) => b.title);

  // ---- none-selected guard ------------------------------------------------------------
  // A chip group with nothing on (room shapes, hallway types) can't build anything: the Generate buttons are
  // greyed out with a warning mark and a tooltip, and the group says what is missing (as in the Encounter Roller).
  // A group that is locked or not used (building mode, no hallways) doesn't count.
  let generating = false;
  function missingChoices() {
    const building = $('building').checked;
    const none = (boxes) => !boxes.some((box) => box.checked && !box.disabled);
    const missing = [];
    if (!building && none(shapeBoxes())) missing.push(['roomShapes', 'At least 1 room shape must be selected.', 'No room shapes are selected in Rooms.']);
    if (!building && hallwaysPossible() && !hallBoxes().some((box) => box.checked)) missing.push(['hallTypes', 'At least 1 hallway type must be selected.', 'No hallway types are selected in Hallways.']);
    return missing.concat(encounterMissing());
  }
  function updateGuard() {
    const missing = missingChoices();
    for (const id of ['roomShapes', 'hallTypes']) $('need-' + id).hidden = !missing.some(([m]) => m === id);
    const blocked = missing.length > 0;
    // The buttons are not disabled (a disabled button gets no hover, so its warning triangle could not show its tip): they are
    // marked aria-disabled, and pressing them does nothing. The triangle's tip says what is missing, and where.
    const tip = $('blockedTip');
    tip.textContent = '';
    if (blocked) {
      tip.append(missing.length === 1 ? missing[0][2] : 'Nothing can be built yet:');
      if (missing.length > 1) {
        const list = document.createElement('ul');
        list.className = 'info-list';
        for (const [, , why] of missing) list.append(Object.assign(document.createElement('li'), { textContent: why }));
        tip.append(list);
      }
    } else if (tip.classList.contains('open') && window.Aeldara) Aeldara.hideInfo();
    generateButtons.forEach((b, i) => {
      b.classList.toggle('blocked', blocked);
      b.title = blocked ? '' : generateTitles[i];
      if (blocked) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
      if (blocked) b.setAttribute('aria-describedby', 'blockedTip');
      else b.removeAttribute('aria-describedby');
      if (!generating) b.disabled = false;
    });
  }

  // ---- edit mode ---------------------------------------------------------------------
  // The Edit button on the map lets a click on a door change it (door, locked, secret, none), and lets
  // hallways be drawn and deleted. The changes are made to the dungeon on the page (DM.current), so the
  // picture, the data and printing have them; a share link does not (it holds the settings, and
  // rebuilds the dungeon from them). Anything that builds a new dungeon would lose them, so those
  // buttons ask first.

  /** The doors and hallways as they were when the dungeon was built (DM.editState), to tell whether anything has been changed since. */
  let editsAsBuilt = '';
  /** Each level's part of that text (DM.editState), kept up to date as levels are built again: to tell whether one level has been changed. */
  let floorsAsBuilt = [];
  const floorStates = (d) => DM.editState(d).split('||').slice(0, DM.levelCount(d));
  /** Has anything been changed (and not changed back) since the dungeon was built? (Its name is not an edit: see below.) */
  const editsMade = () => !!DM.current && (DM.editState(DM.current) !== editsAsBuilt || DM.allRooms(DM.current).some(DM.isPlacedEncounter)); // (rolled encounters are not edits, but placed ones are)
  const worthKeeping = () => editsMade() || !!(DM.current && dungeonName());
  let builtMs = 0; // how long the dungeon on the map took to build, for the summary

  // ---- keeping the edited dungeon between visits --------------------------------------------
  // Once the dungeon has been changed (a door, a hallway, a room, stairs, a name), the whole dungeon is kept in this browser
  // (localStorage) after each change, and the next visit brings it back instead of building a new one. A dungeon nobody has
  // changed is not kept (as before, a visit starts with a new one), and the kept one goes when a new dungeon is built. The
  // undo history is not kept. A share link in the address bar wins over a kept dungeon, which stays until something is
  // changed or a new dungeon is built.

  const KEPT_KEY = 'dungeonMaker.dungeon';
  let startingUp = true; // true until the first dungeon is on the page

  const forgetDungeon = () => {
    try {
      localStorage.removeItem(KEPT_KEY);
    } catch (err) {
      // storage cannot be reached: nothing was kept
    }
  };

  /** Keep the dungeon if it has been changed since it was built, or has a name; otherwise drop what was kept. */
  function saveDungeon() {
    if (!DM.current || !worthKeeping()) return forgetDungeon();
    try {
      localStorage.setItem(KEPT_KEY, DM.encodeKept({ dungeon: DM.current, asBuilt: editsAsBuilt, floors: floorsAsBuilt, builtMs }));
    } catch (err) {
      // storage is blocked (private mode, a local file in some browsers) or full: say so, once, so nobody counts on it
      setExportStatus('Your edits could not be kept on this device. Save the picture or the data to keep them.');
    }
  }

  /** Bring back the dungeon that was kept, if there is one that still makes sense. Returns whether it did. */
  function restoreDungeon() {
    let text = null;
    try {
      text = localStorage.getItem(KEPT_KEY);
    } catch (err) {
      return false;
    }
    if (text === null) return false;
    const kept = DM.decodeKept(text);
    if (!kept) {
      forgetDungeon();
      return false;
    }
    try {
      DM.current = kept.dungeon;
      if (kept.dungeon.encounters) {
        encSettings = DM.cleanEncounterSettings(kept.dungeon.encounters.settings);
        encNone = { diffs: false, envs: false, types: false, books: false };
      }
      showEncounterSettings();
      editsAsBuilt = kept.asBuilt;
      floorsAsBuilt = kept.floors;
      builtMs = kept.builtMs;
      editHistory.clear();
      updateHistoryButtons();
      showFloor();
      showSummary(kept.dungeon, builtMs);
      showDungeonName();
      if (!worthKeeping()) throw new Error('the kept dungeon has no edits and no name');
      $('canvasHint').textContent = `Your ${editsMade() ? 'edited ' : ''}dungeon is back as you left it. Generate Dungeon builds a new one.`;
      return true;
    } catch (err) {
      console.error(err);
      DM.current = null;
      forgetDungeon();
      return false;
    }
  }

  const DISCARD_WORDS = { title: $('discardTitle').textContent, text: $('discardText').textContent, button: $('discardConfirm').textContent, keep: $('discardKeep').textContent };

  /** The warning before edits are thrown away (with other words for other things that throw them away). Resolves true if the user goes ahead. */
  function askToDiscardEdits(words = DISCARD_WORDS) {
    const dialog = $('discardDialog');
    $('discardTitle').textContent = words.title;
    $('discardText').textContent = words.text;
    $('discardConfirm').textContent = words.button;
    $('discardKeep').textContent = words.keep || DISCARD_WORDS.keep;
    if (typeof dialog.showModal !== 'function') return Promise.resolve(window.confirm(`${words.text} Go ahead?`));
    return new Promise((resolve) => {
      dialog.returnValue = '';
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'discard'), { once: true });
      dialog.showModal();
    });
  }

  /** Run `action`, which builds a new dungeon: at once if no door was edited, otherwise only if the user agrees. */
  function ifEditsDiscarded(action, onCancel) {
    if (!editsMade()) return action();
    return askToDiscardEdits().then((go) => {
      if (go) action();
      else if (onCancel) onCancel();
    });
  }

  // a click outside the box (on the dimmed page) is the same as Keep editing
  $('discardDialog').addEventListener('click', (e) => {
    if (e.target === $('discardDialog')) $('discardDialog').close('');
  });

  /** The legend lists only what the map on show has (Room and Wall always); the same rule as the printout's key. */
  function updateDoorLegend() {
    const n = renderer.doorCounts();
    const d = renderer.dungeon;
    const doors = (renderer.model && renderer.model.doors) || [];
    $('legendHall').hidden = !d || d.halls.length === 0;
    $('legendDoor').hidden = !doors.some((door) => !door.entrance && !door.locked);
    $('legendLocked').hidden = n.locked === 0;
    $('legendSecret').hidden = n.secret === 0;
    $('legendEntrance').hidden = !d || !d.entrances.some((e) => e.kind !== 'stairs');
    $('legendStairsEntrance').hidden = !d || !d.entrances.some((e) => e.kind === 'stairs');
    $('legendLevelStairs').hidden = !d || (d.stairs || []).length === 0;
    $('legendEncounter').hidden = !d || !d.rooms.some((r) => r.encounter);
    const spots = d ? d.rooms.flatMap((r) => r.treasure || []) : [];
    $('legendTreasure').hidden = !spots.some((s) => !DM.isSecretSpot(s) && !s.check);
    $('legendHidden').hidden = !spots.some((s) => !DM.isSecretSpot(s) && s.check);
    $('legendFound').hidden = !spots.some(DM.isSecretSpot);
  }

  // ---- the dungeon's name -------------------------------------------------------------
  // The name (dungeon.name on the dungeon on the page) is typed straight into the top left corner of the map. It goes on the
  // picture and the printout, into the file names, the data, the notes and the share link, the players' too. It belongs to the
  // work, not to one roll of the dice: a dungeon built again keeps it (so nothing asks before building), and only a share
  // link, Reset all or typing changes it.

  const dungeonName = () => DM.cleanName(DM.current && DM.current.name);

  function setDungeonName(dungeon, name) {
    if (DM.cleanName(name)) dungeon.name = DM.cleanName(name);
    else delete dungeon.name;
  }

  function sizeDungeonName() {
    const box = $('dungeonName');
    const text = $('dungeonNameSize');
    const style = $('dungeonNameBox').style;
    text.textContent = box.value || box.placeholder;
    // a long name is written smaller, down to a size that can still be read, before the end of it is cut off
    style.removeProperty('--name-size');
    if (text.scrollWidth > text.clientWidth) style.setProperty('--name-size', `${Math.max(17, Math.floor((26 * text.clientWidth) / text.scrollWidth))}px`);
  }

  /** The name box and the title of the page (which browsers print, and offer as the name of a PDF) say what the dungeon is called. */
  function showDungeonName() {
    $('dungeonName').value = dungeonName();
    sizeDungeonName();
    document.title = [dungeonName(), 'Dungeon Drafter'].filter(Boolean).join(' - ');
  }

  {
    const box = $('dungeonName');
    let before = null; // the dungeon as it was when typing began: a name typed is one step to undo
    let was = '';
    box.addEventListener('focus', () => {
      before = snapshotNow();
      was = dungeonName();
    });
    box.addEventListener('input', () => {
      sizeDungeonName();
      if (!DM.current) return;
      setDungeonName(DM.current, box.value);
      saveDungeon();
    });
    box.addEventListener('blur', () => {
      showDungeonName(); // (tidied)
      if (before && dungeonName() !== was) recordEdit('Name the dungeon', before);
      before = null;
    });
    box.addEventListener('keydown', (e) => {
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
      e.preventDefault();
      if (e.key === 'Escape' && DM.current) { // (put back)
        setDungeonName(DM.current, was);
        saveDungeon();
      }
      box.blur();
    });
    // a click on the map is the end of typing (the map keeps the click to itself, so the box would not hear of it)
    $('map').addEventListener('pointerdown', () => box.blur(), true);
    // as wide as it likes, up to the buttons at the right
    const room = new ResizeObserver(() => {
      const stack = $('mapStack').clientWidth;
      const buttons = $('mapStack').querySelector('.toolbar-row').offsetWidth;
      $('dungeonNameBox').style.setProperty('--name-room', `${Math.max(140, stack - buttons - 60)}px`);
      sizeDungeonName();
    });
    room.observe($('mapStack'));
    if (document.fonts) document.fonts.ready.then(sizeDungeonName);
    room.observe($('mapStack').querySelector('.toolbar-row'));
  }

  // ---- room names ---------------------------------------------------------------------
  // Each room may be given a name (room.name on the dungeon on the page). The Room names button on the map opens a
  // panel over it with a box for each room; the panel scrolls inside itself, so a dungeon of dozens of rooms is no
  // trouble. Names are not drawn on the map: the picture and the printout list them in a key, and the data has them.
  // Like edits, a share link does not.

  const MAX_ROOM_NAME = 60;
  const namePanelOpen = () => !$('roomPanel').hidden;

  function updateRoomNamesCount() {
    const rooms = DM.current ? DM.allRooms(DM.current) : [];
    const n = rooms.filter((r) => r.name).length;
    $('roomNamesCount').textContent = rooms.length === 0 ? '' : n === 0 ? `${rooms.length} rooms, none named` : `${n} of ${rooms.length} rooms named`;
  }

  /** One row (the room's number, then a text box) for each room, in number order, for the dungeon on show. */
  function showRoomNames(dungeon) {
    const list = $('roomNameList');
    list.textContent = '';
    if (!dungeon) {
      const none = document.createElement('p');
      none.className = 'room-name-empty';
      none.textContent = NO_DUNGEON;
      list.append(none);
      updateRoomNamesCount();
      return;
    }
    const inputs = [];
    for (const room of [...DM.allRooms(dungeon)].sort((a, b) => (a.level || 1) - (b.level || 1) || a.label - b.label)) {
      const row = document.createElement('div');
      row.className = 'room-name-row';
      const label = document.createElement('label');
      const inputId = `roomName${room.level || 1}-${room.id}`;
      label.htmlFor = inputId;
      label.textContent = DM.roomTag(room);
      const input = document.createElement('input');
      input.type = 'text';
      input.id = inputId;
      input.maxLength = MAX_ROOM_NAME;
      input.value = room.name || '';
      input.placeholder = 'Unnamed';
      input.autocomplete = 'off';
      input.setAttribute('aria-label', `Name of room ${DM.roomTag(room)}`);
      // a name typed in this box is one step, kept when the box is left (or Enter is pressed)
      let before = null;
      input.addEventListener('focus', () => (before = snapshotNow()));
      input.addEventListener('change', () => {
        if (before) recordEdit(`Name room ${DM.roomTag(room)}`, before);
        before = null;
      });
      input.addEventListener('input', () => {
        const name = input.value.replace(/\s+/g, ' ').trim();
        if (name) room.name = name;
        else delete room.name;
        updateRoomNamesCount();
        saveDungeon(); // (the step itself is recorded when the box is left)
      });
      // Enter goes on to the next room's box
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const next = inputs[inputs.indexOf(input) + 1];
        if (next) next.focus();
      });
      inputs.push(input);
      row.append(label, input);
      list.append(row);
    }
    layOutRoomNames();
    updateRoomNamesCount();
  }

  /**
   * Fill the left column of the room names to the bottom of the panel before starting the next one. While one column is
   * enough the panel is narrow. With more rooms than all the columns can show at once, the columns grow evenly and the
   * list scrolls down.
   */
  function layOutRoomNames() {
    const list = $('roomNameList');
    const panel = $('roomPanel');
    const rows = list.querySelectorAll('.room-name-row');
    const scrolled = list.scrollTop;
    list.classList.remove('by-column'); // (measured without it, so only the columns that fit are counted)
    panel.classList.add('one-column');
    if (!rows.length || !list.clientHeight) return;
    const measure = () => {
      const style = getComputedStyle(list);
      const gap = parseFloat(style.rowGap) || 0;
      const height = list.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      return {
        columns: style.gridTemplateColumns.split(' ').length,
        fit: Math.floor((height + gap) / (rows[0].getBoundingClientRect().height + gap)),
      };
    };
    let { columns, fit } = measure();
    if (rows.length > fit) {
      panel.classList.remove('one-column');
      ({ columns, fit } = measure());
      if (columns === 1) panel.classList.add('one-column'); // no room for a second column: no use being wider
    }
    // (a list that fits the narrow panel stays in its one column)
    list.style.setProperty('--rows', Math.max(1, fit, Math.ceil(rows.length / columns)));
    list.classList.add('by-column');
    list.scrollTop = scrolled;
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => layOutRoomNames()).observe($('roomNameList'));

  /** Show or hide the panel. It lies over the map, which stays where it is. Opening it puts the cursor in the first room's box. */
  function setRoomNamesOpen(open) {
    $('roomPanel').hidden = !open;
    $('roomNamesButton').setAttribute('aria-pressed', String(open));
    if (open) {
      if (encPanelOpen()) setEncountersOpen(false);
      showRoomNames(DM.current);
      const first = $('roomNameList').querySelector('input');
      if (first) first.focus();
    }
  }

  $('roomNamesButton').addEventListener('click', () => setRoomNamesOpen(!namePanelOpen()));
  $('closeRoomNames').addEventListener('click', () => {
    setRoomNamesOpen(false);
    $('roomNamesButton').focus();
  });
  $('roomPanel').addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    setRoomNamesOpen(false);
    $('roomNamesButton').focus();
  });
  $('clearRoomNames').addEventListener('click', () => {
    if (!DM.current) return;
    const token = snapshotNow();
    for (const room of DM.allRooms(DM.current)) delete room.name;
    showRoomNames(DM.current);
    recordEdit('Clear the room names', token);
  });

  // ---- encounters in the rooms -----------------------------------------------------------------------------------------
  // Each room can have an encounter from the Encounter Roller (see src/encounters.js). The roller is not part of this
  // page (it has its own repo and catalog): it is loaded from a copy of its headless build
  // (dist/encounters.js): one picked with Load encounters.js (kept in this browser), else a copy of the roller's repo beside
  // this one (a folder called duckweeds-encounter-roller), else the copy the roller publishes on GitHub Pages.
  // Encounters do not change the map and are not edits: a share link holds their settings and rerolls.

  const ROLLER_KEY = 'dungeonMaker.encounterRoller';
  const ROLLER_BESIDE = '../duckweeds-encounter-roller/dist/encounters.js';
  const ROLLER_PAGES = 'https://encounter.duckweed.dev/dist/encounters.js';
  let roller = null; // the roller's Encounters, once loaded
  let rollerProblem = ''; // why the last try to load it failed
  let rollerByHand = false; // the roller in use is a copy picked with Load encounters.js, which does not get updates
  let encSettings = DM.encounterDefaults(); // what the Encounters column is set to (used when rooms are rolled)
  let encNone = { diffs: false, envs: false, types: false, books: false }; // chip groups with nothing on (encSettings keeps the last choice)
  let pendingEncounters = null; // the encounters a link names ({ settings, rerolls, rooms }), for the dungeon it is about to build
  let pendingName = null; // the name a link gives the dungeon it is about to build ('' for none); null keeps the one on show
  let linkShortBends = false; // the link being opened is from before short hallways were straight (see generate)
  let linkNarrowArchways = false; // ... or from before Double doors set the width of open archways
  let linkClosedDoorways = false; // ... or from before Doors was about the doorways between rooms too

  const encPanelOpen = () => !$('encounterPanel').hidden;

  /** Run the roller's code (the text of encounters.js). Returns its Encounters, or null if the text is not the roller. */
  function runRoller(text) {
    const before = window.Encounters;
    window.Encounters = undefined;
    try {
      const el = document.createElement('script');
      el.textContent = text;
      document.head.append(el);
      el.remove();
    } catch (err) {
      // a script that cannot run: the check below says so
    }
    const E = window.Encounters;
    if (DM.usableRoller(E) && Array.isArray(E.catalog)) return E;
    window.Encounters = before;
    return null;
  }

  /** The roller is here: roll the encounters the dungeon on show is waiting for. */
  function rollerReady(E, { byHand = false, problem = '' } = {}) {
    roller = E;
    rollerByHand = byHand;
    rollerProblem = problem;
    trialFor = null; // (another roller, another catalog: count again what fits)
    const d = DM.current;
    if (d && encSettings.on && !DM.encounterList(d).rooms.length) applyEncounters(d, d.encounters || {});
    fillEncounterChoices();
    showEncounters();
    renderer.requestDraw();
    updateDoorLegend();
  }

  /** Load the roller kept in this browser, or else look for a copy beside this page. */
  function loadRoller() {
    let text = null;
    try {
      text = localStorage.getItem(ROLLER_KEY);
    } catch (err) {
      text = null;
    }
    const E = text ? runRoller(text) : null;
    if (E) return rollerReady(E, { byHand: true });
    if (text) rollerProblem = 'The encounter roller kept in this browser would not load. Load encounters.js again.';
    loadLiveRoller(rollerReady, showEncounters); // (none: the Encounters column says how to load it)
  }

  /** Load the roller from beside this page, or from its own site: `ready` gets its Encounters, or `none` is called. */
  function loadLiveRoller(ready, none) {
    const before = window.Encounters;
    window.Encounters = undefined; // (so that what is there after a script has run came from it)
    // each place in turn; one that is not there (or cannot be reached, offline) goes on to the next, and after the last the
    // roller is picked by hand
    const tryFrom = (sources) => {
      if (!sources.length) {
        window.Encounters = before;
        return none();
      }
      const el = document.createElement('script');
      el.src = sources[0];
      el.onload = () => (DM.usableRoller(window.Encounters) ? ready(window.Encounters) : tryFrom(sources.slice(1)));
      el.onerror = () => {
        el.remove();
        tryFrom(sources.slice(1));
      };
      document.head.append(el);
    };
    tryFrom([ROLLER_BESIDE, ROLLER_PAGES]);
  }

  /** Stop using the copy picked by hand. It is forgotten only once the live roller has loaded, so that offline it stays in use. */
  function useLiveRoller() {
    loadLiveRoller(
      (E) => {
        try {
          localStorage.removeItem(ROLLER_KEY);
        } catch (err) {
          // it was not kept, or it cannot be reached
        }
        rollerReady(E);
      },
      () => {
        rollerProblem = 'The live roller could not be reached, so your copy is still in use.';
        showEncounters();
      }
    );
  }

  // The Loot Generator (github.com/bmg50barrett/Loot-Generator) gives loot for a room's fight (see src/encounters.js). Like
  // the roller it is not part of this page: its loot.js comes from a copy of its repo beside this one (a folder called
  // Loot-Generator), else from its GitHub Pages site. Without it, Loot and Hoard say so.
  const LOOT_SOURCES = ['../Loot-Generator/loot.js', 'https://loot.duckweed.dev/loot.js'];
  let lootGen = null; // the Loot Generator's Loot, once loaded
  let lootTried = false; // every place has been tried
  function loadLootGenerator() {
    const tryFrom = (sources) => {
      if (!sources.length) {
        lootTried = true;
        showTreasure();
        return showEncounters();
      }
      const el = document.createElement('script');
      el.src = sources[0];
      el.onload = () => {
        if (!DM.usableLoot(window.Loot)) return tryFrom(sources.slice(1));
        lootGen = window.Loot;
        const d = DM.current;
        if (d) DM.applyTreasure(lootGen, d);
        if (d && DM.applyTreasureSpots(lootGen, d) && editsMade()) saveDungeon();
        showEncounters();
        showTreasure();
      };
      el.onerror = () => {
        el.remove();
        tryFrom(sources.slice(1));
      };
      document.head.append(el);
    };
    tryFrom(LOOT_SOURCES);
  }

  $('rollerFile').addEventListener('change', async () => {
    const file = $('rollerFile').files[0];
    $('rollerFile').value = '';
    if (!file) return;
    const text = await file.text();
    const E = runRoller(text);
    if (!E) {
      rollerProblem = `${file.name} is not the encounter roller. Pick dist/encounters.js from your copy of the Encounter Roller.`;
      return showEncounters();
    }
    let problem = '';
    try {
      localStorage.setItem(ROLLER_KEY, text);
    } catch (err) {
      problem = 'Loaded, but this browser would not keep it: you will need to load it again next time.';
    }
    rollerReady(E, { byHand: true, problem });
  });

  /**
   * Fill the column's choices: chance (a dropdown) and difficulty are this page's; the habitats and creature types are the
   * roller's own lists. Difficulty, habitats and creature types are on/off chips, all on to start (as in the roller's Single
   * encounter mode). All on is kept as no filter (every habitat, every type); none on can't roll, so it is kept only on the
   * page (encNone), and Generate and Reroll wait until one is switched on again.
   */
  function fillEncounterChoices() {
    const sel = $('encChance');
    sel.textContent = '';
    for (const x of DM.ENCOUNTER_CHANCES) sel.add(new Option(x.id === 'certain' ? 'Every room' : x.odds, x.id));
    sel.value = encSettings.chance;
    const word = (k) => k.charAt(0).toUpperCase() + k.slice(1);
    const chips = (id, items, isOn) => {
      const box = $(id);
      box.textContent = '';
      for (const [v, text] of items) {
        const label = document.createElement('label');
        label.className = 'chip';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = v;
        input.checked = isOn(v);
        input.addEventListener('change', readEncounterSettings);
        const body = document.createElement('span');
        body.className = 'chip-body';
        body.textContent = text;
        label.append(input, body);
        box.append(label);
      }
    };
    const diffs = encSettings.difficulty.split('+');
    chips('encDiffs', DM.ENCOUNTER_DIFFICULTIES.map((x) => [x.id, x.name]), (v) => !encNone.diffs && diffs.includes(v));
    const envs = roller && roller.ENVIRONMENTS ? roller.ENVIRONMENTS : ENC_ENVS;
    const envOn = encSettings.env ? encSettings.env.split('+') : null;
    chips('encEnvs', [...new Set([...envs, ...(envOn || [])])].map((k) => [k, word(k)]), (v) => !encNone.envs && (!envOn || envOn.includes(v)));
    const types = roller && roller.CREATURE_TYPES ? roller.CREATURE_TYPES : ENC_TYPES;
    const typesOn = encSettings.types.length ? encSettings.types : null;
    chips('encTypes', [...new Set([...types, ...(typesOn || [])])].map((t) => [t, word(t)]), (v) => !encNone.types && (!typesOn || typesOn.includes(v)));
    const count = (id, on, all) => ($(id).textContent = on > 0 && on < all ? `(${on} of ${all})` : '');
    count('encEnvCount', encNone.envs ? 0 : envOn ? envOn.length : envs.length, envs.length);
    count('encTypesCount', encNone.types ? 0 : typesOn ? typesOn.length : types.length, types.length);
    // (the books are only known once the roller is here)
    const books = roller && roller.BOOKS ? bookList() : [];
    $('encSources').hidden = !books.length;
    const booksOn = books.length && !encNone.books ? DM.encounterBooks(roller, encSettings.books) : [];
    chips('encBooks', books.map((b) => [b.key, b.name]), (v) => booksOn.includes(v));
    [...$('encBooks').querySelectorAll('.chip-body')].forEach((el, i) => {
      const n = document.createElement('small');
      n.textContent = books[i].count;
      n.title = `${books[i].count} creatures`;
      el.append(n);
    });
    $('encBooksCount').textContent = `(${books.filter((b) => booksOn.includes(b.key)).length} of ${books.length})`;
    updateEncounterGuard();
  }
  /** The roller's source books that have creatures: { key, name, count, usual (on to start), edition (5e or 5.5e) }. */
  function bookList() {
    const counts = {};
    for (const m of roller.catalog) counts[m.book] = (counts[m.book] || 0) + 1;
    return roller.BOOKS.filter(([key]) => counts[key]).map(([key, name, usual]) => ({ key, name, usual: !!usual, count: counts[key], edition: (/\((5(?:\.5)?e)\)$/.exec(name) || [])[1] }));
  }
  /** What the Encounters column is missing to roll (none on in a chip group), as [group id, message] pairs. */
  function encounterMissing() {
    if (!encSettings.on) return [];
    const missing = [];
    if (encNone.diffs) missing.push(['encDiffs', 'At least 1 difficulty must be selected.', 'No difficulties are selected in Encounters.']);
    if (encNone.envs) missing.push(['encEnvs', 'At least 1 habitat must be selected.', 'No habitats are selected in Encounters.']);
    if (encNone.types) missing.push(['encTypes', 'At least 1 creature type must be selected.', 'No creature types are selected in Encounters.']);
    if (encNone.books) missing.push(['encBooks', 'At least 1 source must be selected.', 'No sources are selected in Encounters.']);
    return missing;
  }
  function updateEncounterGuard() {
    const missing = encounterMissing();
    for (const id of ['encDiffs', 'encEnvs', 'encTypes', 'encBooks']) $('need-' + id).hidden = !missing.some(([m]) => m === id);
    if (typeof updateGuard === 'function') updateGuard();
    if (typeof showEncounterCount === 'function' && $('encounterList')) showEncounterCount();
  }
  const ENC_ENVS = ['arctic', 'coastal', 'desert', 'forest', 'grassland', 'hill', 'mountain', 'planar', 'swamp', 'underdark', 'underwater', 'urban'];
  const ENC_TYPES = ['aberration', 'beast', 'celestial', 'construct', 'dragon', 'elemental', 'fey', 'fiend', 'giant', 'humanoid', 'monstrosity', 'ooze', 'plant', 'undead'];

  /** Put encSettings in the panel's inputs. */
  function showEncounterSettings() {
    $('encOn').checked = encSettings.on;
    $('encOnState').textContent = encSettings.on ? 'On' : 'Off';
    $('encParty').value = encSettings.party.join(', ');
    $('encParty').removeAttribute('aria-invalid');
    fillEncounterChoices();
    $('encounterSettings').setAttribute('aria-disabled', String(!encSettings.on));
  }

  /**
   * Roll the encounters of a dungeon (or take them away, when the column has them off): with the settings, rerolls and
   * rooms given (a link's, or the dungeon's own), else the column's settings.
   */
  function applyEncounters(d, { settings = encSettings, rerolls = {}, rooms = {}, treasure = {}, removed = [] } = {}) {
    if (!d) return;
    const s = { ...DM.cleanEncounterSettings(settings), on: true };
    if (!encSettings.on) DM.rollEncounters(null, d, { settings: encSettings });
    else if (roller) DM.rollEncounters(roller, d, { settings: s, rerolls, rooms, treasure, removed, loot: lootGen });
    else d.encounters = { settings: s, rerolls: { ...rerolls }, ...(Object.keys(rooms).length ? { rooms: { ...rooms } } : {}), ...(Object.keys(treasure).length ? { treasure: { ...treasure } } : {}), ...(removed.length ? { removed: [...removed] } : {}) }; // (rolled once the roller is loaded)
  }

  /**
   * The note under the settings: that they are not used yet (rooms are rolled only by Reroll and Reroll all), and a warning
   * when trial rolls with them find nothing that fits.
   */
  let trialFor = null;
  let trialResult = null;
  function showEncounterNote() {
    const note = $('encNote');
    note.textContent = '';
    if (!encSettings.on) return;
    const d = DM.current;
    if (roller) {
      const code = DM.encounterSettingsCode(encSettings);
      if (code !== trialFor) {
        trialFor = code;
        trialResult = DM.trialEncounterRolls(roller, encSettings);
      }
      const { tries, fits } = trialResult;
      const warn = document.createElement('span');
      warn.className = 'warn';
      if (fits === 0) warn.textContent = 'Nothing fits these settings: no creature of these types, in these habitats and sources, makes an encounter for this party. Switch on more creature types, habitats or sources. ';
      else if (fits < tries / 4) warn.textContent = `Few rooms will get creatures with these settings (${fits} of ${tries} trial rolls found something). `;
      if (warn.textContent) note.append(warn);
    }
    if (roller && roller.TABLES && encSettings.table !== DM.ENCOUNTER_SHAPES_TABLE) {
      const t = roller.TABLES[encSettings.table];
      note.append(`These rooms use the roller's ${t ? t.name : encSettings.table} table, from an older link. Changing a setting here switches to Random encounters. `);
    }
    if (d && d.encounters && !DM.sameEncounterSettings(encSettings, d.encounters.settings)) {
      note.append('These settings are not rolled yet. Reroll a room, or Reroll all, under Encounters on the map.');
    }
  }

  /** After the encounters change: the panel, the marks on the map, the kept dungeon. The address no longer names this. */
  function encountersChanged(room = null) {
    if (room) showEncounterRoom(room);
    else showEncounters();
    renderer.requestDraw();
    updateDoorLegend();
    saveDungeon();
    dropLinkFromAddress();
  }

  // a change to a setting does not roll the rooms: Reroll and Reroll all do, with the settings as they are then. Switching
  // encounters on rolls a dungeon that has none yet, and switching them off takes them away.
  function readEncounterSettings() {
    const party = DM.parseParty($('encParty').value);
    $('encParty').setAttribute('aria-invalid', String(!party));
    if (!party) return;
    $('encParty').removeAttribute('aria-invalid');
    const picked = (id) => {
      const boxes = [...$(id).querySelectorAll('input')];
      const on = boxes.filter((i) => i.checked).map((i) => i.value);
      return { on, none: on.length === 0, all: on.length === boxes.length };
    };
    const diffs = picked('encDiffs');
    const envs = picked('encEnvs');
    const types = picked('encTypes');
    const books = picked('encBooks');
    const noBooks = books.none && !books.all; // (all and none at once: there are no chips, because the roller is not here yet)
    encNone = { diffs: diffs.none, envs: envs.none, types: types.none, books: noBooks };
    // (no faction zone: rooms are rolled as in a neutral one. A zone from an older link stays with the rolls it made, not new
    // ones, and so do the older habitat rules of an older link. No theme either: rooms are rolled on the roller's Random encounter table, as in its Single encounter mode. A table
    // from an older link stays until a setting here is changed)
    const usual = DM.encounterDefaults();
    encSettings = DM.cleanEncounterSettings({
      on: $('encOn').checked, party, chance: $('encChance').value, zone: usual.zone, gang: usual.gang, table: usual.table, habitats: usual.habitats,
      difficulty: diffs.none ? encSettings.difficulty : diffs.on.join('+'),
      env: envs.none ? encSettings.env : envs.all ? '' : envs.on.join('+'),
      types: types.none ? encSettings.types : types.all ? [] : types.on,
      books: books.none ? encSettings.books : DM.encounterBooksCode(roller, books.on),
    });
    const d = DM.current;
    const switched = !!(d && (encSettings.on ? !d.encounters : d.encounters));
    showEncounterSettings();
    saveSettings();
    if (switched) {
      applyEncounters(d);
      encountersChanged();
    } else showEncounterSettingsChanged();
  }
  $('encOn').addEventListener('change', readEncounterSettings);
  // All and None beside Difficulty, Habitats and Creature types (None can't roll until one is switched on again)
  for (const [group, all, none] of [['encDiffs', 'encDiffAll', 'encDiffNone'], ['encEnvs', 'encEnvAll', 'encEnvNone'], ['encTypes', 'encTypesAll', 'encTypesNone']]) {
    for (const [id, on] of [[all, true], [none, false]]) {
      $(id).addEventListener('click', () => {
        for (const box of $(group).querySelectorAll('input')) box.checked = on;
        readEncounterSettings();
      });
    }
  }
  // the links over Sources: Default is the books the roller starts with, and 5e and 5.5e are the books of that edition only
  for (const b of $('encSources').querySelectorAll('[data-books]')) {
    b.addEventListener('click', () => {
      const pick = b.dataset.books;
      const on = bookList().filter((x) => (pick === 'default' ? x.usual : pick === 'all' || x.edition === pick)).map((x) => x.key);
      for (const box of $('encBooks').querySelectorAll('input')) box.checked = on.includes(box.value);
      readEncounterSettings();
    });
  }
  $('encParty').addEventListener('change', readEncounterSettings);
  // (the column is in the form: Enter in the party box takes the levels, and does not build a new dungeon)
  $('encParty').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    readEncounterSettings();
  });
  $('encChance').addEventListener('change', readEncounterSettings);

  const linkText = (text, href) => {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = text;
    return a;
  };

  /** The panel: whether the roller is loaded, and one row for each room with its encounter and a Reroll button. */
  function showEncounters() {
    const d = DM.current;
    showEncounterNote();
    const status = $('rollerStatus');
    status.textContent = '';
    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'link-btn';
    loadBtn.addEventListener('click', () => $('rollerFile').click());
    // (when the live roller and the Loot Generator are loaded, nothing needs saying)
    if (!roller) {
      loadBtn.textContent = 'Load encounters.js';
      status.append("The Encounter Roller is not loaded (it comes from its GitHub Pages site, which could not be reached). Pick dist/encounters.js from your copy of it, once: this browser keeps it. ", loadBtn);
    } else if (rollerByHand) {
      const live = document.createElement('button');
      live.type = 'button';
      live.className = 'link-btn';
      live.id = 'liveRoller';
      live.textContent = 'Use the live roller';
      live.title = 'Load the roller from its own site and forget this copy. Rooms already rolled stay as they are.';
      live.addEventListener('click', () => {
        live.disabled = true;
        useLiveRoller();
      });
      loadBtn.textContent = 'Load another copy';
      status.append('Encounters come from a copy of the roller you loaded by hand, which does not get updates. ', live, ' ', loadBtn);
    }
    if (!lootGen && lootTried) status.append(' The Loot Generator could not be reached (a Loot-Generator folder beside this one, or its GitHub Pages site), so rooms cannot roll loot.');
    if (rollerProblem) {
      const warn = document.createElement('span');
      warn.className = 'warn';
      warn.textContent = ` ${rollerProblem}`;
      status.append(warn);
    }
    status.hidden = !status.textContent;

    const list = $('encounterList');
    list.textContent = '';
    const on = !!(d && d.encounters);
    showEncounterCount();
    // the rooms are listed only while the panel is open (opening it lists them): on a big dungeon the list is long
    if (!d || !encPanelOpen()) return;
    const summary = DM.encounterList(d);
    if (!on) {
      const p = document.createElement('p');
      p.className = 'room-name-empty';
      p.textContent = 'Switch on Encounters in rooms, in the Encounters column, to roll an encounter check for every room.';
      list.append(p);
      return;
    }
    if (!roller && !summary.rooms.length) {
      const p = document.createElement('p');
      p.className = 'room-name-empty';
      p.textContent = 'Load the roller to roll the encounters.';
      list.append(p);
      return;
    }
    if (!DM.sameEncounterSettings(encSettings, d.encounters.settings)) list.append(pendingLine());
    for (const room of encounterRooms(d).sort((a, b) => (a.level || 1) - (b.level || 1) || a.label - b.label)) list.append(encounterRow(d, room));
  }

  /** The line at the top of the list that says the column's settings are not rolled yet. */
  function pendingLine() {
    const p = document.createElement('p');
    p.className = 'room-name-empty warn encounter-pending';
    p.textContent = 'The Encounters column has settings that are not rolled yet. Reroll a room, or Reroll all, to roll with them.';
    return p;
  }

  /** After a setting changes (nothing rolled): the column's note, and the line at the top of the list, not the whole list. */
  function showEncounterSettingsChanged() {
    const d = DM.current;
    const list = $('encounterList');
    if (!d || !d.encounters || !encPanelOpen() || !list.querySelector('[data-room]')) return showEncounters();
    showEncounterNote();
    const pending = !DM.sameEncounterSettings(encSettings, d.encounters.settings);
    const line = list.querySelector('.encounter-pending');
    if (pending && !line) list.prepend(pendingLine());
    else if (!pending && line) line.remove();
  }

  /** The count of rooms and XP at the top of the panel, and which of its buttons can be used. */
  /** The level the list is about: the one on the map, or null for every level (one level only, or the All view). */
  const encounterLevel = (d) => (d && DM.levelCount(d) > 1 && viewLevel !== 'all' ? viewLevel : null);
  /** The rooms the list shows: those of the level on the map, or every room. */
  const encounterRooms = (d) => {
    const level = encounterLevel(d);
    return DM.allRooms(d).filter((r) => level === null || (r.level || 1) === level);
  };

  function showEncounterCount() {
    const d = DM.current;
    const on = !!(d && d.encounters);
    const missing = encounterMissing();
    $('rerollAllEncounters').disabled = !on || !roller || missing.length > 0;
    $('rerollAllEncounters').title = missing.length ? missing[0][1] : '';
    for (const b of $('encounterList').querySelectorAll('.encounter-reroll')) {
      b.disabled = !roller || missing.length > 0;
      b.title = missing.length ? missing[0][1] : b.dataset.title;
    }
    $('saveEncounters').disabled = !on || !DM.encounterList(d).rooms.length;
    if (!on) {
      $('encounterCount').textContent = '';
      return;
    }
    const rooms = encounterRooms(d);
    const level = encounterLevel(d);
    const withOne = rooms.filter((r) => r.encounter);
    const xp = withOne.reduce((n, r) => n + (r.encounter.xp || 0), 0);
    $('encounterCount').textContent = `${level === null ? '' : `Level ${level}: `}${withOne.length} of ${rooms.length} rooms, ${xp.toLocaleString('en-US')} XP`;
  }

  /** After one room is rolled again: just its row (and the count), not the whole list. */
  function showEncounterRoom(room) {
    const old = encPanelOpen() ? $('encounterList').querySelector(`[data-room="${DM.encounterRoomKey(room)}"]`) : null;
    if (!old) return showEncounters();
    showEncounterCount();
    old.replaceWith(encounterRow(DM.current, room));
  }

  /** A fight's loot (from the Loot Generator, see src/encounters.js), as a line under it. */
  function treasureLine(t) {
    const line = document.createElement('span');
    line.className = 'sub loot';
    line.append(`Loot: ${t.summary}. `);
    t.list.forEach((x, i) => {
      if (i) line.append('; ');
      if (x.url && x.name) line.append(linkText(x.name, x.url), x.text.slice(x.name.length));
      else line.append(x.text);
    });
    if (t.link) line.append(' (', linkText('Loot Generator', t.link), ')');
    return line;
  }

  /** The link that opens a room's encounter in the Encounter Roller. */
  function rollerLink(e) {
    const a = linkText('Open in roller', DM.encounterRollerLink(e.code));
    a.className = 'link-btn';
    a.title = 'Open this encounter in the Encounter Roller. Your settings there stay as they are.';
    return a;
  }

  /** Loot and Hoard under a fight: roll (or roll again) its loot. And the link to the roller. */
  function lootButtons(d, room) {
    const e = room.encounter;
    const bar = document.createElement('span');
    bar.className = 'sub loot-btns';
    for (const [kind, label] of [['individual', 'Loot'], ['hoard', 'Hoard']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'link-btn';
      b.textContent = e.treasure && e.treasure.kind === kind ? `Reroll ${label.toLowerCase()}` : label;
      b.disabled = !lootGen;
      b.title = lootGen ? (kind === 'hoard' ? 'Roll a treasure hoard for this fight (by its highest CR)' : 'Roll pocket coins for each group of creatures') : 'The Loot Generator is not loaded';
      b.addEventListener('click', () => {
        DM.rollTreasure(lootGen, d, room, kind);
        encountersChanged(room);
      });
      bar.append(b);
    }
    if (e.code) bar.append(rollerLink(e));
    return bar;
  }

  /** Take one room's encounter away: a step for undo, as removing treasure or a secret is. */
  function removeRoomEncounter(d, room) {
    const token = snapshotNow();
    if (!DM.removeEncounter(d, room)) return;
    const tag = DM.roomTag(room);
    recordEdit(`Remove the encounter from room ${tag}`, token); // (also fills the panel again)
    encountersChanged(room);
    $('canvasHint').textContent = `Removed the encounter from room ${tag}.`;
    const reroll = $('encounterList').querySelector(`[data-room="${DM.encounterRoomKey(room)}"] .encounter-reroll`);
    if (reroll) reroll.focus({ preventScroll: true }); // (the link that was pressed is gone)
  }

  // the Encounter tool of Edit mode: a click anywhere in a room places an encounter there, rolled with the column's settings
  // (always one, whatever the chance per room), or shows the one it has in the list; a right click removes it
  const NOTHING_FITS = 'Nothing fits the settings in the Encounters column, so there is no encounter here. Switch on more creature types, habitats or sources.';
  renderer.onEncounter = ({ kind, room }) => {
    const d = DM.current;
    const hint = $('canvasHint');
    if (!d) return;
    if (kind === 'remove') return removeRoomEncounter(d, room);
    if (room.encounter) return showEncounterOf(room);
    if (!roller) return void (hint.textContent = 'The Encounter Roller is not loaded, so encounters cannot be rolled. The Encounters column says how to load it.');
    if (encounterMissing().length) return void (hint.textContent = encounterMissing()[0][2]);
    const token = snapshotNow();
    const first = !d.encounters;
    const placed = DM.placeEncounter(roller, d, room, encSettings);
    if (!placed) {
      encountersChanged();
      return void (hint.textContent = NOTHING_FITS);
    }
    matchEncounterSwitch();
    const tag = DM.roomTag(room);
    recordEdit(`Place an encounter in room ${tag}`, token);
    encountersChanged(first ? null : room);
    hint.textContent = `Encounter in room ${tag}: ${DM.encounterLine(placed)}.`;
  };

  /** Open the Encounters list at a room's encounter. */
  function showEncounterOf(room) {
    if (!encPanelOpen()) setEncountersOpen(true);
    const row = $('encounterList').querySelector(`[data-room="${DM.encounterRoomKey(room)}"]`);
    if (!row) return;
    for (const old of $('encounterList').querySelectorAll('.here')) old.classList.remove('here');
    row.classList.add('here');
    row.scrollIntoView({ block: 'nearest' });
  }

  /** Placing the first encounter, or undoing that, switches the dungeon's encounters on or off: the column's switch follows. */
  function matchEncounterSwitch() {
    const on = !!(DM.current && DM.current.encounters);
    if (on === encSettings.on) return;
    encSettings = { ...encSettings, on };
    showEncounterSettings();
    saveSettings();
  }

  /** One room's row in the panel: its encounter, a Reroll button and, when it has one, Remove. */
  function encounterRow(d, room) {
    const e = room.encounter;
    const row = document.createElement('div');
    row.className = `encounter-row${e ? '' : ' none'}`;
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = DM.roomTag(room);
    const what = document.createElement('div');
    what.className = 'what';
    if (!e) what.textContent = room.name ? `${room.name}: nothing here` : 'Nothing here';
    else if (e.loot) {
      const b = document.createElement('b');
      b.textContent = `Loot: ${e.loot.name}. `;
      what.append(b, e.loot.text);
      if (e.code) {
        const bar = document.createElement('span');
        bar.className = 'sub loot-btns';
        bar.append(rollerLink(e));
        what.append(bar);
      }
    } else {
      const b = document.createElement('b');
      b.textContent = `${e.ok ? e.theme : `${e.type}: nothing fits`}. `;
      what.append(b);
      (e.creatures || []).forEach((c, i) => {
        if (i) what.append(', ');
        what.append(`${c.count}× `, c.url ? linkText(c.name, c.url) : c.name);
      });
      const sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = `${(e.xp || 0).toLocaleString('en-US')} XP, ${e.difficulty}${e.spot ? ` · ${e.spot.name}` : ''}`;
      what.append(sub);
      if (e.treasure) what.append(treasureLine(e.treasure));
      if (e.ok) what.append(lootButtons(d, room));
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'link-btn encounter-reroll';
    btn.textContent = 'Reroll';
    btn.dataset.title = `Roll room ${DM.roomTag(room)} again`;
    btn.disabled = !roller || encounterMissing().length > 0;
    btn.title = encounterMissing().length ? encounterMissing()[0][1] : btn.dataset.title;
    btn.addEventListener('click', () => {
      if (encounterMissing().length) return;
      if (!DM.isPlacedEncounter(room)) DM.rerollRoom(roller, d, room, encSettings);
      else if (!DM.placeEncounter(roller, d, room, encSettings)) $('canvasHint').textContent = NOTHING_FITS; // (a placed encounter gives way only to another)
      encountersChanged(room);
    });
    row.dataset.room = DM.encounterRoomKey(room);
    row.append(tag, what, btn);
    if (e) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'link-btn encounter-remove';
      remove.textContent = 'Remove';
      remove.title = `Take the encounter out of room ${DM.roomTag(room)}`;
      remove.addEventListener('click', () => removeRoomEncounter(d, room));
      row.append(remove);
    }
    return row;
  }

  $('rerollAllEncounters').addEventListener('click', () => {
    const d = DM.current;
    if (!d || !d.encounters || !roller || encounterMissing().length) return;
    DM.rerollAllEncounters(roller, d, encSettings);
    encountersChanged();
  });

  $('saveEncounters').addEventListener('click', () => {
    if (!DM.current) return;
    const name = DM.exportFileName(DM.current, 'md', 'encounters');
    download(new Blob([DM.encounterMarkdown(DM.current)], { type: 'text/markdown' }), name);
    setExportStatus(`Saved ${name}`);
  });

  function setEncountersOpen(open) {
    $('encounterPanel').hidden = !open;
    $('encounterButton').setAttribute('aria-pressed', String(open));
    if (open) {
      if (namePanelOpen()) setRoomNamesOpen(false);
      showEncounters();
      $('closeEncounters').focus();
    }
  }
  $('encounterButton').addEventListener('click', () => setEncountersOpen(!encPanelOpen()));
  $('closeEncounters').addEventListener('click', () => {
    setEncountersOpen(false);
    $('encounterButton').focus();
  });
  $('encounterPanel').addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    setEncountersOpen(false);
    $('encounterButton').focus();
  });

  // ---- treasure on the map ---------------------------------------------------------------------------------------------
  // Secrets are placed and listed the same way (the Secret tool): a skill check and the user's own text.
  // Spots with treasure on squares of the rooms, rolled by the Loot Generator (see src/treasure.js). The Treasure tool of Edit
  // mode places, moves and removes them on the map; the Treasure column lists those of the level on show, with the settings of
  // each. Changing a setting does not roll (as for encounters): Roll does. Placing one is an edit: undo takes it back, the dungeon
  // is kept on this device, and a share link names the spots too (those in rooms the link will build).

  let treasureOptions = null; // what the next spot starts with: the settings used last (none yet: a hoard for the party)
  let openSpot = null; // the spot whose settings are open
  let pendingTreasure = null; // the spots a link names, for the dungeon it is about to build
  const floorOnMap = () => renderer.dungeon;
  const bigFirst = (text) => text.charAt(0).toUpperCase() + text.slice(1);

  /** After the treasure changed: a step for undo, the marks on the map and the list. The address no longer names this dungeon. */
  function treasureChanged(label, token, { list = true } = {}) {
    recordEdit(label, token);
    renderer.refreshModel(); // (a room's number keeps clear of its treasure)
    updateDoorLegend();
    if (list) showTreasure();
    dropLinkFromAddress();
  }

  /** Open a spot's settings in the column (null: none), and ring it on the map. */
  function openTreasure(spot, { scroll = false } = {}) {
    openSpot = spot;
    const blade = $('blade-treasure');
    if (spot && blade.classList.contains('collapsed')) {
      setBlade(blade, true);
      saveBlades();
    }
    showTreasure();
    if (scroll) {
      const card = $('treasureList').querySelector('.spot.open');
      if (card) card.scrollIntoView({ block: 'nearest' });
    }
    renderer.requestDraw();
  }

  // the Treasure and Secret tools: a click places a spot or opens the settings of the one there, a drag moves it, a right click removes it
  renderer.onTreasure = ({ kind, cell, to }) => {
    const d = floorOnMap();
    if (!d) return;
    const [x, y] = cell;
    const at = DM.treasureAt(d, x, y);
    const token = snapshotNow();
    if (kind === 'remove') {
      if (at) removeSpot(at.room, at.spot);
    } else if (kind === 'move') {
      const res = DM.moveTreasure(d, x, y, to[0], to[1]);
      if (!res.ok) return void ($('canvasHint').textContent = bigFirst(res.reason));
      treasureChanged(`Move ${spotWord(res.spot)}`, token);
      $('canvasHint').textContent = `Moved the ${spotWord(res.spot)} in room ${DM.roomTag(res.room)}.`;
    } else if (at) {
      openTreasure(at.spot, { scroll: true });
    } else if (renderer.editTool === 'secret') {
      if (!DM.roomAt(d, x, y)) return;
      const res = DM.addSecret(d, x, y);
      if (!res.ok) return void ($('canvasHint').textContent = bigFirst(res.reason));
      treasureChanged(`Place a secret in room ${DM.roomTag(res.room)}`, token, { list: false });
      openTreasure(res.spot, { scroll: true });
      $('canvasHint').textContent = `Secret in room ${DM.roomTag(res.room)}. Write its details in the Treasure & Secrets column.`;
      const text = $('treasureList').querySelector('.spot.open textarea');
      if (text) text.focus({ preventScroll: true });
    } else {
      if (!DM.roomAt(d, x, y)) return;
      const res = DM.addTreasure(d, x, y, treasureOptions || DM.firstTreasureOptions(encSettings.party));
      if (!res.ok) return void ($('canvasHint').textContent = bigFirst(res.reason));
      if (lootGen) DM.rollTreasureSpot(lootGen, res.spot);
      treasureChanged(`Place treasure in room ${DM.roomTag(res.room)}`, token, { list: false });
      openTreasure(res.spot, { scroll: true });
      $('canvasHint').textContent = `Treasure in room ${DM.roomTag(res.room)}: ${DM.treasureLine(res.spot)}.`;
    }
  };

  const spotWord = (spot) => (DM.isSecretSpot(spot) ? 'secret' : 'treasure');
  function removeSpot(room, spot) {
    const token = snapshotNow();
    const floor = DM.floorView(DM.current, room.level || 1);
    if (DM.removeTreasure(floor, spot.x, spot.y).ok) {
      treasureChanged(`Remove ${spotWord(spot)} from room ${DM.roomTag(room)}`, token);
      $('canvasHint').textContent = `Removed the ${spotWord(spot)} from room ${DM.roomTag(room)}.`;
    }
  }

  /** The column: whether the generator is here, and a card for each spot of the level on the map (or of every level, in the All view). */
  function showTreasure() {
    const d = DM.current;
    const status = $('treasureStatus');
    status.hidden = !!lootGen || !lootTried;
    status.textContent = status.hidden ? '' : 'The Loot Generator could not be reached (a Loot-Generator folder beside this one, or its website), so treasure cannot be rolled.';
    const list = $('treasureList');
    list.textContent = '';
    const spots = d ? DM.treasureList(d, encounterLevel(d)) : [];
    // (undo and redo put a copy of the dungeon in place of it: the open spot is then the one on the same square)
    if (openSpot && !spots.some((s) => s.spot === openSpot)) openSpot = (spots.find((s) => s.spot.x === openSpot.x && s.spot.y === openSpot.y) || {}).spot || null;
    renderer.selectedTreasure = openSpot;
    $('treasureHead').hidden = !d || !DM.treasureList(d).length;
    const secrets = spots.filter(({ spot }) => DM.isSecretSpot(spot)).length;
    const total = spots.reduce((n, { spot }) => n + (spot.loot ? spot.loot.total : 0), 0);
    const level = encounterLevel(d);
    $('treasureCount').textContent = `${level === null ? '' : `Level ${level}: `}${secrets === spots.length && secrets ? '' : `${spots.length - secrets} treasure, ${total.toLocaleString('en-US')} GP`}${secrets && secrets < spots.length ? '; ' : ''}${secrets ? `${secrets} ${secrets === 1 ? 'secret' : 'secrets'}` : ''}`;
    for (const { room, spot } of spots) list.append(DM.isSecretSpot(spot) ? secretCard(room, spot) : treasureCard(room, spot));
    showPlaceButton();
  }

  // Place encounter, Place treasure and Place secret turn on their tool of Edit mode, and are pressed in while it is on (there is no editing in the All view)
  const PLACE_BUTTONS = [['placeEncounter', 'encounter', 'Place encounter'], ['placeTreasure', 'treasure', 'Place treasure'], ['placeSecret', 'secret', 'Place secret']];
  function showPlaceButton() {
    const all = !!DM.current && DM.levelCount(DM.current) > 1 && viewLevel === 'all';
    for (const [id, tool, text] of PLACE_BUTTONS) {
      const b = $(id);
      const on = renderer.editMode && renderer.editTool === tool;
      b.disabled = all;
      b.title = all ? 'Pick a level first' : `Turn on the ${bigFirst(tool)} tool of Edit mode, then click ${tool === 'encounter' ? 'a room' : 'a square inside a room'}`;
      b.setAttribute('aria-pressed', String(on));
      b.textContent = on ? 'Done placing' : text;
    }
  }
  for (const [id, tool] of PLACE_BUTTONS) {
    $(id).addEventListener('click', () => {
      if (renderer.editMode && renderer.editTool === tool) return setEditMode(false);
      if (!renderer.editMode) setEditMode(true);
      setEditTool(tool);
    });
  }

  /** The skill and DC that find a secret, or secret treasure, as two fields in `box`: the Search action's skills, a line, then the rest. */
  function checkFields(box, spot, changed) {
    const set = (part) => {
      const next = DM.cleanCheck({ ...spot.check, ...part });
      if (next.skill === spot.check.skill && next.dc === spot.check.dc) return;
      const token = snapshotNow();
      spot.check = next;
      treasureChanged('Change a skill check', token, { list: false });
      changed();
    };
    const field = (text, input) => {
      const label = document.createElement('label');
      label.append(text, input);
      box.append(label);
    };
    const skill = document.createElement('select');
    const add = ([id, name, ability]) => skill.append(new Option(`${name} (${ability})`, id));
    DM.SEARCH_SKILLS.forEach(add);
    skill.append(document.createElement('hr'));
    DM.OTHER_SKILLS.forEach(add);
    skill.value = spot.check.skill;
    skill.dataset.option = 'skill';
    skill.addEventListener('change', () => set({ skill: skill.value }));
    field('Skill check', skill);
    const dc = document.createElement('input');
    Object.assign(dc, { type: 'number', min: 1, max: 30, step: 1, required: true, value: spot.check.dc });
    dc.dataset.option = 'dc';
    const read = () => {
      if (dc.value !== '') set({ dc: dc.value }); // (a DC is required: an emptied box goes back to the one it had)
      dc.value = spot.check.dc;
    };
    dc.addEventListener('change', read);
    dc.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault(); // (the column is in the form)
      read();
    });
    field('DC', dc);
  }

  /** Close an open spot. Its card is made again, shorter: keep it in sight, with the keyboard on its Edit link. */
  function closeSpot() {
    const i = [...$('treasureList').children].findIndex((card) => card.classList.contains('open'));
    openTreasure(null);
    const card = $('treasureList').children[i];
    if (!card) return;
    card.querySelector('[data-edit]').focus({ preventScroll: true });
    card.scrollIntoView({ block: 'nearest' });
  }

  /** The top line of a spot's card: its room and, while it is open, a Done link (the one under the fields can be far down the page). */
  function spotHead(tag, open) {
    const row = document.createElement('div');
    row.className = 'spot-head';
    const head = document.createElement('h3');
    head.textContent = `Room ${tag}`;
    row.append(head);
    if (open) {
      const done = document.createElement('button');
      Object.assign(done, { type: 'button', className: 'link-btn', textContent: 'Done', title: 'Close the fields' });
      done.addEventListener('click', closeSpot);
      row.append(done);
    }
    return row;
  }

  /** One secret: its room, the check that finds it, its details, and (when open) the fields for them. */
  function secretCard(room, spot) {
    const open = spot === openSpot;
    const tag = DM.roomTag(room);
    const card = document.createElement('section');
    card.className = `spot${open ? ' open' : ''}`;
    card.setAttribute('aria-label', `Secret in room ${tag}`);
    const what = document.createElement('p');
    what.className = 'spot-what';
    const refresh = () => (what.textContent = DM.treasureLine(spot));
    refresh();
    card.append(spotHead(tag, open), what);
    if (open) {
      const box = document.createElement('div');
      box.className = 'spot-settings';
      checkFields(box, spot, refresh);
      const label = document.createElement('label');
      const text = document.createElement('textarea');
      Object.assign(text, { value: spot.text, maxLength: DM.SECRET_TEXT_MAX, rows: 5, placeholder: 'What is hidden here, and what happens when it is found' });
      // what is typed is kept as it is typed, and is one step for undo when the box is left (as for the room names)
      let before = null;
      text.addEventListener('focus', () => (before = snapshotNow()));
      text.addEventListener('input', () => {
        spot.text = DM.cleanSecretText(text.value);
        saveDungeon();
        dropLinkFromAddress();
      });
      text.addEventListener('change', () => {
        if (before) treasureChanged(`Write the secret in room ${tag}`, before, { list: false });
        before = snapshotNow();
      });
      label.append('Details', text);
      box.append(label);
      card.append(box);
    } else {
      const p = document.createElement('p');
      p.className = `spot-text${spot.text.trim() ? '' : ' none'}`;
      p.textContent = spot.text.trim() || 'No details yet';
      card.append(p);
    }
    const bar = document.createElement('div');
    bar.className = 'spot-btns';
    for (const [text, title, action] of [
      [open ? 'Done' : 'Edit', open ? 'Close the fields' : 'Change the skill check and the details', () => (open ? closeSpot() : openTreasure(spot))],
      ['Remove', 'Take this secret off the map', () => removeSpot(room, spot)],
    ]) {
      const b = document.createElement('button');
      Object.assign(b, { type: 'button', className: 'link-btn', textContent: text, title });
      if (text !== 'Remove') b.dataset.edit = '';
      b.addEventListener('click', action);
      bar.append(b);
    }
    card.append(bar);
    return card;
  }

  /** One spot: its room, what it holds, its buttons and (when open) its settings. */
  function treasureCard(room, spot) {
    const open = spot === openSpot;
    const card = document.createElement('section');
    card.className = `spot${open ? ' open' : ''}`;
    const tag = DM.roomTag(room);
    card.setAttribute('aria-label', `Treasure in room ${tag}`);
    const what = document.createElement('p');
    what.className = 'spot-what';
    what.textContent = DM.treasureLine(spot);
    card.append(spotHead(tag, open), what);
    const found = document.createElement('p');
    found.className = 'spot-check-line';
    card.append(found);
    if (spot.loot) {
      const ul = document.createElement('ul');
      for (const l of spot.loot.list) {
        const li = document.createElement('li');
        if (l.url && l.name) li.append(linkText(l.name, l.url), l.text.slice(l.name.length));
        else li.textContent = l.text;
        ul.append(li);
      }
      card.append(ul);
    }
    const pending = document.createElement('p');
    pending.className = 'spot-pending';
    pending.textContent = 'These settings are not rolled yet.';
    const bar = document.createElement('div');
    bar.className = 'spot-btns';
    const button = (text, title, action) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'link-btn';
      b.textContent = text;
      b.title = title;
      b.addEventListener('click', action);
      bar.append(b);
      return b;
    };
    const roll = button('Reroll', '', () => {
      const token = snapshotNow();
      DM.rollTreasureSpot(lootGen, spot);
      treasureChanged(`Roll treasure in room ${tag}`, token);
      $('canvasHint').textContent = `Treasure in room ${tag}: ${DM.treasureLine(spot)}.`;
      const again = $('treasureList').querySelector(`[data-roll="${spot.x},${spot.y},${tag}"]`);
      if (again) again.focus({ preventScroll: true }); // (the card was made again)
    });
    roll.dataset.roll = `${spot.x},${spot.y},${tag}`;
    const edit = button(open ? 'Done' : 'Edit', open ? 'Close the fields' : 'Change what this spot is rolled with', () => (open ? closeSpot() : openTreasure(spot)));
    edit.dataset.edit = '';
    button('Remove', 'Take this treasure off the map', () => removeSpot(room, spot));
    if (spot.loot) {
      const a = linkText('Open in Loot Generator', spot.loot.link);
      a.className = 'link-btn';
      bar.append(a);
    }
    const refresh = () => {
      found.hidden = !spot.check;
      found.textContent = spot.check ? `Secret: ${DM.checkText(spot.check)}` : '';
      const waiting = DM.treasurePending(spot);
      pending.hidden = !waiting || !spot.loot;
      roll.textContent = waiting ? 'Roll' : 'Reroll';
      roll.disabled = !lootGen;
      roll.title = !lootGen ? 'The Loot Generator is not loaded' : waiting ? 'Roll this treasure with its settings' : 'Roll this treasure again, with fresh dice';
    };
    refresh();
    if (open) card.append(treasureSettings(spot, refresh));
    card.append(pending, bar);
    return card;
  }

  /** The settings of a spot: the kind of treasure, then the options the Loot Generator has for that kind. */
  function treasureSettings(spot, changed) {
    const box = document.createElement('div');
    box.className = 'spot-settings';
    const o = spot.options;
    const uses = DM.treasureKind(o.mode).uses;
    const set = (name, value) => {
      const next = DM.cleanTreasureOptions({ ...spot.options, [name]: value });
      if (next[name] !== spot.options[name]) {
        const token = snapshotNow();
        spot.options = next;
        treasureOptions = { ...next };
        treasureChanged('Change treasure settings', token, { list: false });
        changed();
      }
      return next[name];
    };
    const field = (text, input) => {
      const label = document.createElement('label');
      label.append(text, input);
      box.append(label);
    };
    const choice = (name, text, choices, then) => {
      const sel = document.createElement('select');
      for (const [value, label] of choices) sel.add(new Option(label, value));
      if (!choices.some(([value]) => value === o[name])) sel.add(new Option(o[name], o[name])); // (the generator is not here to say its name)
      sel.value = o[name];
      sel.dataset.option = name;
      sel.addEventListener('change', () => {
        set(name, sel.value);
        if (then) then();
      });
      field(text, sel);
    };
    const number = (name, text, min, max, step = 1) => {
      if (!uses.includes(name)) return;
      const input = document.createElement('input');
      Object.assign(input, { type: 'number', min, max, step, value: o[name] });
      input.dataset.option = name;
      const read = () => (input.value = set(name, input.value === '' ? spot.options[name] : input.value));
      input.addEventListener('change', read);
      // (the column is in the form: Enter takes the number, and does not build a new dungeon)
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        read();
      });
      field(text, input);
    };
    const tick = (name, text) => {
      if (!uses.includes(name)) return;
      const label = document.createElement('label');
      label.className = 'spot-check';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = o[name];
      input.dataset.option = name;
      input.addEventListener('change', () => set(name, input.checked));
      label.append(input, text);
      box.append(label);
    };
    const named = (labels, first) => Object.entries({ ...first, ...labels }).map(([value, text]) => [value, first[value] || text]);
    choice('mode', 'Kind', DM.TREASURE_KINDS.map((k) => [k.id, k.name]), () => {
      showTreasure();
      const sel = $('treasureList').querySelector('.spot.open [data-option="mode"]');
      if (sel) sel.focus({ preventScroll: true });
    });
    number('cr', 'Monster CR', 0, 30);
    number('count', 'Number of creatures', 1, 100);
    number('items', 'Number of items', 1, 20);
    if (uses.includes('rarity')) choice('rarity', 'Rarity', named(lootGen ? lootGen.RARITY_LABEL : {}, { roll: 'Roll by party level' }));
    number('level', 'Party level', 1, 20);
    if (uses.includes('theme')) choice('theme', 'Theme', named(lootGen ? lootGen.THEME_LABEL : {}, { any: 'Any (1d4 per item)' }));
    number('multiplier', 'Multiplier', 0.1, 10, 0.1);
    tick('average', 'Use average coins');
    tick('hoarder', 'Hoarder (roll twice, e.g. a dragon)');
    tick('coinsOnly', 'Coins only (no gems, art or goods)');
    // secret treasure takes a skill check to find (this changes nothing about the roll)
    const row = document.createElement('div');
    row.className = 'toggle-field';
    const label = document.createElement('label');
    label.className = 'switch';
    const part = (className, text = '') => Object.assign(document.createElement('span'), { className, textContent: text });
    const secret = document.createElement('input');
    Object.assign(secret, { type: 'checkbox', checked: !!spot.check });
    secret.setAttribute('role', 'switch');
    secret.dataset.option = 'secret';
    const track = part('track');
    track.append(part('thumb'));
    label.append(part('switch-title', 'Secret'), secret, track, part('switch-state', spot.check ? 'On' : 'Off'));
    secret.addEventListener('change', () => {
      const token = snapshotNow();
      if (secret.checked) spot.check = DM.cleanCheck();
      else delete spot.check;
      treasureChanged(secret.checked ? 'Make treasure secret' : 'Make treasure not secret', token);
      const again = $('treasureList').querySelector('.spot.open [data-option="secret"]');
      if (again) again.focus({ preventScroll: true });
    });
    row.append(label);
    box.append(row);
    if (spot.check) checkFields(box, spot, changed);
    return box;
  }

  $('saveTreasure').addEventListener('click', () => {
    if (!DM.current) return;
    const name = DM.exportFileName(DM.current, 'md', 'treasure');
    download(new Blob([DM.treasureMarkdown(DM.current)], { type: 'text/markdown' }), name);
    setExportStatus(`Saved ${name}`);
  });

  const MAP_HINT = 'Scroll to zoom · drag to pan · double-click or press F to fit';
  const TOOL_HINTS = {
    door: 'Click a wall to add a door (an entrance, on an outer wall) · click a door to change it · right-click to remove it · middle button to pan',
    doorTouch: 'Tap a wall to add a door (an entrance, on an outer wall) · tap a door to change it · press and hold to remove it · drag to pan',
    draw: 'Drag to draw a hallway · right-click a hallway to delete a stretch of it · hold Space to pan',
    drawTouch: 'Drag to draw a hallway · press and hold a hallway to delete a stretch of it · pick Doors to pan',
    room: 'Drag empty squares to draw a room, or a room to move it · Shift-drag to expand or join rooms · right-click a room to delete it · hold Space to pan',
    roomTouch: 'Drag empty squares to draw a room, or a room to move it · press and hold a room to delete it · pick Doors to pan',
    stairs: 'Click a room square to add stairs down (Shift-click: up) · click stairs to remove them',
    treasure: 'Click a room square to place treasure · click treasure for its settings · drag it to move it · right-click to remove it',
    treasureTouch: 'Tap a room square to place treasure · tap treasure for its settings · drag it to move it · press and hold to remove it',
    secret: 'Click a room square to place a secret · click a secret for its details · drag it to move it · right-click to remove it',
    secretTouch: 'Tap a room square to place a secret · tap a secret for its details · drag it to move it · press and hold to remove it',
    encounter: 'Click a room to place an encounter · click a room that has one to see it in the list · right-click to remove it · drag to pan',
    encounterTouch: 'Tap a room to place an encounter · tap a room that has one to see it in the list · press and hold to remove it · drag to pan',
  };

  /** What the hint says for a tool: a touch screen has no Space key, so there it says how else to pan. */
  function toolHint(tool) {
    const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    return TOOL_HINTS[touch && ['door', 'draw', 'room', 'treasure', 'secret', 'encounter'].includes(tool) ? `${tool}Touch` : tool];
  }

  // The controls of each tool, as a list beside the tools (the same rows for a mouse, and for a touch screen, which has no right or middle button)
  const TOOL_CONTROLS = {
    door: [['Left click', 'Add a door to a wall, or change a door'], ['Right click', 'Remove a door'], ['Drag', 'Pan (left or middle button)']],
    doorTouch: [['Tap', 'Add a door to a wall, or change a door'], ['Press and hold', 'Remove a door'], ['Drag', 'Pan']],
    draw: [['Left drag', 'Draw a hallway'], ['Right click', 'Delete a stretch of hallway'], ['Middle drag', 'Pan (or hold Space)']],
    drawTouch: [['Drag', 'Draw a hallway'], ['Press and hold', 'Delete a stretch of hallway'], ['Doors tool', 'Pan']],
    room: [['Left drag', 'Draw a room (or move the room you start on)'], ['Shift + drag', 'Expand a room, or join rooms'], ['Right click', 'Delete a room'], ['Middle drag', 'Pan (or hold Space)']],
    roomTouch: [['Drag', 'Draw a room (or move the room you start on)'], ['Press and hold', 'Delete a room'], ['Doors tool', 'Pan']],
    stairs: [['Left click', 'Add stairs down, or remove stairs'], ['Shift + click', 'Add stairs up'], ['Drag', 'Pan (left or middle button)']],
    stairsTouch: [['Tap', 'Add stairs down, or remove stairs'], ['Drag', 'Pan']],
    treasure: [['Left click', 'Place treasure, or open its settings'], ['Drag treasure', 'Move it'], ['Right click', 'Remove treasure'], ['Drag', 'Pan (left or middle button)']],
    treasureTouch: [['Tap', 'Place treasure, or open its settings'], ['Drag treasure', 'Move it'], ['Press and hold', 'Remove treasure'], ['Drag', 'Pan']],
    secret: [['Left click', 'Place a secret, or open its details'], ['Drag secret', 'Move it'], ['Right click', 'Remove a secret'], ['Drag', 'Pan (left or middle button)']],
    secretTouch: [['Tap', 'Place a secret, or open its details'], ['Drag secret', 'Move it'], ['Press and hold', 'Remove a secret'], ['Drag', 'Pan']],
    encounter: [['Left click', 'Place an encounter, or see it listed'], ['Right click', 'Remove an encounter'], ['Drag', 'Pan (left or middle button)']],
    encounterTouch: [['Tap', 'Place an encounter, or see it listed'], ['Press and hold', 'Remove an encounter'], ['Drag', 'Pan']],
  };

  /** Fill the controls list for a tool (a touch screen gets the touch rows). */
  function showToolControls(tool) {
    const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    const rows = TOOL_CONTROLS[touch && TOOL_CONTROLS[`${tool}Touch`] ? `${tool}Touch` : tool] || [];
    const list = $('editControls');
    list.textContent = '';
    for (const [control, what] of rows) {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = control;
      const dd = document.createElement('dd');
      dd.textContent = what;
      row.append(dt, dd);
      list.append(row);
    }
  }

  // The controls show for two seconds when a tool is picked, then fade; pointing at the picked tool's button (or reaching it with the
  // keyboard) shows them again for as long as that lasts. The fading is in styles.css.
  const HELP_MS = 2000;
  const toolButtons = [...$('editTools').querySelectorAll('[data-tool]')];
  const toolTitles = new Map(toolButtons.map((b) => [b, b.title]));
  let helpTimer = 0; // (0 while the controls stay up for a hover or the focus, or are hidden)
  function showToolHelp(ms) {
    clearTimeout(helpTimer);
    helpTimer = ms ? setTimeout(hideToolHelp, ms) : 0;
    $('mapStack').classList.add('tool-help');
  }
  function hideToolHelp() {
    clearTimeout(helpTimer);
    helpTimer = 0;
    $('mapStack').classList.remove('tool-help');
  }
  for (const b of toolButtons) {
    const picked = () => renderer.editMode && b.dataset.tool === renderer.editTool;
    b.addEventListener('pointerenter', (e) => e.pointerType !== 'touch' && picked() && showToolHelp());
    b.addEventListener('pointerleave', (e) => e.pointerType !== 'touch' && picked() && !helpTimer && hideToolHelp());
    b.addEventListener('focus', () => b.matches(':focus-visible') && picked() && showToolHelp());
    b.addEventListener('blur', () => picked() && !helpTimer && !b.matches(':hover') && hideToolHelp());
  }

  /** Pick what a click or a drag on the map does in edit mode: 'door', 'draw', 'room', 'stairs', 'treasure', 'secret' or 'encounter'. */
  function setEditTool(tool) {
    renderer.setEditTool(tool);
    showToolControls(renderer.editTool);
    if (renderer.editMode) showToolHelp(HELP_MS);
    fitEditMenu();
    for (const b of toolButtons) {
      const picked = b.dataset.tool === renderer.editTool;
      b.setAttribute('aria-pressed', String(picked));
      b.title = picked ? '' : toolTitles.get(b); // (the picked tool has its controls beside it instead)
    }
    $('canvasHint').textContent = toolHint(renderer.editTool);
    showPlaceButton();
  }

  function setEditMode(on) {
    renderer.setEditMode(on);
    const button = $('editMode');
    if (on !== (button.getAttribute('aria-pressed') === 'true')) fadeEditMenu(on);
    button.setAttribute('aria-pressed', String(on));
    button.title = on ? 'Edit mode is on: click here to leave it (E)' : 'Edit the doors, hallways, rooms, stairs, treasure, secrets, room names and encounters (E)';
    $('editTools').hidden = !on;
    $('editControls').hidden = !on;
    if (on) setEditTool('door');
    else {
      hideToolHelp();
      $('canvasHint').textContent = MAP_HINT;
      // the Room names and Encounters lists are part of the Edit menu, so they close with it
      const inList = ['roomPanel', 'encounterPanel'].some((id) => $(id).contains(document.activeElement));
      if (namePanelOpen()) setRoomNamesOpen(false);
      if (encPanelOpen()) setEncountersOpen(false);
      if (inList) button.focus();
    }
    showPlaceButton();
    fitEditMenu();
  }

  /** Fade the Edit menu in or out, from however faded it is now. (Fading out, .leaving keeps the hidden menu drawn until the end.) */
  const FADE_MS = 160;
  let menuFade = null;
  function fadeEditMenu(on) {
    const menu = document.querySelector('.edit-menu');
    const from = menuFade ? Number(getComputedStyle(menu).opacity) : on ? 0 : 1;
    if (menuFade) menuFade.cancel();
    menuFade = null;
    const still = !menu.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    menu.classList.toggle('leaving', !on && !still);
    if (still) return;
    const fade = menu.animate([{ opacity: from }, { opacity: on ? 1 : 0 }], { duration: FADE_MS, easing: 'ease-out', fill: 'forwards' });
    menuFade = fade;
    fade.onfinish = () => {
      menuFade = null;
      menu.classList.remove('leaving');
      fade.cancel(); // (let go of the opacity it held)
      fitEditMenu();
    };
  }

  /**
   * Make the Edit menu fit the map on show. A map too short for its column gets two columns; the legend, in the corner under
   * it, moves to the bottom left corner when the menu reaches it. On a phone the menu is above the map and none of this is needed.
   */
  function fitEditMenu() {
    const stack = $('mapStack');
    if (stack.querySelector('.edit-menu').classList.contains('leaving')) return; // (it keeps its shape while it fades out)
    const is = (name, on) => stack.classList.toggle(name, on);
    for (const name of ['menu-wide', 'legend-aside']) is(name, false);
    const tools = $('editTools');
    if (tools.hidden || window.matchMedia('(max-width: 760px)').matches) return;
    const box = (el) => el.getBoundingClientRect();
    const GAP = 8;
    const meet = (a, b) => a.left < b.right + GAP && b.left < a.right + GAP && a.top < b.bottom + GAP && b.top < a.bottom + GAP;
    is('menu-wide', box(tools).bottom > box(renderer.canvas).bottom - GAP);
    is('legend-aside', meet(box(tools), box($('legend'))));
    // the controls line up with the button of the picked tool, as far down as the map has room for them
    const picked = toolButtons.find((b) => b.dataset.tool === renderer.editTool);
    const room = box(renderer.canvas).bottom - GAP - box(tools).top - $('editControls').offsetHeight;
    $('editControls').style.setProperty('--help-y', `${Math.max(0, Math.min(box(picked).top - box(tools).top, room))}px`);
  }
  if (typeof ResizeObserver === 'function') {
    const watch = new ResizeObserver(() => fitEditMenu());
    for (const id of ['mapStack', 'legend']) watch.observe($(id)); // (opening, closing and folding change their size too)
  }

  $('editMode').addEventListener('click', () => setEditMode($('editMode').getAttribute('aria-pressed') !== 'true'));
  for (const b of toolButtons) b.addEventListener('click', () => setEditTool(b.dataset.tool));
  // ---- undo and redo -----------------------------------------------------------------------
  // Every change to the dungeon on the page (a door, a hallway, stairs, a room name, a level built again) is kept as a step: DM.EditHistory
  // holds a copy of the dungeon from before it. Undo and Redo are the two buttons on the map and Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z).
  const editHistory = new DM.EditHistory();
  const snapshotNow = () => (DM.current ? editHistory.snapshot(DM.current) : null);
  renderer.beforeEdit = snapshotNow;

  function updateHistoryButtons() {
    const undo = $('undoEdit');
    const redo = $('redoEdit');
    undo.disabled = !editHistory.canUndo;
    redo.disabled = !editHistory.canRedo;
    undo.title = editHistory.canUndo ? `Undo: ${editHistory.undoLabel} (Ctrl+Z)` : 'Nothing to undo';
    redo.title = editHistory.canRedo ? `Redo: ${editHistory.redoLabel} (Ctrl+Y)` : 'Nothing to redo';
  }

  /** A change was made; `token` is the dungeon as it was before it (renderer.beforeEdit, or snapshotNow). */
  function recordEdit(label, token, shift) {
    if (DM.current) editHistory.push(DM.current, label, token, shift);
    updateHistoryButtons();
    if (encPanelOpen()) showEncounters(); // (a room drawn or deleted)
    saveDungeon();
  }

  /** Show the dungeon again after undo or redo put an older or newer one in it. */
  function showHistoryStep(res, verb) {
    const d = DM.current;
    if (!res.ok || !d) return;
    // the map may have grown or shrunk and moved every square: the view moves the other way, so the picture stays where it was
    renderer.view.tx -= res.dx * renderer.view.scale;
    renderer.view.ty -= res.dy * renderer.view.scale;
    if (DM.levelCount(d) > 1) showFloor();
    else renderer.setDungeon(d, { keepView: true });
    updateDoorLegend();
    showDungeonName();
    showSummary(d, builtMs);
    if (namePanelOpen()) showRoomNames(d);
    matchEncounterSwitch();
    showEncounters();
    showTreasure();
    $('canvasHint').textContent = `${verb}: ${res.label}`;
    updateHistoryButtons();
    saveDungeon();
  }
  const undoEdit = () => DM.current && showHistoryStep(editHistory.undo(DM.current), 'Undid');
  const redoEdit = () => DM.current && showHistoryStep(editHistory.redo(DM.current), 'Redid');
  $('undoEdit').addEventListener('click', undoEdit);
  $('redoEdit').addEventListener('click', redoEdit);
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return; // (those have undo of their own)
    if ($('discardDialog').open) return;
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) undoEdit();
    else if (key === 'y' || (key === 'z' && e.shiftKey)) redoEdit();
    else return;
    e.preventDefault();
  });

  // Keys: E turns Edit mode on and off, F fits the map to the screen, and in Edit mode D, H, R, S, T, C and N pick the Doors, Hallway, Room, Stairs, Treasure, Secret and Encounter tools
  const TOOL_KEYS = { d: 'door', h: 'draw', r: 'room', s: 'stairs', t: 'treasure', c: 'secret', n: 'encounter' };
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return; // (typing)
    if ($('discardDialog').open || $('editMode').offsetParent === null) return; // (a box is open, or the All view, which has no Edit mode)
    const key = e.key.toLowerCase();
    const on = $('editMode').getAttribute('aria-pressed') === 'true';
    if (key === 'e') {
      setEditMode(!on);
    } else if (key === 'f') {
      renderer.fit(); // (in Edit mode a double-click is for the doors and hallways, so this is how a mouse gets the whole map back)
    } else if (on && TOOL_KEYS[key]) {
      const button = [...$('editTools').querySelectorAll('[data-tool]')].find((b) => b.dataset.tool === TOOL_KEYS[key]);
      if (!button || button.hidden) return;
      setEditTool(TOOL_KEYS[key]);
    } else {
      return;
    }
    e.preventDefault();
  });

  renderer.onDoorChange = ({ token, removed, added, kind, dx, dy } = {}) => {
    updateDoorLegend();
    if (removed || added) showSummary(DM.current, builtMs); // (doorways and entrances are counted, and a hallway serves one room more or fewer)
    const what = kind === 'entrance' ? 'an entrance' : 'a door';
    if (added) $('canvasHint').textContent = kind === 'entrance' ? 'Added an entrance. Right-click it to remove it.' : kind === 'doorway' ? 'Added a door between the two rooms.' : 'Added a door into the hallway.';
    recordEdit(added ? `Add ${what}` : removed ? `Remove ${what}` : 'Change a door', token, { dx, dy });
  };
  // hallways were drawn or deleted: the legend, and the counts and footprint in the summary, follow
  renderer.onStairChange = ({ kind, token } = {}) => {
    updateDoorLegend();
    showSummary(DM.current, builtMs);
    recordEdit(kind === 'remove' ? 'Remove stairs' : 'Add stairs', token);
  };
  // a click the stairs tool could not use: say why, in the hint under the map, until the next tool or the next click
  renderer.onNote = (text) => {
    $('canvasHint').textContent = text;
  };
  // joining rooms would delete more than a number and a name: ask first
  renderer.confirmJoin = ({ plan, losses }) => {
    const from = plan.joins.map(DM.roomTag);
    const to = DM.roomTag(renderer.dungeon.rooms.find((r) => r.id === plan.keep));
    return askToDiscardEdits({
      title: `Join room ${from.join(', ')} to room ${to}?`,
      text: `This will delete ${losses.join('; ')}. Undo brings everything back.`,
      button: 'Continue',
      keep: 'Cancel',
    });
  };
  // a room was drawn, moved or deleted: the legend, summary and room names follow, and the hint says what else went with it
  renderer.onRoomChange = ({ kind, room, token, dx, dy, removed, dropped, joined = [] } = {}) => {
    updateDoorLegend();
    showSummary(DM.current, builtMs);
    if (namePanelOpen()) showRoomNames(DM.current);
    const tag = DM.roomTag(room);
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    let note = '';
    if (kind === 'delete') {
      const went = [removed.openings + removed.doorways > 0 && plural(removed.openings + removed.doorways, 'door'), removed.entrances > 0 && plural(removed.entrances, 'entrance'), removed.stairs.length > 0 && `stairs ${removed.stairs.join(', ')}`].filter(Boolean);
      note = `Deleted room ${tag}${went.length ? ` (${went.join(', ')} went with it)` : ''}. The rooms after it are renumbered.`;
    } else if (kind === 'move') {
      const lost = dropped.openings + dropped.doorways + dropped.entrances;
      note = `Moved room ${tag}${lost > 0 ? ` (${plural(lost, 'door')} went where it left)` : ''}.`;
    } else if (kind === 'expand') {
      const what = joined.length ? `Joined room ${joined.join(', ')} to room ${tag}` : `Expanded room ${tag}`;
      note = `${what}${dropped.entrances > 0 ? ` (${plural(dropped.entrances, 'entrance')} went where its wall was)` : ''}.${joined.length ? ' The rooms after it are renumbered.' : ''}`;
    } else {
      note = `Drew room ${tag}. Draw a hallway to it to add doors.`;
    }
    $('canvasHint').textContent = note;
    showTreasure(); // (rooms were renumbered, or a room went with its treasure)
    recordEdit(joined.length ? `Join room ${joined.join(', ')} to room ${tag}` : `${kind === 'delete' ? 'Delete' : kind === 'move' ? 'Move' : kind === 'expand' ? 'Expand' : 'Draw'} room ${tag}`, token, { dx, dy });
  };
  renderer.onLayoutChange = ({ kind, dx, dy, token } = {}) => {
    updateDoorLegend();
    showSummary(DM.current, builtMs);
    recordEdit(kind === 'erase' ? 'Delete a hallway' : 'Draw a hallway', token, { dx, dy });
  };

  // ---- levels ---------------------------------------------------------------------------
  // A dungeon of several levels has a row of buttons above the map, one for each floor and one for All. The map shows
  // one floor at a time (DM.floorView); All puts a picture of every floor over the map, side by side. Editing the doors and
  // hallways is for one floor at a time and is not offered yet.

  let shownDungeon = null; // the dungeon of several levels on the map, to tell a new one from another of its floors
  const mapArea = document.querySelector('.map-area');

  function levelButton(text, level, title) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.title = title;
    b.dataset.level = String(level);
    b.setAttribute('aria-pressed', String(level === viewLevel));
    b.addEventListener('click', () => {
      viewLevel = level;
      showFloor();
    });
    return b;
  }

  function buildLevelTabs(n) {
    const bar = $('levelTabs');
    bar.textContent = '';
    // the level buttons and All are one segmented control (Generate Level, with the other buttons that build, is beside it)
    const group = document.createElement('div');
    group.className = 'level-tabs-bar';
    for (let i = 1; i <= n; i++) group.append(levelButton(n <= 6 ? `Level ${i}` : String(i), i, `Show level ${i}`));
    group.append(levelButton('All', 'all', 'Show every level side by side'));
    bar.append(group);
    // builds the level on the map again (not for the All view)
    $('regenLevel').hidden = viewLevel === 'all';
  }
  $('regenLevel').addEventListener('click', () => regenerateLevel());

  /** Build the level on the map again (DM.regenerateLevel), asking first if it was changed by hand. */
  function regenerateLevel() {
    const d = DM.current;
    if (!d || viewLevel === 'all' || DM.levelCount(d) < 2) return;
    const n = viewLevel;
    const go = () => {
      const token = snapshotNow();
      const res = DM.regenerateLevel(d, n);
      if (!res.ok) {
        $('canvasHint').textContent = res.reason.charAt(0).toUpperCase() + res.reason.slice(1);
        return;
      }
      // the new rooms get fresh encounters (rolled as rerolls, so they differ from what the old rooms had)
      if (d.encounters && roller) for (const room of DM.allRooms(d).filter((r) => (r.level || 1) === n)) DM.rerollRoom(roller, d, room, encSettings);
      recordEdit(`Generate Level ${n}`, token, res);
      floorsAsBuilt[n - 1] = floorStates(d)[n - 1];
      // the map may have changed size and moved every level: the view moves the other way, so the picture stays where it was
      renderer.view.tx -= res.dx * renderer.view.scale;
      renderer.view.ty -= res.dy * renderer.view.scale;
      showFloor();
      showSummary(d, builtMs);
      if (namePanelOpen()) showRoomNames(d);
      $('canvasHint').textContent = `Level ${n} built again${res.kept ? `, with ${res.kept} stair${res.kept === 1 ? '' : 's'} kept` : ''}.`;
      $('regenLevel').focus();
    };
    if (floorStates(d)[n - 1] === floorsAsBuilt[n - 1] && !DM.allRooms(d).some((r) => (r.level || 1) === n && DM.isPlacedEncounter(r))) return go();
    askToDiscardEdits({
      title: 'Lose your edits to this level?',
      text: `Building level ${n} again will lose the edits you made to its doors and hallways, the treasure, secrets and encounters you placed, and the room names you typed on it. The other levels stay as they are.`,
      button: 'Generate Level',
    }).then((yes) => yes && go());
  }

  /** A small picture of every floor, in the all-levels view over the map. A click on one goes to that level. */
  function buildGallery(d) {
    const host = $('allLevels');
    host.textContent = '';
    for (let n = 1; n <= DM.levelCount(d); n++) {
      const figure = document.createElement('figure');
      const caption = document.createElement('figcaption');
      caption.textContent = `Level ${n}`;
      const canvas = renderer.imageOf(DM.floorView(d, n), { legend: false, size: 1100 });
      if (!canvas) continue;
      canvas.title = `Show level ${n}`;
      canvas.addEventListener('click', () => {
        viewLevel = n;
        showFloor();
      });
      figure.append(caption, canvas);
      host.append(figure);
    }
  }

  /** The all-levels pictures are drawn in the colors and numbering as they were: draw them again when those change. */
  function redrawGallery() {
    if (DM.current && viewLevel === 'all' && DM.levelCount(DM.current) > 1) buildGallery(DM.current);
  }

  /** Show the dungeon (DM.current) on the map: the level in viewLevel, or all of them. */
  function showFloor() {
    const d = DM.current;
    if (!d) return;
    const n = DM.levelCount(d);
    if (n === 1 || (viewLevel !== 'all' && viewLevel > n)) viewLevel = 1;
    const multi = n > 1;
    const all = multi && viewLevel === 'all';
    $('levelTabs').hidden = !multi;
    if (multi) buildLevelTabs(n);
    else $('regenLevel').hidden = true;
    $('exportScope').hidden = !multi;
    // (Edit mode works on the level on the map; the all-levels view is for looking, and its pictures are not editable)
    if (all && $('editMode').getAttribute('aria-pressed') === 'true') setEditMode(false);
    // the Stairs tool is for dungeons of several levels
    $('stairsTool').hidden = !multi;
    if (!multi && renderer.editTool === 'stairs') setEditTool('door');
    mapArea.classList.toggle('showing-all', all);
    $('mapStack').classList.toggle('showing-all', all); // (the buttons and legend are around the map, not in it)
    $('allLevels').hidden = !all;
    if (all) buildGallery(d);
    else $('allLevels').textContent = '';
    if (!multi) renderer.setDungeon(d);
    else {
      // every floor is shown in the view that fits level 1 (its entrances stick out of the map), so that a stair is in the
      // same place on screen on both of the floors it joins; the view is only fitted when a new dungeon comes
      const fresh = shownDungeon !== d;
      if (fresh) renderer.setDungeon(DM.floorView(d, 1));
      const level = all ? 1 : viewLevel;
      if (!fresh || level !== 1) renderer.setDungeon(DM.floorView(d, level), { keepView: true });
    }
    shownDungeon = multi ? d : null;
    updateDoorLegend();
    showEncounters(); // (the list is of the level on the map)
    showTreasure();
  }

  /**
   * Build and show a dungeon from the current form values.
   * With randomSeed, the seed field is ignored and a fresh random seed is used instead;
   * that new seed is then put in the seed field.
   * fromLink is for a dungeon asked for by a share link: the link stays in the address bar.
   * Any other new dungeon is no longer the one the link describes, so the link is dropped.
   * fillSeed is for the Generate Dungeon button: if the seed box was blank, it is filled in
   * with the seed the new dungeon was built from, so that seed can be kept, changed or shared.
   */
  function generate({ randomSeed = false, fromLink = false, fillSeed = false, note = '' } = {}) {
    const raw = readParams();
    if (randomSeed) raw.seed = '';
    // a link from before short hallways were straight builds them as it did (not a setting of the page: just for that dungeon)
    if (fromLink && linkShortBends) raw.shortBends = true;
    linkShortBends = false;
    // ... and one from before Double doors set the width of open archways keeps them 1 square wide
    if (fromLink && linkNarrowArchways) raw.narrowArchways = true;
    linkNarrowArchways = false;
    // ... and one from before Doors was about the doorways between rooms has a door in every one
    if (fromLink && linkClosedDoorways) raw.closedDoorways = true;
    linkClosedDoorways = false;
    const check = DM.validateParams(raw);
    showErrors(check.errors);
    if (!check.ok) {
      $('summary').innerHTML = '<p class="fail">Fix the highlighted inputs and try again.</p>';
      return;
    }
    if (!fromLink) dropLinkFromAddress();
    const firstBuild = startingUp; // (a build made while the page opens leaves a kept dungeon alone)
    const fillBlankSeed = fillSeed && !randomSeed && check.params.seed === null;

    const clicked = randomSeed ? $('generateRandom') : $('generate');
    generating = true;
    for (const b of generateButtons) b.disabled = true;
    // The busy look (a dimmed bar, "Generating…" on the button pressed) is only for a build big enough to be seen taking a
    // while: on a small one it would be on screen for a few milliseconds, and flash. The buttons keep their width either way.
    const slow = (check.params.roomCount || 0) * (check.params.levels || 1) >= 80;
    if (slow) {
      for (const b of generateButtons) b.style.minWidth = `${b.offsetWidth}px`;
      clicked.querySelector('.btn-label').textContent = 'Generating…';
      $('mapActions').classList.add('busy');
    }
    // let the browser paint the busy state before the (synchronous) generation runs
    setTimeout(() => {
      try {
        const t0 = performance.now();
        const dungeon = DM.generateDungeon(check.params);
        const ms = performance.now() - t0;
        setDungeonName(dungeon, pendingName !== null ? pendingName : dungeonName());
        pendingName = null;
        DM.current = dungeon;
        showDungeonName();
        applyEncounters(dungeon, pendingEncounters || {}); // (the encounters a link names, or a fresh set)
        pendingEncounters = null;
        // the treasure a link names (rolled now, or once the Loot Generator is loaded)
        if (fromLink) DM.placeTreasure(dungeon, pendingTreasure);
        pendingTreasure = null;
        DM.applyTreasureSpots(lootGen, dungeon);
        editsAsBuilt = DM.editState(dungeon);
        floorsAsBuilt = floorStates(dungeon);
        editHistory.clear();
        updateHistoryButtons();
        builtMs = ms;
        showFloor();
        showSummary(dungeon, ms);
        if (note) $('summary').insertAdjacentHTML('beforeend', `<p class="warn">${escapeHtml(note)}</p>`);
        if (namePanelOpen()) showRoomNames(dungeon);
        if (encPanelOpen()) showEncounters();
        setExportStatus('');
        if (!firstBuild) saveDungeon(); // (a new dungeon has no edits: the kept one goes, or this one is kept in its place for its name)
        // the random button always shows the seed it picked; a blank box is filled
        // (unless something was typed into it while the dungeon was being built)
        if (randomSeed || (fillBlankSeed && $('seed').value.trim() === '')) $('seed').value = dungeon.seed;
      } catch (err) {
        console.error(err);
        $('summary').innerHTML = `<p class="fail">Could not generate a dungeon: ${escapeHtml(err.message)}</p>`;
      } finally {
        generating = false;
        generateButtons.forEach((b, i) => {
          b.querySelector('.btn-label').textContent = generateLabels[i];
          b.style.minWidth = '';
        });
        updateGuard();
        $('mapActions').classList.remove('busy');
      }
    }, slow ? 20 : 0);
  }

  $('params').addEventListener('submit', (e) => {
    e.preventDefault();
    if (missingChoices().length) return;
    ifEditsDiscarded(() => generate({ fillSeed: true }));
  });
  $('generateRandom').addEventListener('click', () => !missingChoices().length && ifEditsDiscarded(() => generate({ randomSeed: true })));
  for (const f of ['avgRoomSize', 'minRoomWidth', 'minRoomLength', 'sizeVariance', 'connectionRandomness', 'levels', 'levelStairs']) $(f).addEventListener('input', updateHints);
  $('connectionTypeSelect').addEventListener('change', updateRandomnessHint);

  $('edgeEntrancesOnly').addEventListener('change', updateEdgeOnlyHint);
  $('building').addEventListener('change', updateModes);
  $('footprintSelect').addEventListener('change', updateModes);
  $('circulationSelect').addEventListener('change', updateModes);

  for (const box of shapeBoxes()) box.addEventListener('change', updateShapesHint);
  for (const [id, on] of [['shapesAll', true], ['shapesNone', false]]) {
    $(id).addEventListener('click', () => {
      for (const box of shapeBoxes()) box.checked = on;
      updateShapesHint();
      saveSettings();
    });
  }
  $('hallDoorsSelect').addEventListener('change', updateDoorsHint);
  $('doubleDoorsSelect').addEventListener('change', updateDoubleDoors);
  $('hallWidth').addEventListener('input', updateDoubleDoors);
  $('spacingSelect').addEventListener('change', updateSpacingHint);
  $('layoutSelect').addEventListener('change', updateLayoutHint);
  for (const box of hallBoxes()) box.addEventListener('change', updateHallTypesHint);
  for (const [id, on] of [['hallTypesAll', true], ['hallTypesNone', false]]) {
    $(id).addEventListener('click', () => {
      for (const box of hallBoxes()) box.checked = on;
      updateHallTypesHint();
      saveSettings();
    });
  }

  // Label position is about drawing, not building: it takes effect at once, with no new dungeon
  function updateLabelPosition() {
    const choice = document.querySelector('input[name="labelPosition"]:checked').value;
    renderer.setOption('labelPosition', choice);
    redrawGallery();
  }
  for (const radio of document.querySelectorAll('input[name="labelPosition"]')) radio.addEventListener('change', updateLabelPosition);

  // ---- colors ------------------------------------------------------------------
  // One row per category (src/palette.js): its ready-made colors as swatches, then a free picker.
  // Like Label position, this is about drawing: the map and the legend change at once.
  const colors = DM.defaultColors();
  const colorRows = new Map(); // category id -> { cat, radios, custom, customSwatch, name }

  function applyColors() {
    const theme = DM.themeFrom(colors);
    renderer.setTheme(theme);
    redrawGallery();
    // the legend and the page behind the map follow along through CSS variables
    for (const [name, value] of Object.entries(DM.themeCssVars(theme))) document.documentElement.style.setProperty(name, value);
  }

  /** Show the category's current color: tick the matching ready-made swatch, or mark the free picker. */
  function showColor(row) {
    const hex = colors[row.cat.id];
    let match = null;
    for (const radio of row.radios) {
      radio.checked = radio.value === hex;
      if (radio.checked) match = radio;
    }
    row.custom.value = hex; // so the picker opens on the current color
    row.customSwatch.classList.toggle('active', !match);
    row.customSwatch.querySelector('.dot').style.setProperty('--sw', hex);
    row.name.textContent = match ? row.cat.presets.find((p) => p.hex === hex).name : hex;
  }

  function chooseColor(row, hex) {
    if (!DM.isHexColor(hex)) return;
    colors[row.cat.id] = hex.toLowerCase();
    showColor(row);
    applyColors();
  }

  for (const cat of DM.COLOR_CATEGORIES) {
    const field = document.createElement('fieldset');
    field.className = 'field color-field';
    field.id = `color-${cat.id}`;
    const legend = document.createElement('legend');
    legend.append(`${cat.title} `);
    const name = document.createElement('span');
    name.className = 'color-name';
    legend.append(name);
    const swatches = document.createElement('div');
    swatches.className = 'swatches';
    field.append(legend, swatches);

    const row = { cat, radios: [], custom: null, customSwatch: null, name };
    for (const preset of cat.presets) {
      const label = document.createElement('label');
      label.className = 'swatch';
      label.title = `${preset.name} ${preset.hex}`;
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = `color-${cat.id}`;
      radio.value = preset.hex;
      radio.setAttribute('aria-label', `${cat.title}: ${preset.name}`);
      radio.addEventListener('change', () => chooseColor(row, preset.hex));
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.setProperty('--sw', preset.hex);
      label.append(radio, dot);
      swatches.append(label);
      row.radios.push(radio);
    }
    const customSwatch = document.createElement('label');
    customSwatch.className = 'swatch custom';
    customSwatch.title = 'Pick any color';
    const custom = document.createElement('input');
    custom.type = 'color';
    custom.setAttribute('aria-label', `${cat.title}: pick any color`);
    custom.addEventListener('input', () => chooseColor(row, custom.value));
    const customDot = document.createElement('span');
    customDot.className = 'dot';
    customSwatch.append(custom, customDot);
    swatches.append(customSwatch);
    row.custom = custom;
    row.customSwatch = customSwatch;

    $('colorPickers').append(field);
    colorRows.set(cat.id, row);
    showColor(row);
  }

  // The map follows the page's theme (Parchment or Lamplight, chosen in the top bar) while its colors are one theme's
  // ready-made set (src/palette.js, DM.themeColors). Once any color is picked by hand, it keeps that color in both themes.
  // This is only about drawing: it does not count as a change, so a link that was opened stays unsaved.
  function followTheme(theme) {
    if (DM.isThemeColors(colors, theme)) return;
    if (!DM.THEMES.some((other) => other !== theme && DM.isThemeColors(colors, other))) return;
    Object.assign(colors, DM.themeColors(theme));
    for (const row of colorRows.values()) showColor(row);
    applyColors();
  }
  document.addEventListener('aeldara:theme', (e) => followTheme(e.detail.theme));

  $('resetColors').addEventListener('click', () => {
    Object.assign(colors, DM.themeColors(DM.currentTheme()));
    for (const row of colorRows.values()) showColor(row);
    applyColors();
    saveSettings();
  });

  // the legend sits on the map; its title folds it away when it is in the way
  $('legendToggle').addEventListener('click', () => {
    const open = $('legendToggle').getAttribute('aria-expanded') !== 'true';
    $('legendToggle').setAttribute('aria-expanded', String(open));
    $('legendToggle').title = open ? 'Hide the legend' : 'Show the legend';
    $('legendList').hidden = !open;
  });

  /** The On or Off beside a display switch. */
  const showSwitchState = (id) => ($(`${id}State`).textContent = $(id).checked ? 'On' : 'Off');
  for (const id of ['showGrid', 'showLabels', 'hatching', 'caveWalls']) {
    $(id).addEventListener('change', (e) => {
      renderer.setOption(id, e.target.checked);
      redrawGallery();
      showSwitchState(id);
    });
  }
  // the switch for the legend on the picture and printout (it changes nothing on the map)
  $('exportLegend').addEventListener('change', () => showSwitchState('exportLegend'));
  // the switch for the player version: what goes out leaves out what players should not see (the map on the page keeps it all)
  $('playerVersion').addEventListener('change', () => {
    showSwitchState('playerVersion');
    $('shareUrl').hidden = true; // (a link shown there to copy by hand was made with the switch the other way)
    setExportStatus('');
  });
  $('zoomIn').addEventListener('click', () => renderer.zoomBy(1.4));
  $('zoomOut').addEventListener('click', () => renderer.zoomBy(1 / 1.4));
  $('fit').addEventListener('click', () => renderer.fit());

  // ---- share and export ----------------------------------------------------------
  // A link, a picture, the data, or paper. All of it is made in the page: nothing is sent anywhere.

  function setExportStatus(text) {
    $('exportStatus').textContent = text;
  }

  function radioValue(name) {
    return document.querySelector(`input[name="${name}"]:checked`).value;
  }

  /** Choose an option of a dropdown (a value it does not have is ignored). */
  function setSelect(id, value) {
    const select = $(id);
    if (Array.from(select.options).some((o) => o.value === value)) select.value = value;
  }

  function setRadio(name, value) {
    for (const radio of document.querySelectorAll(`input[name="${name}"]`)) radio.checked = radio.value === value;
  }

  /** How the map is drawn right now (not part of building the dungeon, but part of how it looks). */
  function currentDisplay() {
    return {
      labelPosition: radioValue('labelPosition'),
      showGrid: $('showGrid').checked,
      showLabels: $('showLabels').checked,
      hatching: $('hatching').checked,
      caveWalls: $('caveWalls').checked,
      colors: { ...colors },
    };
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** The levels the picture and the printout cover: the one level, or (of several) the one on the map or all of them. (To the players, a level they cannot reach is not there.) */
  function levelsToDraw() {
    const d = dungeonToExport();
    const n = DM.levelCount(DM.current);
    const reached = (level) => !forPlayers() || (level <= DM.levelCount(d) && DM.floorView(d, level).rooms.length > 0);
    if (n > 1 && viewLevel !== 'all' && $('exportScopeSelect').value === 'this') return [viewLevel].filter(reached);
    return Array.from({ length: n }, (_, i) => i + 1).filter(reached);
  }

  /** Is the Player version switch on? Then the link, the picture, the data and the printout are all made for the players. */
  const forPlayers = () => $('playerVersion').checked;
  /** The dungeon as it goes out: the one on the page, or its player version. */
  const dungeonToExport = () => (forPlayers() ? DM.playerVersion(DM.current) : DM.current);
  /** The file name of what goes out, such as "The-Sunken-Crypt.png", or "dungeon-482910337.png" for one with no name. The players' never has the seed. */
  const exportName = (extension) => DM.exportFileName(DM.current, extension, forPlayers() ? 'player' : '');
  /** What the player version leaves out, for the status line ('' for nothing, or for your own version). */
  function leftOut() {
    const n = forPlayers() ? DM.hiddenRooms(DM.current) : 0;
    return n ? ` ${n} ${n === 1 ? 'room' : 'rooms'} behind secret doors left out.` : '';
  }

  function levelCaption(n) {
    const d = dungeonToExport();
    const levels = DM.levelCount(d);
    if (forPlayers() && levels > 1) return `Level ${n} · ${DM.exportCaption(DM.floorView(d, n))}`; // (not of how many)
    return levels === 1 ? DM.exportCaption(d) : `Level ${n} of ${levels} · ${DM.exportCaption(DM.floorView(d, n))}`;
  }

  /** A picture of the whole of each level asked for (not just what is on screen), a canvas each; `size` is the longer side, in px. */
  function pictureCanvases(size) {
    if (!DM.current) return [];
    const d = dungeonToExport();
    const legend = $('exportLegend').checked;
    return levelsToDraw().map((n, i) => renderer.imageOf(DM.floorView(d, n), { legend, caption: levelCaption(n), title: i === 0 ? dungeonName() : '', size, numbers: !forPlayers() }));
  }

  /** The pictures one above the other, in one canvas (one picture of a dungeon of several levels). */
  function stackCanvases(list) {
    if (list.length === 1) return list[0];
    const gap = 40;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(...list.map((c) => c.width));
    canvas.height = list.reduce((h, c) => h + c.height, 0) + gap * (list.length - 1);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = renderer.theme.background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    let y = 0;
    for (const c of list) {
      ctx.drawImage(c, Math.floor((canvas.width - c.width) / 2), y);
      y += c.height + gap;
    }
    return canvas;
  }

  /** The picture of the whole map (not just what is on screen) as a PNG, or null if the browser cannot make it. */
  function pictureCanvas() {
    if (!DM.current) return null;
    const n = levelsToDraw().length;
    // (the more levels in one picture, the smaller each, so that the picture stays a size a browser can make)
    const list = pictureCanvases(n === 1 ? 3920 : Math.max(500, Math.min(3920, Math.floor(14000 / n) - 300)));
    return list.length === 0 || list.some((c) => !c) ? null : stackCanvases(list);
  }

  function pictureBlob() {
    const canvas = pictureCanvas();
    if (!canvas) return Promise.resolve(null);
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  const NO_DUNGEON = 'Generate a dungeon first.';
  const NO_PICTURE = 'The browser could not make the picture. Try it without the legend, or with a smaller dungeon.';

  const NO_LEVEL = 'The players cannot reach this level without a secret door, so there is nothing of it to give them.';

  async function downloadPicture() {
    if (!DM.current) return setExportStatus(NO_DUNGEON);
    if (levelsToDraw().length === 0) return setExportStatus(NO_LEVEL);
    setExportStatus('Making the picture…');
    await pause(30); // let that show before the picture is drawn
    const blob = await pictureBlob();
    if (!blob) return setExportStatus(NO_PICTURE);
    let name = exportName('png');
    const drawn = levelsToDraw();
    if (DM.levelCount(dungeonToExport()) > 1 && drawn.length === 1) name = name.replace(/\.png$/, `-level${drawn[0]}.png`);
    download(blob, name);
    setExportStatus(`Saved ${name}${leftOut() ? `.${leftOut()}` : ''}`);
  }

  function downloadData() {
    if (!DM.current) return setExportStatus(NO_DUNGEON);
    const name = exportName('json');
    download(new Blob([DM.dungeonJson(dungeonToExport())], { type: 'application/json' }), name);
    setExportStatus(`Saved ${name}${leftOut() ? `.${leftOut()}` : ''}`);
  }

  /** The treasure a link can name: the spots in rooms that are as the generator built them (a link builds the dungeon without the edits). */
  function linkTreasure() {
    const d = DM.current;
    if (!DM.treasureList(d).length) return { spots: [], left: 0 };
    const unchanged = DM.withoutTreasure(DM.editState(d)) === DM.withoutTreasure(editsAsBuilt);
    return DM.treasureForLink(d, unchanged ? d : DM.generateDungeon({ ...d.params }));
  }

  /** The link for the dungeon on show: its inputs (with the seed it really used) and how it is drawn. */
  function shareLink() {
    const contents = forPlayers() ? {} : { encounters: DM.current.encounters, treasure: linkTreasure().spots };
    contents.name = dungeonName(); // (the players' link has it too: it is the title of their map)
    const display = currentDisplay();
    if (forPlayers()) display.showLabels = false; // (the players' copy never has room numbers)
    const text = DM.encodeShare({ params: DM.current.params, display, ...contents });
    return `${location.href.split('#')[0]}#${text}`;
  }

  async function copyLink() {
    if (!DM.current) return setExportStatus(NO_DUNGEON);
    const field = $('shareUrl');
    const players = forPlayers();
    // a link rebuilds the doors the generator made, so to the players it would show each secret door as a door
    const secret = players ? DM.secretDoors(DM.current) : 0;
    if (secret > 0) {
      field.hidden = true;
      setExportStatus(`No link was copied: it would show your ${secret === 1 ? 'secret door as an ordinary door' : `${secret} secret doors as ordinary doors`}. Give the players the picture or the printout instead.`);
      return false;
    }
    const url = shareLink();
    field.value = url;
    let copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch (err) {
      // no clipboard access (an old browser, or a page that is not secure): fall back to selecting the text
      field.hidden = false;
      field.select();
      try {
        copied = document.execCommand('copy');
      } catch (err2) {
        copied = false;
      }
    }
    field.hidden = copied;
    if (!copied) field.focus();
    // a link holds the settings, not the edits: the dungeon it rebuilds has the doors the generator made
    const edited = DM.withoutTreasure(DM.editState(DM.current)) !== DM.withoutTreasure(editsAsBuilt);
    const { left } = linkTreasure();
    const lost = left && !players ? ` Treasure and secrets in rooms you changed are not in it (${left}).` : '';
    const made = players ? 'Player link copied, without treasure, secrets and encounters.' : 'Link copied.';
    const copiedText = edited ? `${made} It brings back this dungeon without your edits to its doors and hallways, or the room names you typed: save the picture or the data to keep those.${lost}` : `${made} Opening it brings back this ${players ? 'map' : 'dungeon'}.`;
    setExportStatus(copied ? copiedText : 'Copy the link from the box above.');
    return copied;
  }

  // Print: a page for each level, with the whole map as a picture and the strip under it as another, as wide as the page
  // whatever the map's shape; then the details of the rooms. That is all there is on paper (see @media print). The pages are
  // made when asked for, and dropped once printing is done.
  let printUrls = [];

  /** What goes on the pages, a level each: [map] or, with the legend, [map, strip] (canvases; null for one the browser could not make). */
  function printCanvases() {
    if (!DM.current) return [];
    const d = dungeonToExport();
    const legend = $('exportLegend').checked;
    const size = levelsToDraw().length === 1 ? 3920 : 2400;
    return levelsToDraw().map((n) => (legend ? ['map', 'strip'] : ['map']).map((part) => renderer.imageOf(DM.floorView(d, n), { legend, caption: levelCaption(n), size, paper: true, part, numbers: !forPlayers() })));
  }

  /** The page after the maps: what is in each room of the levels printed. Empty for the players, or with nothing to tell. */
  function fillPrintDetails() {
    const box = $('printDetails');
    box.textContent = '';
    const rooms = forPlayers() ? [] : DM.roomDetails(DM.current, levelsToDraw());
    if (!rooms.length) return;
    const add = (parent, tag, text) => {
      const el = document.createElement(tag);
      el.textContent = text;
      parent.append(el);
      return el;
    };
    add(box, 'h2', dungeonName() ? `Rooms of ${dungeonName()}` : `Rooms of dungeon ${DM.current.seed}`);
    for (const room of rooms) {
      const whole = add(box, 'div', '');
      whole.className = 'print-room';
      const div = add(whole, 'div', ''); // the heading and the first part, kept together
      div.className = 'print-part';
      add(div, 'h3', `${room.tag}${room.name ? ` - ${room.name}` : ''}`);
      if (room.ways.length) add(div, 'p', `${room.ways.join('. ')}.`);
      if (!room.parts.length) add(div, 'p', 'Empty room.');
      room.parts.forEach((part, i) => {
        const box = i === 0 ? div : add(whole, 'div', '');
        box.className = 'print-part';
        add(box, 'h4', part.title);
        for (const line of part.lines) add(box, 'p', line);
        if (part.list.length) {
          const ul = add(box, 'ul', '');
          for (const item of part.list) add(ul, 'li', item);
        }
        for (const line of part.after || []) add(box, 'p', line);
      });
    }
  }

  function clearPrintPages() {
    $('printPages').textContent = '';
    $('printDetails').textContent = '';
    for (const url of printUrls) URL.revokeObjectURL(url);
    printUrls = [];
  }

  /** Lay out the pages: `levels` has the pictures (URLs) of each level, as printCanvases gives them. */
  function setPrintPages(levels) {
    for (const urls of levels) {
      const page = document.createElement('div');
      page.className = 'print-page';
      if (dungeonName() && $('exportLegend').checked) {
        const title = document.createElement('h1');
        title.textContent = dungeonName();
        page.append(title);
      }
      urls.forEach((url, i) => {
        const img = document.createElement('img');
        img.className = i === 0 ? 'print-map' : 'print-strip';
        img.alt = i === 0 ? 'The dungeon map' : 'The details of the map and its key';
        img.src = url;
        page.append(img);
      });
      $('printPages').append(page);
    }
    fillPrintDetails();
  }

  async function printMap() {
    if (!DM.current) return setExportStatus(NO_DUNGEON);
    if (levelsToDraw().length === 0) return setExportStatus(NO_LEVEL);
    setExportStatus('Getting the page ready…');
    await pause(30);
    const toBlob = (c) => new Promise((resolve) => (c ? c.toBlob(resolve, 'image/png') : resolve(null)));
    const levels = await Promise.all(printCanvases().map((list) => Promise.all(list.map(toBlob))));
    if (levels.length === 0 || levels.flat().some((b) => !b)) return setExportStatus(NO_PICTURE);
    clearPrintPages();
    const urls = levels.map((list) => list.map((b) => URL.createObjectURL(b)));
    printUrls = urls.flat();
    setPrintPages(urls);
    try {
      await Promise.all([...$('printPages').querySelectorAll('img')].map((img) => img.decode())); // printing before the pictures are ready would give blank pages
    } catch (err) {
      clearPrintPages();
      return setExportStatus(NO_PICTURE);
    }
    setExportStatus(leftOut().trim());
    window.print();
  }

  // Browsers print the page's address in the margin, and a link holds the seed and every secret: on the players' printout it has none
  let addressBefore = null;
  function hideAddress() {
    if (!forPlayers() || !location.hash) return;
    addressBefore = location.href;
    history.replaceState(history.state, '', location.href.split('#')[0]);
  }
  window.addEventListener('afterprint', () => {
    if (addressBefore) history.replaceState(history.state, '', addressBefore);
    addressBefore = null;
  });

  // Ctrl+P and the browser's own Print menu skip the button: make the pages right then
  window.addEventListener('beforeprint', () => {
    hideAddress();
    if ($('printPages').childElementCount || !DM.current) return;
    const levels = printCanvases();
    if (levels.length > 0 && levels.flat().every((c) => c)) setPrintPages(levels.map((list) => list.map((c) => c.toDataURL('image/png'))));
  });
  window.addEventListener('afterprint', clearPrintPages);

  $('downloadPng').addEventListener('click', downloadPicture);
  $('downloadJson').addEventListener('click', downloadData);
  $('copyLink').addEventListener('click', copyLink);
  // Share, beside the build buttons: copy the link, and open Export so the copy is confirmed where the other ways out are
  $('shareButton').addEventListener('click', () => {
    const exportBlade = document.querySelector('.blade[data-blade="export"]');
    if (exportBlade.classList.contains('collapsed')) {
      setBlade(exportBlade, true);
      saveBlades();
    }
    copyLink().then((copied) => copied && showShareToast());
  });

  /** "Link has been copied to the clipboard" in the middle of the page, fading away over four seconds. */
  function showShareToast() {
    const toast = $('shareToast');
    toast.textContent = forPlayers() ? 'Player link has been copied to the clipboard' : 'Link has been copied to the clipboard';
    toast.classList.remove('fading');
    toast.hidden = false;
    void toast.offsetWidth; // restart the fade when Share is pressed again before it ends
    toast.classList.add('fading');
  }
  $('shareToast').addEventListener('animationend', (e) => {
    e.target.hidden = true;
    e.target.classList.remove('fading');
  });
  $('printMap').addEventListener('click', printMap);
  // the link box sits inside the form: Enter there should not build a new dungeon
  $('shareUrl').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.preventDefault();
  });

  // ---- opening a share link ---------------------------------------------------------

  /** Take the inputs from a link (or the kept settings). Anything it leaves out has its usual value: a link names only what differs. */
  function applyForm(named) {
    const form = { ...DM.formDefaults(), ...named };
    for (const f of FIELDS) if (form[f] !== undefined) $(f).value = String(form[f]);
    if (form.connectionType !== undefined) setSelect('connectionTypeSelect', form.connectionType);
    if (form.hallDoors !== undefined) setSelect('hallDoorsSelect', form.hallDoors);
    // (not one of the starting values of the links' versions: a link from before double doors says 'none', a later one names it unless usual)
    setSelect('doubleDoorsSelect', form.doubleDoors !== undefined ? form.doubleDoors : DM.DEFAULT_DOUBLE_DOORS);
    if (form.spacing !== undefined) setSelect('spacingSelect', form.spacing);
    if (form.layout !== undefined) setSelect('layoutSelect', form.layout);
    if (form.edgeEntrancesOnly !== undefined) $('edgeEntrancesOnly').checked = form.edgeEntrancesOnly;
    $('building').checked = form.building === true; // (off unless said)
    if (form.footprint !== undefined) setSelect('footprintSelect', form.footprint);
    if (form.circulation !== undefined) setSelect('circulationSelect', form.circulation);
    if (form.roomShapes !== undefined) for (const box of shapeBoxes()) box.checked = form.roomShapes.includes(box.value);
    if (form.hallTypes !== undefined) for (const box of hallBoxes()) box.checked = form.hallTypes.includes(box.value);
    // a link without a seed asks for a random dungeon, not whatever is left in the box
    $('seed').value = form.seed !== undefined ? form.seed : '';
    updateHints();
    updateEdgeOnlyHint();
    updateModes();
    updateShapesHint();
  }

  /** A link holds only what differs from the usual look, so what it leaves out is the usual. */
  function applyDisplay(display) {
    setRadio('labelPosition', display.labelPosition || 'inside');
    updateLabelPosition();
    $('showGrid').checked = display.showGrid !== false;
    renderer.setOption('showGrid', $('showGrid').checked);
    $('showLabels').checked = display.showLabels !== false;
    renderer.setOption('showLabels', $('showLabels').checked);
    $('hatching').checked = display.hatching === true;
    renderer.setOption('hatching', $('hatching').checked);
    $('caveWalls').checked = display.caveWalls === true;
    renderer.setOption('caveWalls', $('caveWalls').checked);
    for (const id of ['showGrid', 'showLabels', 'hatching', 'caveWalls']) showSwitchState(id);
    Object.assign(colors, DM.defaultColors(), display.colors);
    for (const row of colorRows.values()) showColor(row);
    applyColors();
    followTheme(DM.currentTheme());
  }

  /** Build the dungeon a link describes. Returns false if the address holds no link. */
  function openLink() {
    const link = DM.decodeShare(location.hash);
    if (!link.hasSettings) return false;
    applyForm(link.form);
    applyDisplay(link.display);
    // a link without encounters has them off, like any setting it leaves out
    encSettings = link.encounters ? link.encounters.settings : DM.encounterDefaults();
    encNone = { diffs: false, envs: false, types: false, books: false };
    pendingEncounters = link.encounters || null;
    pendingTreasure = link.treasure;
    pendingName = link.name;
    linkShortBends = link.form.shortBends === true;
    linkNarrowArchways = link.form.narrowArchways === true;
    linkClosedDoorways = link.form.closedDoorways === true;
    showEncounterSettings();
    // a link from a later version of the page than this one (an old copy of the page, cached or saved) may not build the same
    const note = link.newer ? 'This link was made with a newer version of Dungeon Maker than this page. Reload the page to get the latest version, or the dungeon may not come out the same.'
      : link.tileMode ? 'This link was made with Tile mode, which has been removed, so this is an ordinary dungeon and not the one the link was made from.' : '';
    generate({ fromLink: true, note });
    return true;
  }

  /** Once a different dungeon is made, the address should not still point at the old one. */
  function dropLinkFromAddress() {
    if (!location.hash) return;
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (err) {
      // some browsers will not rewrite the address of a local file: the link just stays
    }
  }

  // a link pasted into the address bar of this page (if the edits are kept, the address stops naming a link)
  window.addEventListener('hashchange', () => ifEditsDiscarded(openLink, dropLinkFromAddress));

  // ---- remembered settings -------------------------------------------------------
  // Every input, switch and color is kept in this browser (localStorage) as it changes, in the same
  // text as a share link, and comes back on the next visit. The seed is left out: it would make
  // every visit open the same dungeon. A share link opened in the address bar wins over what is kept,
  // and does not overwrite it until something is changed.

  const SETTINGS_KEY = 'dungeonMaker.settings';

  /** The inputs as typed (even half-typed: the tolerant reading of a link drops what is not valid), without the seed. */
  function settingsText() {
    const params = readParams();
    delete params.seed;
    return DM.encodeShare({ params, display: currentDisplay(), encounters: { settings: encSettings } });
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, settingsText());
    } catch (err) {
      // storage can be blocked (private mode, a local file in some browsers): settings just are not kept
    }
  }

  function restoreSettings() {
    let text = null;
    try {
      text = localStorage.getItem(SETTINGS_KEY);
    } catch (err) {
      return false;
    }
    const kept = DM.decodeShare(text, { kept: true });
    if (!kept.hasSettings) return false;
    delete kept.form.seed;
    applyForm(kept.form);
    applyDisplay(kept.display);
    // (the table and the habitat rules of an older link are for its own rooms, not for what this page rolls from now on)
    encSettings = kept.encounters ? { ...kept.encounters.settings, table: DM.ENCOUNTER_SHAPES_TABLE, habitats: DM.encounterDefaults().habitats } : DM.encounterDefaults();
    encNone = { diffs: false, envs: false, types: false, books: false };
    showEncounterSettings();
    return true;
  }

  // how the page first comes (taken before anything is restored), for Reset all
  const factoryForm = readParams();
  factoryForm.seed = '';
  factoryForm.hallTypes = factoryForm.hallTypes.slice();
  factoryForm.roomShapes = factoryForm.roomShapes.slice();
  const factoryDisplay = { labelPosition: 'inside', showGrid: true, showLabels: true, hatching: false, caveWalls: false, colors: DM.defaultColors() };

  $('resetSettings').addEventListener('click', () =>
    ifEditsDiscarded(() => {
      applyForm({ ...factoryForm, roomShapes: factoryForm.roomShapes.slice(), hallTypes: factoryForm.hallTypes.slice() });
      applyDisplay(factoryDisplay);
      encSettings = DM.encounterDefaults();
      encNone = { diffs: false, envs: false, types: false, books: false };
      showEncounterSettings();
      $('exportLegend').checked = true;
      showSwitchState('exportLegend');
      $('playerVersion').checked = false;
      showSwitchState('playerVersion');
      try {
        localStorage.removeItem(SETTINGS_KEY);
      } catch (err) {
        // nothing was kept, or it cannot be reached
      }
      if (rollerByHand) useLiveRoller();
      pendingName = '';
      generate();
    })
  );

  // any change in the columns (typing, chips, switches, colors) is kept; a link opened in the address bar is not,
  // until something is changed
  $('params').addEventListener('input', saveSettings);
  $('params').addEventListener('change', saveSettings);

  updateHints();
  updateEdgeOnlyHint();
  updateShapesHint();
  updateLabelPosition(); // (a browser can bring back a choice made before a reload)
  applyColors();
  followTheme(DM.currentTheme());
  showEncounterSettings();
  loadRoller();
  loadLootGenerator();
  if (!openLink()) {
    restoreSettings();
    if (!restoreDungeon()) generate();
  }
  startingUp = false; // (a build asked for above, still under way, counts as the first)
})();
