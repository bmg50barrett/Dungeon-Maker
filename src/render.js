/*
 * Canvas renderer for a dungeon model (see generator.js for the model format).
 *
 * World units are grid cells: (x, y) is the top-left corner of cell (x, y) and
 * every wall is drawn along a grid line. The heavy geometry (floor runs, merged
 * wall segments) is built once per dungeon, so panning and zooming stay cheap
 * even for 99-room dungeons.
 */
(function () {
  const DM = (globalThis.DM = globalThis.DM || {});
  const { DX, DY } = DM.DIRS;

  // the colours come from a theme (see palette.js), which the page can change with setTheme()

  const MIN_SCALE = 0.5;
  const MAX_SCALE = 80;
  const CLICK_SLOP = 4; // px a pointer may travel and still count as a click (not a drag) in edit mode
  const MAX_STROKE = 5000; // squares one hallway stroke may cover
  const EDIT_TOOLS = ['door', 'draw', 'stairs', 'room', 'treasure', 'secret', 'encounter', 'none']; // ('none': Edit mode with no tool picked, where a drag pans and a click does nothing)
  const SPOT_TOOLS = ['treasure', 'secret']; // both work on the spots of treasure.js; they differ in what a click on an empty square places
  const DRAG_TOOLS = ['draw', 'room']; // a drag with these does something, so panning takes Space (or the middle button)

  // fills in the squares between two the pointer reported, for a hallway stroke (in edit.js)
  const walkCells = DM.walkCells;

  /** The crossed swords beside the number of a room with an encounter: half their width, as a part of the number's size. */
  const SWORDS_SIZE = 0.36;
  /** One of the two swords, as lines in a box from -1 to 1: blade and grip, then the guard. The other is its mirror image. The legend's picture (index.html) has the same lines. */
  const SWORD_LINES = [[-0.82, -0.9, 0.72, 0.9], [0.1, 0.7, 0.76, 0.16]];

  /** Size multiplier for entrance arrows: they never shrink below ~11 px per cell-unit. */
  function entranceUnit(scale) {
    return Math.max(1, 11 / scale);
  }

  /** World position (cells) where the "E1" label of an entrance is drawn. */
  function entranceLabelPos(e, u) {
    return {
      x: e.x + 0.5 + DX[e.d] * (0.5 + 3.3 * u),
      y: e.y + 0.5 + DY[e.d] * (0.5 + 3.3 * u),
    };
  }

  class DungeonRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.dungeon = null;
      this.model = null;
      this.view = { scale: 10, tx: 0, ty: 0 };
      // labelPosition: 'inside' puts each room's number on the room, 'outside' just beyond one of its walls
      this.options = { showGrid: true, showLabels: true, labelPosition: 'inside', hatching: false, caveWalls: false };
      this.theme = DM.themeFrom(DM.defaultColors()); // what each thing is drawn in
      this._fitted = false; // is the view still the one fit() chose (not panned or zoomed since)?
      this.dpr = 1;
      this._drag = null;
      this._raf = 0;
      // edit mode, with a tool: 'door' (a click on a door between rooms changes it to its next state, see
      // DM.DOOR_STYLES), 'draw' (drag to draw a hallway, right-click a stretch of hallway to delete it)
      this.editMode = false;
      this.editTool = 'door';
      this.onDoorChange = null; // called with { opening, from, to } after a click changed a door (a door taken out has to: null and removed: true)
      this.onLayoutChange = null; // called with { kind: 'draw'|'erase' (a stretch deleted), dx, dy, ... } after the hallways changed
      this._hover = null; // the door under the pointer (door tool; one of model.edits)
      this._hoverWall = null; // else the wall segment under it: { x, y, d, plan } (door tool), plan as DM.planDoor gives it
      this._hoverCell = null; // the square under the pointer (draw tool)
      this._hoverStretch = null; // the stretch of hallway a right click would delete (draw tool)
      this._stroke = null; // a hallway being drawn: { cells: [[x, y], ...], plan }
      this.onRoomChange = null; // called with { kind: 'add'|'move'|'expand'|'delete', dx, dy, ... } after a room was drawn, moved, expanded or deleted
      this._roomDrag = null; // a room being drawn (room tool): { a: [x, y], b: [x, y], plan }
      this._moveDrag = null; // a room being moved (room tool): { id, from: [x, y], to: [x, y], plan }
      this.confirmJoin = null; // asked before joining rooms deletes something: ({ plan, losses }) => a promise of true to go ahead
      this._growDrag = null; // a room being expanded (room tool, Shift held): { a: [x, y], b: [x, y], id (null until the drag reaches a room), fixed, plan }
      this._hoverRoom = null; // the room under the pointer (room tool)
      this._space = false; // Space is held: dragging pans even while drawing
      this.onTreasure = null; // called with { kind: 'click'|'remove', cell } or { kind: 'move', cell, to } (treasure tool)
      this.onEncounter = null; // called with { kind: 'click'|'remove', room } (encounter tool)
      this.selectedTreasure = null; // the treasure spot whose settings are open in the column: it has a ring round it
      this._spotDrag = null; // a treasure spot being moved (treasure tool): { from: [x, y], to: [x, y], sx, sy, moved }
      this._inside = false; // is the pointer over the map?

      this._bindEvents();
      this.resize();
    }

    // ---- public API ---------------------------------------------------------

    /**
     * Show a dungeon, fitted in the view. With keepView the view stays as it is instead: for another floor of the same
     * dungeon, so that a square stays in the same place on screen from one level to the next (stairs line up).
     */
    setDungeon(dungeon, { keepView = false } = {}) {
      this.dungeon = dungeon;
      this.model = dungeon ? this._buildModel(dungeon) : null;
      this._clearHover();
      if (keepView && dungeon) {
        // another floor of the same dungeon: at the same scale, so stairs keep their size; while the view is still the
        // fitted one, the floor is centred, else the view stays put (a square stays in the same place on screen)
        if (this._fitted) this._centre();
        else this.requestDraw();
      } else this.fit();
    }

    /** Turn edit mode on or off. What a click or a drag does while it is on depends on the tool (setEditTool). */
    setEditMode(on) {
      this.editMode = !!on;
      this._stroke = null;
      this._clearHover();
      this.canvas.classList.toggle('editing', this.editMode);
      this.requestDraw();
    }

    /**
     * The tool of edit mode: 'door' (the first one), 'draw' (hallways: drag to draw, right-click to delete a stretch) or 'stairs' (stairs between levels), and for rooms 'room' (drag over empty
     * squares to draw a rectangle, drag a room to move it, Shift-drag to expand a room; a right click, or a long press on a touch screen, deletes the room under it).
     */
    setEditTool(tool) {
      this.editTool = EDIT_TOOLS.includes(tool) ? tool : 'door';
      this._stroke = null;
      this._roomDrag = null;
      this._moveDrag = null;
      this._growDrag = null;
      this._spotDrag = null;
      this._hoverShift = false;
      this._clearHover();
      this.requestDraw();
    }

    _clearHover() {
      this._hover = null;
      this._hoverWall = null;
      this._hoverCell = null;
      this._hoverStretch = null;
      this._hoverStair = null;
      this._hoverRoom = null;
      this._cursor();
    }

    /** The shape of the pointer: a hand over what a click would change, a cross for drawing. */
    _cursor() {
      const cl = this.canvas.classList;
      const tool = this.editMode ? this.editTool : '';
      cl.toggle('over-door', tool === 'door' && (!!this._hover || !!(this._hoverWall && (this._hoverWall.plan.ok || this._hoverWall.plan.entrance))));
      cl.toggle('tool-draw', (tool === 'draw' || (tool === 'room' && !this._hoverRoom)) && !this._space);
      cl.toggle('over-hall', (tool === 'stairs' && !!this._hoverStair && this._hoverStair.can) || (SPOT_TOOLS.includes(tool) && !!this._hoverCell && this._treasureTip(this._hoverCell).can) || (tool === 'room' && !!this._hoverRoom && !this._space) || (tool === 'encounter' && !!this._hoverRoom));
    }

    /**
     * Show the dungeon again after it was changed from outside (the view stays where it is).
     * A door changing leaves the floors and room numbers where they were, so only the walls and doors
     * are worked out again; with `moved` the squares changed too (hallways were drawn or deleted).
     */
    refreshModel({ moved = false } = {}) {
      if (!this.dungeon || !this.model) return;
      const outside = moved ? null : this.model.outside;
      const hatching = moved ? null : this.model.hatching;
      const hovered = this._hover && this._hover.opening;
      this.model = this._buildModel(this.dungeon);
      if (outside) this.model.outside = outside;
      if (hatching) this.model.hatching = hatching;
      this._hover = (hovered && this.model.edits.find((t) => t.opening === hovered)) || null;
      this.requestDraw();
    }

    /** Show the dungeon again after one of its openings was changed. */
    refreshDoors() {
      this.refreshModel();
    }

    /** How many openings between rooms (and hallways) are in each state: { door, locked, secret, open }. */
    doorCounts() {
      const counts = { door: 0, locked: 0, secret: 0, open: 0 };
      if (this.model) for (const t of this.model.edits) counts[DM.DOOR_STYLES.includes(t.opening.style) ? t.opening.style : 'open']++;
      return counts;
    }

    setOption(name, value) {
      this.options[name] = value;
      // numbers outside the rooms, and hatching, can stick out past the map, so a view that was fitted is fitted again
      if ((name === 'labelPosition' || name === 'showLabels' || name === 'hatching') && this._fitted) this.fit();
      else this.requestDraw();
    }

    /** Draw in these colours (a theme from DM.themeFrom); the view stays where it is. */
    setTheme(theme) {
      this.theme = theme;
      this.requestDraw();
    }

    /** Zoom/pan so the whole dungeon is visible. */
    fit() {
      const d = this.dungeon;
      const cw = this.canvas.clientWidth;
      const ch = this.canvas.clientHeight;
      if (!d || cw === 0 || ch === 0) {
        this.requestDraw();
        return;
      }
      // Entrance arrows and labels stick out past the outer walls, and are drawn
      // larger (in cells) the further out we zoom, so the bounds depend on the
      // scale. A few fixed-point iterations settle on a scale where it all fits.
      const margin = 30; // px of breathing room on every side
      let scale = 1;
      let bounds = null;
      for (let i = 0; i < 6; i++) {
        bounds = this._bounds(scale);
        scale = Math.min(
          (cw - margin * 2) / (bounds.x1 - bounds.x0),
          (ch - margin * 2) / (bounds.y1 - bounds.y0),
          48
        );
      }
      this.view.scale = Math.max(MIN_SCALE, scale);
      this._centre();
    }

    /**
     * Centre what is drawn of the dungeon on show at the scale it has: its rooms and hallways, not the whole box (a floor
     * of a dungeon of several levels can lie in one corner of the box the floors share), in the part of the canvas no
     * panel covers.
     */
    _centre() {
      const cw = this.canvas.clientWidth;
      const ch = this.canvas.clientHeight;
      // the canvas may have changed size without resize() having heard yet (columns closing as the page loads): take the new
      // size in now, or resize() would later move a view that is already centred for it
      if (!this._size || this._size.w !== cw || this._size.h !== ch) this.resize();
      const s = this.view.scale;
      const b = this._contentBounds(s);
      this.view.tx = cw / 2 - ((b.x0 + b.x1) / 2) * s;
      this.view.ty = ch / 2 - ((b.y0 + b.y1) / 2) * s;
      this._fitted = true;
      this.requestDraw();
    }

    /** As _bounds, but round the squares of the rooms and hallways rather than the whole box (when there are any). */
    _contentBounds(scale) {
      const d = this.dungeon;
      const box = this._bounds(scale);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const list of [d.rooms || [], d.halls || []]) {
        for (const r of list) {
          for (const [x, y] of r.cells || []) {
            if (x < x0) x0 = x;
            if (y < y0) y0 = y;
            if (x + 1 > x1) x1 = x + 1;
            if (y + 1 > y1) y1 = y + 1;
          }
        }
      }
      if (x0 > x1) return box;
      // what sticks out past the squares (entrance arrows, numbers outside the rooms, the square numbers) still counts
      return this._bounds(scale, { from: { x0, y0, x1, y1 } });
    }

    /**
     * The area, in cells, that has to be in view at this scale (px per cell): the dungeon plus
     * what sticks out past it (entrance arrows and labels, room numbers placed outside).
     */
    _bounds(scale, { from = null } = {}) {
      const d = this.dungeon;
      const u = entranceUnit(scale);
      // room numbers placed outside the rooms may lie beyond the edge of the map
      const labelBoxes = this.options.labelPosition === 'outside' && this.options.showLabels ? this._outsideLabels() : [];
      const bounds = from ? { ...from } : { x0: 0, y0: 0, x1: d.width, y1: d.height };
      labelBoxes.forEach((o, i) => {
        if (!o) return;
        bounds.x0 = Math.min(bounds.x0, o.x - o.w / 2);
        bounds.y0 = Math.min(bounds.y0, o.y - o.h / 2);
        bounds.x1 = Math.max(bounds.x1, o.x + o.w / 2);
        bounds.y1 = Math.max(bounds.y1, o.y + o.h / 2);
        const l = this.model.labels[i];
        if (!l.room.encounter) return;
        const at = this._swordsPlace(l, o); // (they lie beside the number, no higher or lower)
        bounds.x0 = Math.min(bounds.x0, at.x - at.r);
        bounds.x1 = Math.max(bounds.x1, at.x + at.r);
      });
      if (this.options.hatching) {
        bounds.x0 -= DM.HATCH_MARGIN;
        bounds.y0 -= DM.HATCH_MARGIN;
        bounds.x1 += DM.HATCH_MARGIN;
        bounds.y1 += DM.HATCH_MARGIN;
      }
      if (this.options.showCoordinates && !from) {
        // a strip along the top and left edges for the square numbers
        const ui = Math.max(1, scale / 24);
        bounds.x0 = Math.min(bounds.x0, -(34 * ui) / scale);
        bounds.y0 = Math.min(bounds.y0, -(22 * ui) / scale);
      }
      for (const e of d.entrances) {
        if (e.kind === 'stairs') continue; // inside the dungeon: no arrow sticking out
        const { x, y } = entranceLabelPos(e, u);
        bounds.x0 = Math.min(bounds.x0, x);
        bounds.y0 = Math.min(bounds.y0, y);
        bounds.x1 = Math.max(bounds.x1, x);
        bounds.y1 = Math.max(bounds.y1, y);
      }
      return bounds;
    }

    /** Where each room's number goes when it is placed outside its room (cached per dungeon). */
    _outsideLabels() {
      const model = this.model;
      if (!model.outside) {
        const ctx = this.ctx;
        const measure = (text, size) => {
          ctx.font = "600 100px Georgia, 'Times New Roman', serif"; // the font the numbers are drawn in
          return (ctx.measureText(text).width / 100) * size;
        };
        model.outside = DM.placeOutsideLabels(this.dungeon, measure);
      }
      return model.outside;
    }

    /** The strokes of the hatched edges as paths, a block of squares each, so only the blocks in view are drawn (cached per model). */
    _hatching() {
      const model = this.model;
      if (!model.hatching) {
        const BLOCK = 16;
        const blocks = new Map();
        for (const [x0, y0, x1, y1] of DM.hatchStrokes(this.dungeon)) {
          const bx = Math.floor(x0 / BLOCK);
          const by = Math.floor(y0 / BLOCK);
          const key = `${bx},${by}`;
          if (!blocks.has(key)) blocks.set(key, { x0: bx * BLOCK - 1, y0: by * BLOCK - 1, x1: (bx + 1) * BLOCK + 1, y1: (by + 1) * BLOCK + 1, path: new Path2D() });
          const { path } = blocks.get(key);
          path.moveTo(x0, y0);
          path.lineTo(x1, y1);
        }
        model.hatching = [...blocks.values()];
      }
      return model.hatching;
    }

    /** The walls and floors with cave walls (see src/cave.js), as the model has them for straight ones (cached per model). */
    _caveShape() {
      const model = this.model;
      if (!model.cave) {
        // the walls stay true at every opening (secret doors too: their S is on the wall) and round stairs
        const still = [];
        for (const o of [...model.edits, ...model.doors.filter((door) => door.entrance)]) {
          const cells = [o];
          const leaf = o.opening && DM.doubleLeaf(o.opening);
          if (leaf) cells.push(leaf);
          for (const { x, y } of cells) {
            const x0 = o.d === 1 ? x + 1 : x;
            const y0 = o.d === 2 ? y + 1 : y;
            still.push([x0, y0, x0 + (DX[o.d] === 0 ? 1 : 0), y0 + (DY[o.d] === 0 ? 1 : 0)]);
          }
        }
        for (const st of model.stairs) still.push([st.x, st.y, st.x + 1, st.y + 1]);
        const { walls, rooms, halls } = DM.caveOutline({ ...model.grid, still });
        const add = (path, line, closed) => {
          line.forEach(([x, y], i) => (i === 0 ? path.moveTo(x, y) : path.lineTo(x, y)));
          if (closed) path.closePath();
        };
        const cave = { wallPath: new Path2D(), roomFloor: new Path2D(), hallFloor: new Path2D(), allFloor: new Path2D() };
        for (const line of walls) add(cave.wallPath, line, false);
        for (const loop of rooms) for (const path of [cave.roomFloor, cave.allFloor]) add(path, loop, true);
        for (const loop of halls) for (const path of [cave.hallFloor, cave.allFloor]) add(path, loop, true);
        model.cave = cave;
      }
      return model.cave;
    }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      const w = this.canvas.clientWidth;
      const h = this.canvas.clientHeight;
      // keep whatever is at the centre of the view at the centre when the canvas grows or shrinks
      // (for instance when a column beside it is collapsed), instead of pinning the top-left corner
      if (this._size && this._size.w > 0 && this._size.h > 0 && w > 0 && h > 0) {
        this.view.tx += (w - this._size.w) / 2;
        this.view.ty += (h - this._size.h) / 2;
      }
      this._size = { w, h };
      this.dpr = dpr;
      this.canvas.width = Math.max(1, Math.round(w * dpr));
      this.canvas.height = Math.max(1, Math.round(h * dpr));
      this.requestDraw();
    }

    /**
     * The canvas changed size on the page. Giving it its new size wipes it, so the map is drawn again at once, before the
     * browser paints: left for the next frame, the map would flash at every step while a column slides open or closed.
     */
    _resized() {
      this.resize();
      cancelAnimationFrame(this._raf);
      this._raf = 0;
      this.draw();
    }

    requestDraw() {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => {
        this._raf = 0;
        this.draw();
      });
    }

    // ---- interaction --------------------------------------------------------

    _bindEvents() {
      const c = this.canvas;
      c.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          const rect = c.getBoundingClientRect();
          const factor = Math.exp(-e.deltaY * 0.0015);
          this._zoomAt(e.clientX - rect.left, e.clientY - rect.top, factor);
        },
        { passive: false }
      );
      c.addEventListener('pointerdown', (e) => {
        c.setPointerCapture(e.pointerId);
        // with the room, door and draw tools the right button deletes (below, in contextmenu): it neither draws, pans nor clicks
        if (this.editMode && (this.editTool === 'room' || this.editTool === 'door' || this.editTool === 'draw' || this.editTool === 'encounter' || SPOT_TOOLS.includes(this.editTool)) && e.button === 2) return;
        // with the draw tool a drag draws a hallway; the middle button, or Space held, pans as usual
        if (this.editMode && this.editTool === 'draw' && e.button === 0 && !this._space) {
          this._stroke = { cells: [this._cellAt(e)], plan: null };
          this._planStroke();
          this.requestDraw();
          return;
        }
        // with the room tool a drag that starts on a room carries it, and a drag that starts on empty ground draws a rectangle
        if (this.editMode && this.editTool === 'room' && e.button === 0 && !this._space) {
          const cell = this._cellAt(e);
          const room = this.dungeon && DM.roomAt(this.dungeon, cell[0], cell[1]);
          // Shift: the rectangle dragged is added to the room it starts in or reaches, and joins the rooms it covers
          if (e.shiftKey) this._growDrag = { a: cell, b: cell, id: room ? room.id : null, fixed: !!room, plan: null };
          else if (room) this._moveDrag = { id: room.id, from: cell, to: cell, plan: null };
          else this._roomDrag = { a: cell, b: cell, plan: DM.planRoom(this.dungeon, cell, cell) };
          this.requestDraw();
          return;
        }
        // with the treasure tool a drag that starts on a spot moves it (any other drag pans)
        if (this.editMode && SPOT_TOOLS.includes(this.editTool) && e.button === 0) {
          const cell = this._cellAt(e);
          if (this.dungeon && DM.treasureAt(this.dungeon, cell[0], cell[1])) {
            this._spotDrag = { from: cell, to: cell, sx: e.clientX, sy: e.clientY, moved: false };
            return;
          }
        }
        this._drag = { x: e.clientX, y: e.clientY, tx: this.view.tx, ty: this.view.ty, moved: false };
        c.classList.add('dragging');
      });
      c.addEventListener('pointermove', (e) => {
        if (this._stroke) {
          this._extendStroke(e);
          return;
        }
        if (this._roomDrag || this._moveDrag || this._growDrag) {
          this._dragRoom(e);
          return;
        }
        if (this._spotDrag) {
          const drag = this._spotDrag;
          if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < CLICK_SLOP) return;
          drag.moved = true;
          drag.to = this._cellAt(e);
          this._hoverCell = drag.to;
          this.requestDraw();
          return;
        }
        if (!this._drag) {
          if (this.editMode) this._hoverAt(e);
          return;
        }
        const drag = this._drag;
        // in edit mode a click that wobbles a little is still a click, so the map does not slide under it
        if (this.editMode && !drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < CLICK_SLOP) return;
        drag.moved = true;
        this._fitted = false;
        this.view.tx = drag.tx + (e.clientX - drag.x);
        this.view.ty = drag.ty + (e.clientY - drag.y);
        this.requestDraw();
      });
      const end = () => {
        this._drag = null;
        c.classList.remove('dragging');
      };
      c.addEventListener('pointerup', (e) => {
        if (this._stroke) {
          this._finishStroke();
          return;
        }
        if (this._roomDrag || this._moveDrag || this._growDrag) {
          this._finishRoomDrag(e);
          return;
        }
        if (this._spotDrag) {
          const { from, to } = this._spotDrag;
          this._spotDrag = null;
          const moved = from[0] !== to[0] || from[1] !== to[1];
          if (this.onTreasure) this.onTreasure(moved ? { kind: 'move', cell: from, to } : { kind: 'click', cell: from });
          this.requestDraw();
          return;
        }
        const drag = this._drag;
        end();
        if (this.editMode && drag && !drag.moved) this._clickAt(e);
      });
      c.addEventListener('pointercancel', () => {
        this._stroke = null;
        this._roomDrag = null;
        this._moveDrag = null;
        this._growDrag = null;
        this._spotDrag = null;
        end();
        this.requestDraw();
      });
      // the door tool: a right click (or a long press on a touch screen) takes the door out of the doorway under it
      // (it stays an opening), the draw tool's deletes the stretch of hallway under it and the room tool's the room; no menu comes up
      c.addEventListener('contextmenu', (e) => {
        if (!this.editMode) return;
        if (this.editTool === 'door') {
          e.preventDefault();
          this._removeDoorAt(e);
          return;
        }
        if (this.editTool === 'draw') {
          e.preventDefault();
          this._stroke = null;
          this._deleteStretchAt(this._cellAt(e));
          this.requestDraw();
          return;
        }
        if (SPOT_TOOLS.includes(this.editTool)) {
          e.preventDefault();
          this._spotDrag = null; // (a long press: letting go is not a click too)
          this._drag = null;
          if (this.onTreasure) this.onTreasure({ kind: 'remove', cell: this._cellAt(e) });
          this.requestDraw();
          return;
        }
        if (this.editTool === 'encounter') {
          e.preventDefault();
          this._drag = null; // (a long press: letting go is not a click too)
          const room = this.dungeon && DM.roomAt(this.dungeon, ...this._cellAt(e));
          if (room && this.onEncounter) this.onEncounter({ kind: 'remove', room });
          this.requestDraw();
          return;
        }
        if (this.editTool !== 'room') return;
        e.preventDefault();
        this._roomDrag = null;
        this._moveDrag = null;
        this._growDrag = null;
        this._deleteRoomAt(this._cellAt(e));
        this.requestDraw();
      });
      c.addEventListener('pointerenter', () => (this._inside = true));
      c.addEventListener('pointerleave', () => {
        this._inside = false;
        this._hoverShift = false;
        if (this._hover || this._hoverWall || this._hoverCell || this._hoverStretch || this._hoverStair || this._hoverRoom) {
          this._clearHover();
          this.requestDraw();
        }
      });
      c.addEventListener('dblclick', (e) => {
        // in edit mode quick clicks are for the doors and hallways, not for fitting the map (the F key does that, and the Fit button on a touch screen)
        if (this.editMode) {
          if (this.editTool !== 'door' && this.editTool !== 'none') return;
          const rect = c.getBoundingClientRect();
          if (this.editTool === 'door' && this._doorAt(e.clientX - rect.left, e.clientY - rect.top)) return;
        }
        this.fit();
      });
      // holding Space pans, even with the draw tool; Escape drops a hallway being drawn
      window.addEventListener('keydown', (e) => this._key(e, true));
      window.addEventListener('keyup', (e) => this._key(e, false));
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(() => this._resized()).observe(c);
      } else {
        window.addEventListener('resize', () => this._resized());
      }
    }

    /** The editable door nearest a point of the canvas (px), if one is close enough to mean it. */
    _doorAt(px, py) {
      if (!this.model) return null;
      const { scale: s, tx, ty } = this.view;
      const reach = Math.max(0.6 * s, 12); // px
      let best = null;
      let bestDist = reach;
      for (const t of this.model.edits) {
        const dist = Math.hypot(t.cx * s + tx - px, t.cy * s + ty - py);
        if (dist < bestDist) {
          best = t;
          bestDist = dist;
        }
      }
      return best;
    }

    /** The square of the map (its x, y) under a pointer event; it may be outside the dungeon. */
    _cellAt(e) {
      const rect = this.canvas.getBoundingClientRect();
      const { scale: s, tx, ty } = this.view;
      return [Math.floor((e.clientX - rect.left - tx) / s), Math.floor((e.clientY - rect.top - ty) / s)];
    }

    /** Edit mode with no button down: pick out what a click (or, drawing, a press) here would act on. */
    _hoverAt(e) {
      if (this.editTool === 'door') {
        const rect = this.canvas.getBoundingClientRect();
        const hit = this._doorAt(e.clientX - rect.left, e.clientY - rect.top);
        const wall = hit ? null : this._wallAt(e);
        const same = this._hoverWall && wall && this._hoverWall.x === wall.x && this._hoverWall.y === wall.y && this._hoverWall.d === wall.d;
        if (hit === this._hover && (same || (!wall && !this._hoverWall))) return;
        this._hover = hit;
        this._hoverWall = wall;
      } else if (this.editTool === 'stairs') {
        const cell = this._cellAt(e);
        if (this._hoverCell && this._hoverCell[0] === cell[0] && this._hoverCell[1] === cell[1] && this._hoverShift === e.shiftKey) return;
        this._hoverCell = cell;
        this._hoverShift = e.shiftKey;
        this._hoverStair = this._stairPlan(cell, e.shiftKey);
      } else {
        const cell = this._cellAt(e);
        if (this._hoverCell && this._hoverCell[0] === cell[0] && this._hoverCell[1] === cell[1] && this._hoverShift === e.shiftKey) return;
        this._hoverCell = cell;
        this._hoverShift = e.shiftKey;
        this._hoverStretch = this.editTool === 'draw' ? DM.hallStretchAt(this.dungeon, cell[0], cell[1]) : null;
        this._hoverRoom = this.editTool === 'room' || this.editTool === 'encounter' ? DM.roomAt(this.dungeon, cell[0], cell[1]) : null;
      }
      this._cursor();
      this.requestDraw();
    }

    /** The wall segment under a pointer event, as { x, y, d, plan } (see DM.planDoor), or null if the pointer is not by a wall. */
    _wallAt(e) {
      if (!this.dungeon) return null;
      const rect = this.canvas.getBoundingClientRect();
      const { scale: s, tx, ty } = this.view;
      const wall = DM.wallNear(this.dungeon, (e.clientX - rect.left - tx) / s, (e.clientY - rect.top - ty) / s, Math.min(0.5, Math.max(0.3, 8 / s)));
      return wall ? { ...wall, plan: DM.planDoor(this.dungeon, wall.x, wall.y, wall.d) } : null;
    }

    /** A click in edit mode: with the door tool a click on a wall puts a door in it (an entrance if nothing is beside it), and a click on a door changes it to its next state; with the stairs tool stairs are added or removed. */
    _clickAt(e) {
      if (SPOT_TOOLS.includes(this.editTool)) {
        if (this.onTreasure) this.onTreasure({ kind: 'click', cell: this._cellAt(e) });
        return;
      }
      if (this.editTool === 'encounter') {
        const room = this.dungeon && DM.roomAt(this.dungeon, ...this._cellAt(e));
        if (room && this.onEncounter) this.onEncounter({ kind: 'click', room });
        return;
      }
      if (this.editTool === 'stairs') {
        const plan = this._stairPlan(this._cellAt(e), e.shiftKey);
        if (!plan) return;
        const [x, y] = this._cellAt(e);
        const token = this.beforeEdit ? this.beforeEdit() : null;
        const res = !plan.can ? { ok: false, reason: plan.text } : plan.kind === 'remove' ? DM.removeStair(this.dungeon, plan.stair.letter) : DM.addStair(this.dungeon, plan.upper, x, y);
        if (res.ok) {
          this._hoverStair = null;
          this.refreshModel();
          if (this.onStairChange) this.onStairChange({ kind: plan.kind, stair: res.stair, token });
        } else if (this.onNote) {
          this.onNote(res.reason.charAt(0).toUpperCase() + res.reason.slice(1));
        }
        return;
      }
      if (this.editTool !== 'door') return;
      const rect = this.canvas.getBoundingClientRect();
      const hit = this._doorAt(e.clientX - rect.left, e.clientY - rect.top);
      if (!hit) {
        // no door there: a wall gets one (the entrance doors are not changed by a click; right-click removes them)
        const wall = this._wallAt(e);
        if (!wall || wall.plan.entrance || wall.plan.opening) return;
        const token = this.beforeEdit ? this.beforeEdit() : null;
        const res = DM.addDoor(this.dungeon, wall.x, wall.y, wall.d);
        if (res.ok) this._doorsChanged(res, { added: true, kind: res.kind, opening: res.opening || null, entrance: res.entrance || null, from: null, to: 'door', token });
        else if (this.onNote) this.onNote(res.reason.charAt(0).toUpperCase() + res.reason.slice(1));
        return;
      }
      const opening = hit.opening;
      const from = opening.style;
      const token = this.beforeEdit ? this.beforeEdit() : null; // (what undo needs: the dungeon as it is before the change)
      opening.style = DM.nextDoorStyle(from);
      this._hover = hit;
      this.refreshDoors();
      if (this.onDoorChange) this.onDoorChange({ opening, from, to: opening.style, token });
    }

    /** The draw tool's right click: the stretch of hallway on square `cell` goes, with its doors. */
    _deleteStretchAt(cell) {
      if (!this.dungeon) return;
      const token = this.beforeEdit ? this.beforeEdit() : null;
      const res = DM.deleteHallStretch(this.dungeon, cell[0], cell[1]);
      if (res.ok) this._layoutChanged(res, 'erase', token);
    }

    /** A door was put in or taken out (not just changed): as with hallways the map may have moved, so the view moves the other way. */
    _doorsChanged(res, notice) {
      const dx = res.dx || 0;
      const dy = res.dy || 0;
      this.view.tx -= dx * this.view.scale;
      this.view.ty -= dy * this.view.scale;
      this._clearHover();
      this.refreshModel({ moved: true });
      if (this.onDoorChange) this.onDoorChange({ ...notice, dx, dy });
    }

    /** The door tool's right click: the door under the pointer (any kind, an archway too) is taken out, and the wall is solid there again. An entrance goes the same way. */
    _removeDoorAt(e) {
      const rect = this.canvas.getBoundingClientRect();
      const hit = this._doorAt(e.clientX - rect.left, e.clientY - rect.top);
      if (!hit) {
        const wall = this._wallAt(e);
        const entrance = wall && wall.plan.entrance;
        if (!entrance) return;
        const token = this.beforeEdit ? this.beforeEdit() : null;
        const res = DM.removeEntrance(this.dungeon, this.dungeon.entrances.indexOf(entrance));
        if (res.ok) this._doorsChanged(res, { removed: true, kind: 'entrance', entrance, from: 'door', to: null, token });
        else if (this.onNote) this.onNote(`Entrance ${entrance.label} stays: ${res.reason}`);
        return;
      }
      const opening = hit.opening;
      const from = opening.style;
      const token = this.beforeEdit ? this.beforeEdit() : null;
      const res = DM.removeOpening(this.dungeon, opening);
      if (!res.ok) return;
      this._hover = null;
      this.refreshModel();
      if (this.onDoorChange) this.onDoorChange({ opening, from, to: null, removed: true, kind: 'door', token });
    }

    /** Delete the room on square `cell` (the room tool's right click); a room that has to stay says why. */
    _deleteRoomAt(cell) {
      const room = this.dungeon && DM.roomAt(this.dungeon, cell[0], cell[1]);
      if (!room) return;
      const token = this.beforeEdit ? this.beforeEdit() : null;
      const res = DM.deleteRoom(this.dungeon, room.id);
      if (res.ok) this._roomsChanged(res, 'delete', token);
      else if (this.onNote) this.onNote(`Room ${DM.roomTag(room)} stays: ${res.reason}`);
    }

    /**
     * What a click on square `cell` would do with the stairs tool, for a floor of a dungeon of several levels: { kind: 'remove', stair }
     * where there are stairs, else { kind: 'add', upper } for stairs down (up with shift held, or down from the last level), with `can`
     * (whether it would work) and `text` (what to tell the user). Null away from the rooms.
     */
    _stairPlan(cell, shift) {
      const d = this.dungeon;
      if (!d || !d._model) return null;
      const [x, y] = cell;
      if (!d.rooms.some((r) => r.cells.some(([cx, cy]) => cx === x && cy === y))) return null;
      const level = d.level;
      const have = DM.stairAt(d, level, x, y);
      if (have) {
        const only = d._model.stairs.filter((st) => st.upper === have.upper).length === 1;
        if (only) return { kind: 'remove', stair: have, can: false, text: `These are the only stairs between level ${have.upper} and level ${have.lower}: add others first` };
        return { kind: 'remove', stair: have, can: true, text: `Click to remove stairs ${have.letter}` };
      }
      const n = d._model.levels;
      const up = level === n || (shift && level > 1);
      const upper = up ? level - 1 : level;
      const p = DM.stairProblem(d, upper, x, y);
      if (!p.ok) return { kind: 'add', upper, can: false, text: p.reason };
      return { kind: 'add', upper, can: true, text: `Click to add stairs ${up ? 'up to' : 'down to'} level ${up ? level - 1 : level + 1}` };
    }

    /** The level the stairs tool would join to the one on show: the one below, or the one above with Shift held or on the last level. Null for a single level. */
    _otherLevel() {
      const d = this.dungeon;
      if (!d || !d._model) return null;
      return d.level === d._model.levels || (this._hoverShift && d.level > 1) ? d.level - 1 : d.level + 1;
    }

    /** The stairs tool: a faint copy of the level the stairs would lead to, over the floors of this one, as stairs need a room square on both. */
    _drawOtherLevel(s) {
      const level = this._otherLevel();
      if (level === null) return;
      // (kept with the model of the level on show, which is built again whenever the dungeon changes)
      const kept = this.model.others || (this.model.others = {});
      const other = kept[level] || (kept[level] = this._buildModel(DM.floorView(this.dungeon._model, level)));
      const ctx = this.ctx;
      ctx.save();
      ctx.fillStyle = this.theme.arrow;
      ctx.strokeStyle = this.theme.arrow;
      ctx.globalAlpha = 0.12;
      ctx.fill(other.roomFloor);
      ctx.globalAlpha = 0.05; // (stairs cannot go in a hallway)
      ctx.fill(other.hallFloor);
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = Math.min(Math.max(s * 0.07, 1), 3) / s;
      ctx.lineCap = 'square';
      ctx.stroke(other.wallPath);
      ctx.restore();
    }

    /** What the treasure tool says over square `cell`: { can (would a click do something?), text ('' away from the rooms) }. */
    _treasureTip(cell) {
      const d = this.dungeon;
      if (!d) return { can: false, text: '' };
      const [x, y] = cell;
      if (this._spotDrag) {
        const [fx, fy] = this._spotDrag.from;
        const why = x === fx && y === fy ? '' : DM.treasureProblem(d, x, y);
        return { can: !why, text: why || 'Let go to put it here' };
      }
      const at = DM.treasureAt(d, x, y);
      if (at) return { can: true, text: DM.treasureLine(at.spot) };
      if (!DM.roomAt(d, x, y)) return { can: false, text: '' };
      const why = DM.treasureProblem(d, x, y);
      return { can: !why, text: why || (this.editTool === 'secret' ? 'Click to place a secret' : 'Click to place treasure') };
    }

    // ---- drawing and moving rooms -------------------------------------------

    /** The pointer moved with the room tool down: the rectangle, or the room being carried, follows it. */
    _dragRoom(e) {
      const cell = this._cellAt(e);
      if (this._growDrag) {
        this._extendGrow(cell);
        return;
      }
      if (this._roomDrag) {
        const drag = this._roomDrag;
        if (cell[0] === drag.b[0] && cell[1] === drag.b[1]) return;
        drag.b = cell;
        drag.plan = DM.planRoom(this.dungeon, drag.a, cell);
      } else {
        const drag = this._moveDrag;
        if (cell[0] === drag.to[0] && cell[1] === drag.to[1]) return;
        drag.to = cell;
        drag.plan = DM.planMoveRoom(this.dungeon, drag.id, cell[0] - drag.from[0], cell[1] - drag.from[1]);
      }
      this.requestDraw();
    }

    /** The pointer moved to square `cell` with Shift-drag down: the rectangle follows it, and the room it goes to is worked out. */
    _extendGrow(cell) {
      const drag = this._growDrag;
      if (cell[0] === drag.b[0] && cell[1] === drag.b[1]) return;
      drag.b = cell;
      if (!drag.fixed) {
        // started outside: the room is any the rectangle reaches (if it reaches more, they are joined)
        const within = ([x, y]) => x >= Math.min(drag.a[0], cell[0]) && x <= Math.max(drag.a[0], cell[0]) && y >= Math.min(drag.a[1], cell[1]) && y <= Math.max(drag.a[1], cell[1]);
        const room = this.dungeon.rooms.find((r) => r.cells.some(within));
        drag.id = room ? room.id : null;
      }
      drag.plan = drag.id === null ? null : DM.planExpandRoom(this.dungeon, drag.id, drag.a, cell);
      this.requestDraw();
    }

    /** The button went up: the room is drawn or moved if the plan works, and otherwise the page is told why not. */
    _finishRoomDrag(e) {
      const { _roomDrag: draw, _moveDrag: move, _growDrag: grow } = this;
      this._growDrag = null;
      this._roomDrag = null;
      this._moveDrag = null;
      this._growDrag = null;
      const note = (reason) => this.onNote && this.onNote(reason.charAt(0).toUpperCase() + reason.slice(1));
      if (grow) {
        const click = grow.a[0] === grow.b[0] && grow.a[1] === grow.b[1];
        if (click || (grow.plan && grow.plan.same)) {
          this.requestDraw();
          return;
        }
        if (grow.id === null) {
          this.requestDraw();
          note('to expand a room, the drag has to start in it or reach it.');
          return;
        }
        const dungeon = this.dungeon;
        const expand = () => {
          const token = this.beforeEdit ? this.beforeEdit() : null;
          const res = DM.expandRoom(dungeon, grow.id, grow.a, grow.b);
          if (res.ok) this._roomsChanged(res, 'expand', token);
          else {
            this.requestDraw();
            note(res.reason);
          }
        };
        const losses = grow.plan ? DM.joinLosses(grow.plan) : [];
        if (losses.length === 0 || !this.confirmJoin) {
          expand();
          return;
        }
        this.requestDraw();
        this.confirmJoin({ plan: grow.plan, losses }).then((go) => {
          if (go && this.dungeon === dungeon) expand();
        });
      } else if (draw) {
        // a click is not a room (a single square is too easy to make by accident): it takes a drag over at least two squares
        if (draw.a[0] === draw.b[0] && draw.a[1] === draw.b[1]) {
          this.requestDraw();
          return;
        }
        const token = this.beforeEdit ? this.beforeEdit() : null;
        const res = DM.addRoom(this.dungeon, draw.a, draw.b);
        if (res.ok) this._roomsChanged(res, 'add', token);
        else {
          this.requestDraw();
          note(res.reason);
        }
      } else if (move) {
        const mx = move.to[0] - move.from[0];
        const my = move.to[1] - move.from[1];
        if (mx === 0 && my === 0) {
          this.requestDraw();
          return;
        }
        const token = this.beforeEdit ? this.beforeEdit() : null;
        const res = DM.moveRoom(this.dungeon, move.id, mx, my);
        if (res.ok) this._roomsChanged(res, 'move', token);
        else {
          this.requestDraw();
          note(res.reason);
        }
      }
    }

    /** A room was drawn, moved or deleted: as with hallways the map may have moved, so the view moves the other way. */
    _roomsChanged(res, kind, token = null) {
      this.view.tx -= res.dx * this.view.scale;
      this.view.ty -= res.dy * this.view.scale;
      this._clearHover();
      this.refreshModel({ moved: true });
      if (this.onRoomChange) this.onRoomChange({ kind, ...res, token });
    }

    // ---- drawing hallways ---------------------------------------------------

    _planStroke() {
      this._stroke.plan = DM.planHallway(this.dungeon, this._stroke.cells);
    }

    /** The pointer moved with the draw tool down: the stroke takes in every square it crossed. */
    _extendStroke(e) {
      const cells = this._stroke.cells;
      const cell = this._cellAt(e);
      const last = cells[cells.length - 1];
      if ((cell[0] === last[0] && cell[1] === last[1]) || cells.length >= MAX_STROKE) return;
      for (const c of walkCells(last, cell)) cells.push(c);
      this._planStroke();
      this.requestDraw();
    }

    _finishStroke() {
      const { cells } = this._stroke;
      this._stroke = null;
      const token = this.beforeEdit ? this.beforeEdit() : null;
      const res = DM.addHallway(this.dungeon, cells);
      if (res.ok) this._layoutChanged(res, 'draw', token);
      else this.requestDraw();
    }

    /**
     * Hallways were drawn or deleted. The map grows and shrinks to fit them, which can move every square
     * (its top left is always 0, 0), so the view moves the other way and the picture stays where it was.
     */
    _layoutChanged(res, kind, token = null) {
      this.view.tx -= res.dx * this.view.scale;
      this.view.ty -= res.dy * this.view.scale;
      this._clearHover();
      this.refreshModel({ moved: true });
      if (this.onLayoutChange) this.onLayoutChange({ kind, ...res, token });
    }

    _key(e, down) {
      if (e.key === 'Shift' && this.editMode && this.editTool === 'room' && this._hoverRoom && this._hoverShift !== down) {
        // (the tag over a room says what a drag would do, which Shift changes)
        this._hoverShift = down;
        this.requestDraw();
        return;
      }
      if (e.key === 'Shift' && this.editMode && this.editTool === 'stairs' && (this._inside || !down) && !!this._hoverShift !== down) {
        // (Shift turns the stairs the other way: the faint level and the tag follow)
        this._hoverShift = down;
        if (this._hoverCell) this._hoverStair = this._stairPlan(this._hoverCell, down);
        this._cursor();
        this.requestDraw();
        return;
      }
      if (e.code === 'Escape' && down && (this._stroke || this._roomDrag || this._moveDrag || this._growDrag || this._spotDrag)) {
        this._spotDrag = null;
        this._stroke = null;
        this._roomDrag = null;
        this._moveDrag = null;
        this._growDrag = null;
        this.requestDraw();
        if (e.preventDefault) e.preventDefault(); // (this press is used up: app.js does no more with it)
        return;
      }
      if (e.code !== 'Space') return;
      if (!down) {
        // (the button that was pressed before Space must not be pressed again as Space goes up)
        if (this._space) {
          this._space = false;
          this._cursor();
          if (e.preventDefault) e.preventDefault();
        }
        return;
      }
      const tag = e.target && e.target.tagName;
      if (!this.editMode || !DRAG_TOOLS.includes(this.editTool) || !this._inside || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.preventDefault) e.preventDefault();
      if (!this._space) {
        this._space = true;
        this._cursor();
      }
    }

    zoomBy(factor) {
      this._zoomAt(this.canvas.clientWidth / 2, this.canvas.clientHeight / 2, factor);
    }

    _zoomAt(px, py, factor) {
      const v = this.view;
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
      const k = next / v.scale;
      this._fitted = false;
      v.tx = px - (px - v.tx) * k;
      v.ty = py - (py - v.ty) * k;
      v.scale = next;
      this.requestDraw();
    }

    // ---- geometry model -----------------------------------------------------

    _buildModel(d) {
      const w = d.width;
      const h = d.height;
      // region per cell: room.id+1, or -(hall.id+1), or 0
      const region = new Int32Array(w * h);
      for (const r of d.rooms) for (const [x, y] of r.cells) region[y * w + x] = r.id + 1;
      for (const hl of d.halls) for (const [x, y] of hl.cells) region[y * w + x] = -(hl.id + 1);

      // edge indices: horizontal edge (x, y) lies on the line y between x and x+1
      const hIndex = (x, y) => y * w + x;
      const vIndex = (x, y) => y * (w + 1) + x;
      const edgeOf = (x, y, dir) => {
        if (dir === 0) return { h: true, i: hIndex(x, y) };
        if (dir === 2) return { h: true, i: hIndex(x, y + 1) };
        if (dir === 3) return { h: false, i: vIndex(x, y) };
        return { h: false, i: vIndex(x + 1, y) };
      };

      const open = { h: new Uint8Array((h + 1) * w), v: new Uint8Array(h * (w + 1)) };
      const doors = []; // drawn as a door: plain, locked, or an entrance
      const secrets = []; // drawn as an S on a solid wall
      const edits = []; // every opening Edit mode can change (the entrances are not among them)
      const markOpen = (o) => {
        const e = edgeOf(o.x, o.y, o.d);
        (e.h ? open.h : open.v)[e.i] = 1;
        return e;
      };
      for (const c of d.connections) {
        for (const o of c.openings) {
          // the middle of the edge the opening is on
          const at = { x: o.x, y: o.y, d: o.d, cx: o.x + 0.5 + DX[o.d] * 0.5, cy: o.y + 0.5 + DY[o.d] * 0.5 };
          // a double door is two doors side by side: its middle is where the two meet
          const leaf = DM.doubleLeaf(o);
          if (leaf) {
            at.double = o.double;
            at.cx += (leaf.x - o.x) / 2;
            at.cy += (leaf.y - o.y) / 2;
          }
          // a secret door looks like a wall; every other state leaves a gap in it (with or without a door in the gap)
          if (o.style === 'secret') secrets.push(at);
          else {
            markOpen(o);
            if (leaf) markOpen({ x: leaf.x, y: leaf.y, d: o.d });
          }
          if (o.style === 'door' || o.style === 'locked') doors.push({ ...at, entrance: false, locked: o.style === 'locked' });
          edits.push({ ...at, opening: o });
        }
      }
      const stairs = [];
      for (const e of d.entrances) {
        if (e.kind === 'stairs') {
          // a marker on the floor, not an opening in a wall
          stairs.push({ x: e.x, y: e.y, d: e.d, label: e.label });
          continue;
        }
        markOpen(e);
        doors.push({ x: e.x, y: e.y, d: e.d, entrance: true });
      }
      // the stairs to the floor above or below (a dungeon of several levels), named by their letters: a down arrow or an up arrow
      for (const st of d.stairs || []) stairs.push({ x: st.x, y: st.y, d: 0, label: `${st.dir === 'down' ? '\u2193' : '\u2191'}${st.letter}`, level: true });

      // wall edges: any floor edge whose other side is a different region, unless it is open
      const wall = { h: new Uint8Array((h + 1) * w), v: new Uint8Array(h * (w + 1)) };
      const regionAt = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : region[y * w + x]);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const r = region[y * w + x];
          if (r === 0) continue;
          for (let dir = 0; dir < 4; dir++) {
            if (regionAt(x + DX[dir], y + DY[dir]) === r) continue;
            const e = edgeOf(x, y, dir);
            if ((e.h ? open.h : open.v)[e.i]) continue;
            (e.h ? wall.h : wall.v)[e.i] = 1;
          }
        }
      }

      // merge collinear wall edges into long segments
      const wallPath = new Path2D();
      for (let y = 0; y <= h; y++) {
        for (let x = 0; x < w; ) {
          if (!wall.h[hIndex(x, y)]) {
            x++;
            continue;
          }
          let x1 = x;
          while (x1 < w && wall.h[hIndex(x1, y)]) x1++;
          wallPath.moveTo(x, y);
          wallPath.lineTo(x1, y);
          x = x1;
        }
      }
      for (let x = 0; x <= w; x++) {
        for (let y = 0; y < h; ) {
          if (!wall.v[vIndex(x, y)]) {
            y++;
            continue;
          }
          let y1 = y;
          while (y1 < h && wall.v[vIndex(x, y1)]) y1++;
          wallPath.moveTo(x, y);
          wallPath.lineTo(x, y1);
          y = y1;
        }
      }

      // floor as horizontal runs (rooms and hallways get different tints)
      const roomFloor = new Path2D();
      const hallFloor = new Path2D();
      const allFloor = new Path2D();
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; ) {
          const r = region[y * w + x];
          if (r === 0) {
            x++;
            continue;
          }
          const isRoom = r > 0;
          let x1 = x;
          while (x1 < w && region[y * w + x1] !== 0 && region[y * w + x1] > 0 === isRoom) x1++;
          (isRoom ? roomFloor : hallFloor).rect(x, y, x1 - x, 1);
          allFloor.rect(x, y, x1 - x, 1);
          x = x1;
        }
      }

      const labels = d.rooms.map((r) => ({
        text: DM.roomTag(r),
        x: r.labelCell[0] + 0.5,
        y: r.labelCell[1] + 0.5,
        size: DM.labelSize(r), // height of the number, in cells
        room: r, // (for the mark of an encounter, which can change without the map changing)
      }));

      const grid = { w, h, region, wall }; // (for the cave walls)
      return { grid, wallPath, roomFloor, hallFloor, allFloor, doors, secrets, edits, stairs, labels };
    }

    // ---- drawing ------------------------------------------------------------

    draw({ scaleBar = true, edit = this.editMode } = {}) {
      const { ctx, canvas, dpr, view, model, dungeon } = this;
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = this.theme.background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (!model) return;

      const s = view.scale;
      const px = 1 / s; // one screen pixel in world units
      const shape = this.options.caveWalls ? this._caveShape() : model; // the walls and floors
      ctx.setTransform(s * dpr, 0, 0, s * dpr, view.tx * dpr, view.ty * dpr);

      // visible range in cells
      const vx0 = Math.floor(-view.tx / s) - 1;
      const vy0 = Math.floor(-view.ty / s) - 1;
      const vx1 = Math.ceil((cw - view.tx) / s) + 1;
      const vy1 = Math.ceil((ch - view.ty) / s) + 1;

      // faint graph paper across the whole map area
      if (this.options.showGrid && s >= 8 && this.theme.gridFaint) {
        ctx.strokeStyle = this.theme.gridFaint;
        ctx.lineWidth = px;
        ctx.beginPath();
        for (let x = vx0; x <= vx1; x++) {
          ctx.moveTo(x, vy0);
          ctx.lineTo(x, vy1);
        }
        for (let y = vy0; y <= vy1; y++) {
          ctx.moveTo(vx0, y);
          ctx.lineTo(vx1, y);
        }
        ctx.stroke();
      }

      // hatched edges, under the floors, which cover what runs in beneath them (zoomed far out they would only be a blur)
      if (this.options.hatching && s >= 2.5) {
        ctx.strokeStyle = this.theme.outside;
        ctx.lineWidth = 0.04;
        ctx.lineCap = 'round';
        for (const b of this._hatching()) if (b.x1 >= vx0 && b.x0 <= vx1 && b.y1 >= vy0 && b.y0 <= vy1) ctx.stroke(b.path);
      }

      // floors
      ctx.fillStyle = this.theme.roomFloor;
      ctx.fill(shape.roomFloor);
      ctx.fillStyle = this.theme.hallFloor;
      ctx.fill(shape.hallFloor);

      // the 5 ft grid on the floors
      if (this.options.showGrid && s >= 5) {
        ctx.save();
        ctx.clip(shape.allFloor);
        ctx.strokeStyle = this.theme.gridFloor;
        ctx.lineWidth = px;
        ctx.beginPath();
        const gx0 = Math.max(vx0, 0);
        const gx1 = Math.min(vx1, dungeon.width);
        const gy0 = Math.max(vy0, 0);
        const gy1 = Math.min(vy1, dungeon.height);
        for (let x = gx0; x <= gx1; x++) {
          ctx.moveTo(x, gy0);
          ctx.lineTo(x, gy1);
        }
        for (let y = gy0; y <= gy1; y++) {
          ctx.moveTo(gx0, y);
          ctx.lineTo(gx1, y);
        }
        ctx.stroke();
        ctx.restore();
      }

      if (edit && this.editTool === 'stairs') this._drawOtherLevel(s);

      // walls
      ctx.strokeStyle = this.theme.wall;
      ctx.lineWidth = Math.min(Math.max(s * 0.13, 1.6), 7) * px;
      ctx.lineCap = this.options.caveWalls ? 'round' : 'square';
      ctx.lineJoin = this.options.caveWalls ? 'round' : 'miter';
      if (this.theme.outside !== this.theme.wall) {
        // pale walls on white paper: an edge of ink, so the outline of the dungeon shows
        const width = ctx.lineWidth;
        ctx.strokeStyle = this.theme.outside;
        ctx.lineWidth = width * 1.7;
        ctx.stroke(shape.wallPath);
        ctx.strokeStyle = this.theme.wall;
        ctx.lineWidth = width;
      }
      ctx.stroke(shape.wallPath);

      this._drawDoors(model.doors, s);
      this._drawStairs(model.stairs, s);
      this._drawTreasure(edit);
      this._drawEntrances(
        dungeon.entrances.filter((e) => e.kind !== 'stairs'),
        s
      );

      if (edit) {
        if (this.editTool === 'door') {
          this._drawEditMarks(model.edits, s);
          this._drawWallHover(s);
        }
        else this._drawHallEditing(s);
      }

      // screen-space overlays
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (this.options.showLabels) this._drawRoomLabels(model.labels);
      this._drawSecretMarks(model.secrets);
      this._drawEntranceLabels();
      this._drawStairBadges(model.stairs);
      if (this.options.showCoordinates) this._drawCoordinates();
      if (edit && this.editTool === 'door' && this._hover) this._drawDoorTip(this._hover);
      if (edit && this.editTool === 'door' && !this._hover && this._hoverWall) {
        const w = this._hoverWall;
        const text = this._wallTip(w);
        if (text) this._drawTip((w.x + 0.5 + DX[w.d] * 0.5) * s + view.tx, (w.y + 0.5 + DY[w.d] * 0.5) * s + view.ty - 16, text);
      }
      if (edit && this.editTool === 'draw' && !this._stroke && this._hoverStretch && this._hoverCell) {
        this._drawTip((this._hoverCell[0] + 0.5) * s + view.tx, this._hoverCell[1] * s + view.ty - 14, 'Right-click to delete this stretch');
      }
      if (edit) {
        const tip = this._roomTip();
        if (tip) this._drawTip(tip.x * s + view.tx, tip.y * s + view.ty - 14, tip.text);
      }
      if (edit && this.editTool === 'stairs' && this._hoverStair && this._hoverCell) {
        const text = this._hoverStair.text.charAt(0).toUpperCase() + this._hoverStair.text.slice(1);
        this._drawTip((this._hoverCell[0] + 0.5) * s + view.tx, this._hoverCell[1] * s + view.ty - 14, text);
      }
      if (edit && SPOT_TOOLS.includes(this.editTool) && this._hoverCell) {
        const { text } = this._treasureTip(this._hoverCell);
        if (text) this._drawTip((this._hoverCell[0] + 0.5) * s + view.tx, this._hoverCell[1] * s + view.ty - 14, text.charAt(0).toUpperCase() + text.slice(1));
      }
      if (edit && this.editTool === 'encounter' && this._hoverRoom && this._hoverCell) {
        const { encounter } = this._hoverRoom;
        this._drawTip((this._hoverCell[0] + 0.5) * s + view.tx, this._hoverCell[1] * s + view.ty - 14, encounter ? DM.encounterLine(encounter) : `Click to place an encounter in room ${DM.roomTag(this._hoverRoom)}`);
      }
      if (scaleBar) this._drawScaleBar();
    }

    _drawDoors(doors, s) {
      const ctx = this.ctx;
      ctx.lineWidth = Math.max(1, s * 0.05) / s;
      for (const door of doors) {
        const horizontal = door.d === 0 || door.d === 2; // wall runs left-right
        let cx = door.x + 0.5 + (door.d === 1 ? 0.5 : door.d === 3 ? -0.5 : 0);
        let cy = door.y + 0.5 + (door.d === 2 ? 0.5 : door.d === 0 ? -0.5 : 0);
        const thick = Math.max(0.26, 3 / s);
        ctx.fillStyle = door.entrance ? this.theme.entranceFill : this.theme.doorFill;
        ctx.strokeStyle = door.entrance ? this.theme.entranceStroke : this.theme.doorStroke;
        if (door.double) {
          // two leaves that meet in the middle of the two squares' gap
          if (horizontal) cx += door.double / 2;
          else cy += door.double / 2;
          const leafLen = 0.82;
          for (const side of [-1, 1]) {
            const lx = horizontal ? cx + (side * leafLen) / 2 : cx;
            const ly = horizontal ? cy : cy + (side * leafLen) / 2;
            const rw = horizontal ? leafLen : thick;
            const rh = horizontal ? thick : leafLen;
            ctx.fillRect(lx - rw / 2, ly - rh / 2, rw, rh);
            ctx.strokeRect(lx - rw / 2, ly - rh / 2, rw, rh);
          }
        } else {
          const len = 0.72;
          const rw = horizontal ? len : thick;
          const rh = horizontal ? thick : len;
          ctx.fillRect(cx - rw / 2, cy - rh / 2, rw, rh);
          ctx.strokeRect(cx - rw / 2, cy - rh / 2, rw, rh);
        }
        if (door.locked) this._drawLock(ctx, cx, cy, Math.max(0.34, 6 / s), Math.max(1, s * 0.05) / s);
      }
    }

    /** A small padlock centred on (cx, cy), `w` wide, in the door's outline colour: how a locked door is marked. */
    _drawLock(ctx, cx, cy, w, line) {
      const bodyH = w * 0.72;
      const top = cy - bodyH * 0.25; // the shackle rises above the body, so the body sits a little low
      ctx.fillStyle = this.theme.doorStroke;
      ctx.fillRect(cx - w / 2, top, w, bodyH);
      ctx.strokeStyle = this.theme.doorStroke;
      ctx.lineWidth = line * 1.3;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.arc(cx, top, w * 0.28, Math.PI, 0);
      ctx.stroke();
    }

    /** "S" on the wall where there is a secret door (screen space, so it stays readable when zoomed out). */
    _drawSecretMarks(secrets) {
      if (!secrets.length) return;
      const ctx = this.ctx;
      const { scale: s, tx, ty } = this.view;
      if (s < 4) return; // too small to read, and the walls are too close together
      const ui = this._ui || 1;
      const size = Math.min(Math.max(s * 0.62, 11), 18) * ui;
      ctx.font = `700 ${size}px Georgia, 'Times New Roman', serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = this.theme.label;
      ctx.strokeStyle = this.theme.labelHalo;
      ctx.lineWidth = Math.max(3, size * 0.3);
      ctx.lineJoin = 'round';
      for (const sec of secrets) {
        const sx = sec.cx * s + tx;
        const sy = sec.cy * s + ty;
        if (sx < -20 || sy < -20 || sx > this.canvas.clientWidth + 20 || sy > this.canvas.clientHeight + 20) continue;
        ctx.strokeText('S', sx, sy + 0.5);
        ctx.fillText('S', sx, sy + 0.5);
      }
      ctx.lineJoin = 'miter';
    }

    /** What the tag over a wall segment says (door tool): what a click will add, why it cannot, or what right-click does to an entrance. */
    _wallTip(w) {
      const p = w.plan;
      if (p.entrance) return `Entrance ${p.entrance.label} · right-click to remove`;
      if (p.opening) return '';
      if (p.ok) return p.kind === 'entrance' ? 'Click to add an entrance' : p.kind === 'doorway' ? 'Click to add a doorway door' : 'Click to add a door';
      return p.reason.charAt(0).toUpperCase() + p.reason.slice(1).replace(/\.$/, '');
    }

    /** The wall segment under the pointer with the door tool: a heavy line along it (solid if a click would add a door there, dashed if not). */
    _drawWallHover(s) {
      const w = this._hoverWall;
      if (!w || this._hover || w.plan.opening) return;
      const ctx = this.ctx;
      const px = 1 / s;
      const x0 = w.x + (w.d === 1 ? 1 : 0);
      const y0 = w.y + (w.d === 2 ? 1 : 0);
      const horizontal = w.d === 0 || w.d === 2;
      ctx.save();
      ctx.lineCap = 'butt';
      ctx.strokeStyle = this.theme.arrow;
      ctx.lineWidth = 4 * px;
      ctx.globalAlpha = w.plan.ok || w.plan.entrance ? 0.9 : 0.35;
      ctx.setLineDash(w.plan.ok || w.plan.entrance ? [] : [4 * px, 3 * px]);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + (horizontal ? 1 : 0), y0 + (horizontal ? 0 : 1));
      ctx.stroke();
      ctx.restore();
    }

    /**
     * Edit mode: a ring round every door that can be changed (the one under the pointer is drawn
     * heavier), so a doorway with no door in it can still be seen and clicked.
     */
    _drawEditMarks(edits, s) {
      const ctx = this.ctx;
      const px = 1 / s;
      const r = Math.max(0.55, 9 * px);
      ctx.lineCap = 'butt';
      ctx.strokeStyle = this.theme.arrow;
      ctx.fillStyle = this.theme.arrow;
      for (const t of edits) {
        const hot = t === this._hover;
        ctx.globalAlpha = hot ? 1 : 0.6;
        ctx.lineWidth = (hot ? 2.5 : 1.5) * px;
        ctx.setLineDash(hot ? [] : [4 * px, 3 * px]);
        ctx.beginPath();
        ctx.arc(t.cx, t.cy, r, 0, Math.PI * 2);
        if (hot) {
          ctx.globalAlpha = 0.18;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    /**
     * Edit mode with the draw tool: the hallway being drawn as it will be (floor, and the doors
     * it will open into rooms), the square under the pointer, or the stretch a click would delete.
     */
    _drawHallEditing(s) {
      if (this.editTool === 'room' || this.editTool === 'encounter') { // (the encounter tool lights up the room under the pointer)
        this._drawRoomEditing(s);
        return;
      }
      const ctx = this.ctx;
      const T = this.theme;
      const px = 1 / s;
      const outline = (cells) => {
        for (const [x, y] of cells) ctx.strokeRect(x + 0.05, y + 0.05, 0.9, 0.9);
      };
      ctx.lineCap = 'butt';
      ctx.strokeStyle = T.arrow;
      ctx.fillStyle = T.arrow;
      if (this._stroke && this._stroke.plan) {
        const { floor, openings } = this._stroke.plan;
        ctx.fillStyle = T.hallFloor;
        for (const [x, y] of floor) ctx.fillRect(x, y, 1, 1);
        ctx.strokeStyle = T.arrow;
        ctx.lineWidth = 2 * px;
        ctx.setLineDash([4 * px, 3 * px]);
        outline(floor);
        ctx.setLineDash([]);
        // a ring on every wall it will open, with a door in it where it will have one
        const doors = openings.filter((o) => o.style === 'door').map((o) => ({ x: o.x, y: o.y, d: o.d, entrance: false, locked: false }));
        this._drawDoors(doors, s);
        ctx.strokeStyle = T.arrow;
        ctx.lineWidth = 2 * px;
        for (const o of openings) {
          ctx.beginPath();
          ctx.arc(o.x + 0.5 + DX[o.d] * 0.5, o.y + 0.5 + DY[o.d] * 0.5, Math.max(0.55, 9 * px), 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (this.editTool === 'draw' && this._hoverCell && !this._hoverStretch) {
        ctx.globalAlpha = 0.7;
        ctx.lineWidth = 2 * px;
        outline([this._hoverCell]);
        ctx.globalAlpha = 1;
      }
      if (this.editTool === 'stairs' && this._hoverCell && this._hoverStair) {
        ctx.globalAlpha = this._hoverStair.can ? 0.45 : 0.2;
        if (this._hoverStair.can) ctx.fillRect(this._hoverCell[0], this._hoverCell[1], 1, 1);
        ctx.lineWidth = 2 * px;
        outline([this._hoverCell]);
        ctx.globalAlpha = 1;
      }
      if (SPOT_TOOLS.includes(this.editTool) && this._hoverCell) {
        const { can, text } = this._treasureTip(this._hoverCell);
        if (text) {
          ctx.globalAlpha = can ? 1 : 0.4;
          ctx.lineWidth = 2 * px;
          outline([this._hoverCell]);
          ctx.globalAlpha = 1;
        }
      }
      if (this.editTool === 'draw' && this._hoverStretch && !this._stroke) {
        ctx.globalAlpha = 0.4;
        ctx.fillStyle = T.arrow;
        for (const [x, y] of this._hoverStretch) ctx.fillRect(x, y, 1, 1);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = T.arrow;
        ctx.lineWidth = 2.5 * px;
        outline(this._hoverStretch);
      }
    }

    /**
     * Edit mode with a room tool: the rectangle being drawn, the room being carried (where it would land), or the room under the pointer.
     * A plan that would not work is shown in outline only.
     */
    _drawRoomEditing(s) {
      const ctx = this.ctx;
      const T = this.theme;
      const px = 1 / s;
      const outline = (cells, dash) => {
        ctx.setLineDash(dash ? [4 * px, 3 * px] : []);
        for (const [x, y] of cells) ctx.strokeRect(x + 0.05, y + 0.05, 0.9, 0.9);
        ctx.setLineDash([]);
      };
      const fill = (cells, color, alpha) => {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        for (const [x, y] of cells) ctx.fillRect(x, y, 1, 1);
        ctx.globalAlpha = 1;
      };
      ctx.lineCap = 'butt';
      ctx.strokeStyle = T.arrow;
      ctx.lineWidth = 2 * px;
      if (this._roomDrag) {
        const { plan } = this._roomDrag;
        fill(plan.cells, plan.ok ? T.roomFloor : T.arrow, plan.ok ? 0.9 : 0.3);
        outline(plan.cells, true);
      } else if (this._growDrag) {
        const { a, b, id, plan } = this._growDrag;
        const room = id === null ? null : this.dungeon.rooms.find((r) => r.id === id);
        ctx.globalAlpha = 0.5;
        for (const r of new Set([...(room ? [room] : []), ...(plan ? this.dungeon.rooms.filter((q) => q.id === plan.keep || plan.joins.includes(q)) : [])])) outline(r.cells, false);
        ctx.globalAlpha = 1;
        if (plan) fill(plan.cells, plan.ok ? T.roomFloor : T.arrow, plan.ok ? 0.9 : 0.3);
        if (plan && plan.ok) outline(plan.cells, true);
        ctx.setLineDash([4 * px, 3 * px]);
        ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]) + 1, Math.abs(a[1] - b[1]) + 1);
        ctx.setLineDash([]);
      } else if (this._moveDrag) {
        const { plan, id } = this._moveDrag;
        const room = DM.roomAt(this.dungeon, this._moveDrag.from[0], this._moveDrag.from[1]);
        if (room && room.id === id) {
          ctx.globalAlpha = 0.5;
          outline(room.cells, false);
          ctx.globalAlpha = 1;
        }
        if (plan) {
          fill(plan.cells, plan.ok ? T.roomFloor : T.arrow, plan.ok ? 0.9 : 0.3);
          outline(plan.cells, true);
        }
      } else if (this._hoverRoom) {
        // (the room a drag would move, or a right click delete)
        fill(this._hoverRoom.cells, T.arrow, 0.4);
        outline(this._hoverRoom.cells, false);
      } else if (this.editTool === 'room' && this._hoverCell) {
        ctx.globalAlpha = 0.7;
        outline([this._hoverCell], false);
        ctx.globalAlpha = 1;
      }
    }

    /** The words in the tag that follows the pointer with a room tool, and the square (in world units) it points at. Null if there is none. */
    _roomTip() {
      const d = this.dungeon;
      if (!d) return null;
      const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
      if (this._roomDrag) {
        const { a, b, plan } = this._roomDrag;
        const w = Math.abs(a[0] - b[0]) + 1;
        const h = Math.abs(a[1] - b[1]) + 1;
        return { x: b[0] + 0.5, y: Math.min(a[1], b[1]), text: plan.ok ? `New room ${w}×${h} (${w * 5}×${h * 5} ft)` : cap(plan.reason) };
      }
      if (this._growDrag) {
        const { a, b, id, plan } = this._growDrag;
        const tip = (text) => ({ x: b[0] + 0.5, y: Math.min(a[1], b[1]), text });
        const room = d.rooms.find((r) => r.id === id);
        if (!room) return tip('Drag into a room to expand it');
        if (!plan || plan.same) return tip(`Drag out of room ${DM.roomTag(room)} to expand it`);
        if (!plan.ok) return tip(cap(plan.reason));
        const n = plan.cells.length;
        const lost = plan.dropEntrances.length;
        const kept = d.rooms.find((r) => r.id === plan.keep);
        const what = plan.joins.length > 0 ? `Join room ${plan.joins.map(DM.roomTag).join(', ')} to room ${DM.roomTag(kept)}` : `Expand room ${DM.roomTag(room)} by ${n} square${n === 1 ? '' : 's'}`;
        return tip(`${what}${lost > 0 ? ` · ${lost} entrance${lost === 1 ? '' : 's'} will go` : ''}`);
      }
      if (this._moveDrag) {
        const { plan, to, id } = this._moveDrag;
        const room = d.rooms.find((r) => r.id === id);
        if (!plan || plan.same || !room) return null;
        if (!plan.ok) return { x: to[0] + 0.5, y: to[1], text: cap(plan.reason) };
        const lost = plan.dropHall + plan.dropDoors.size + plan.dropEntrances.length;
        return { x: to[0] + 0.5, y: to[1], text: `Move room ${DM.roomTag(room)}${lost > 0 ? ` · ${lost} door${lost === 1 ? '' : 's'} will go` : ''}` };
      }
      if (this.editTool === 'room' && this._hoverRoom && this._hoverCell) {
        const room = this._hoverRoom;
        const x = this._hoverCell[0] + 0.5;
        const y = this._hoverCell[1];
        if (this._hoverShift) return { x, y, text: `Drag to expand room ${DM.roomTag(room)}` };
        const why = DM.deleteRoomProblem(d, room.id);
        return { x, y, text: `Drag to move room ${DM.roomTag(room)} · ${why ? `it stays: ${why.replace(/\.$/, '')}` : 'right-click to delete'}` };
      }
      return null;
    }

    /** What the door under the pointer is now, in a small tag just above it (edit mode). */
    _drawDoorTip(t) {
      const { scale: s, tx, ty } = this.view;
      this._drawTip(t.cx * s + tx, t.cy * s + ty - Math.max(0.55 * s, 9) - 14, DM.DOOR_LABELS[t.opening.style] || DM.DOOR_LABELS.open);
    }

    /** A small tag centred at (sx, sy) of the screen. */
    _drawTip(sx, sy, text) {
      const ctx = this.ctx;
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const w = ctx.measureText(text).width + 14;
      const h = 22;
      // keep the tag on the map when the door is at its top edge
      const y = Math.max(sy, h / 2 + 4);
      ctx.fillStyle = this.theme.roomFloor;
      ctx.strokeStyle = this.theme.arrow;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.rect(sx - w / 2, y - h / 2, w, h); // square corners, like the rest of the page
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = this.theme.label;
      ctx.fillText(text, sx, y + 0.5);
    }

    /** Stairs to the surface: step lines across a floor cell, climbing towards the wall side `d`. */
    _drawStairs(stairs, s) {
      const ctx = this.ctx;
      const steps = 5;
      const inset = 0.12;
      ctx.lineCap = 'butt';
      for (const st of stairs) {
        ctx.fillStyle = this.theme.stairsTint;
        ctx.fillRect(st.x, st.y, 1, 1);
        ctx.strokeStyle = this.theme.arrow;
        ctx.lineWidth = Math.max(1, s * 0.05) / s;
        ctx.beginPath();
        const horizontalSteps = st.d === 0 || st.d === 2; // steps run left-right when climbing north/south
        for (let i = 1; i <= steps; i++) {
          const t = i / (steps + 1);
          if (horizontalSteps) {
            ctx.moveTo(st.x + inset, st.y + t);
            ctx.lineTo(st.x + 1 - inset, st.y + t);
          } else {
            ctx.moveTo(st.x + t, st.y + inset);
            ctx.lineTo(st.x + t, st.y + 1 - inset);
          }
        }
        ctx.stroke();
        ctx.strokeRect(st.x + inset, st.y + inset, 1 - 2 * inset, 1 - 2 * inset);
      }
    }

    /** A chest on each square with treasure (world space); in Edit mode the one whose settings are open has a ring round it. */
    _drawTreasure(edit) {
      const ctx = this.ctx;
      for (const room of this.dungeon.rooms) {
        for (const spot of room.treasure || []) {
          if (DM.isSecretSpot(spot)) this._drawSecretSpot(ctx, spot.x, spot.y, 1);
          else if (spot.check) {
            this._drawChest(ctx, spot.x + 0.22, spot.y + 0.24, 0.56, 0.52);
            this._drawHiddenBox(ctx, spot.x, spot.y, 1);
          } else this._drawChest(ctx, spot.x + 0.14, spot.y + 0.17, 0.72, 0.66);
          if (edit && spot === this.selectedTreasure) {
            ctx.strokeStyle = this.theme.arrow;
            ctx.lineWidth = 2.5 / this.view.scale;
            ctx.strokeRect(spot.x + 0.03, spot.y + 0.03, 0.94, 0.94);
          }
        }
      }
    }

    /** The dashed box round what is hidden, in the square (x, y) of side `u`. */
    _drawHiddenBox(ctx, x, y, u) {
      ctx.save();
      ctx.lineCap = 'butt';
      ctx.strokeStyle = this.theme.arrow;
      ctx.lineWidth = u * 0.07;
      ctx.setLineDash([u * 0.16, u * 0.11]);
      ctx.strokeRect(x + u * 0.09, y + u * 0.09, u * 0.82, u * 0.82);
      ctx.restore();
    }

    /** A secret: a question mark in a dashed box, in the square (x, y) of side `u`. */
    _drawSecretSpot(ctx, x, y, u) {
      this._drawHiddenBox(ctx, x, y, u);
      // (drawn with lines, not as text: a font of less than a pixel, which a square is here, is not drawn by every browser)
      ctx.save();
      ctx.strokeStyle = this.theme.arrow;
      ctx.fillStyle = this.theme.arrow;
      ctx.lineWidth = u * 0.1;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.arc(x + u * 0.5, y + u * 0.38, u * 0.14, Math.PI, Math.PI * 2.4);
      ctx.lineTo(x + u * 0.5, y + u * 0.64);
      ctx.stroke();
      ctx.fillRect(x + u * 0.445, y + u * 0.69, u * 0.11, u * 0.11);
      ctx.restore();
    }

    /** A treasure chest that fills the box (x, y, w, h): a domed lid over a body, with a lock where they meet. */
    _drawChest(ctx, x, y, w, h) {
      const T = this.theme;
      const seam = y + h * 0.42;
      ctx.save();
      ctx.lineWidth = w * 0.09;
      ctx.lineJoin = 'round';
      ctx.fillStyle = T.doorFill;
      ctx.strokeStyle = T.doorStroke;
      ctx.beginPath();
      ctx.moveTo(x, y + h);
      ctx.lineTo(x, seam);
      ctx.bezierCurveTo(x, y - h * 0.06, x + w, y - h * 0.06, x + w, seam);
      ctx.lineTo(x + w, y + h);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x, seam);
      ctx.lineTo(x + w, seam);
      ctx.stroke();
      ctx.fillStyle = T.doorStroke;
      ctx.fillRect(x + w * 0.39, seam - h * 0.08, w * 0.22, h * 0.3);
      ctx.restore();
    }

    /** "E3" badge on top of each stairs cell (screen space, so it stays readable when zoomed out). */
    _drawStairBadges(stairs) {
      const ctx = this.ctx;
      const { scale: s, tx, ty } = this.view;
      const ui = this._ui || 1; // text grows with the picture when exporting
      const fontPx = Math.min(Math.max(s * 0.55, 10), 15) * ui;
      ctx.font = `700 ${fontPx}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const st of stairs) {
        const sx = (st.x + 0.5) * s + tx;
        const sy = (st.y + 0.5) * s + ty;
        if (sx < -30 || sy < -30 || sx > this.canvas.clientWidth + 30 || sy > this.canvas.clientHeight + 30) continue;
        const w = ctx.measureText(st.label).width + 8 * ui;
        const h = fontPx + 6 * ui;
        ctx.fillStyle = this.theme.arrow;
        ctx.beginPath();
        ctx.rect(sx - w / 2, sy - h / 2, w, h); // square corners, like the rest of the page
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.fillText(st.label, sx, sy + 0.5);
      }
    }

    _drawEntrances(entrances, s) {
      const ctx = this.ctx;
      // keep arrows readable when the map is zoomed far out
      const u = entranceUnit(s);
      ctx.fillStyle = this.theme.arrow;
      ctx.strokeStyle = this.theme.arrow;
      ctx.lineWidth = Math.max(2, s * 0.12) / s;
      ctx.lineCap = 'butt';
      for (const e of entrances) {
        const dx = DX[e.d];
        const dy = DY[e.d];
        // point on the wall, middle of the door edge
        const wx = e.x + 0.5 + dx * 0.5;
        const wy = e.y + 0.5 + dy * 0.5;
        const tail = 2.4 * u;
        const head = 0.5 * u;
        const headLen = 0.9 * u;
        const headHalf = 0.5 * u;
        // arrow starts outside and points INTO the dungeon (opposite of the outward direction)
        const sx = wx + dx * tail;
        const sy = wy + dy * tail;
        const hx = wx + dx * head; // tip
        const hy = wy + dy * head;
        const bx = hx + dx * headLen; // base of head
        const by = hy + dy * headLen;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(bx, by);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(bx - dy * headHalf, by + dx * headHalf);
        ctx.lineTo(bx + dy * headHalf, by - dx * headHalf);
        ctx.closePath();
        ctx.fill();
      }
      // labels are drawn in screen space (see _drawEntranceLabels)
      this._entranceLabels = entrances.map((e) => ({ text: e.label, ...entranceLabelPos(e, u) }));
    }

    _drawRoomLabels(labels) {
      const ctx = this.ctx;
      const { scale: s, tx, ty } = this.view;
      // outside the rooms, each number goes beside one of its room's walls; a room with no free
      // place for it (null) keeps its number inside
      const outside = this.options.labelPosition === 'outside' ? this._outsideLabels() : null;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = this.theme.label;
      labels.forEach((l, i) => {
        const size = l.size * s;
        if (size < 8) return;
        const o = outside && outside[i];
        const sx = (o ? o.x : l.x) * s + tx;
        const sy = (o ? o.y : l.y) * s + ty;
        if (sx < -20 || sy < -20 || sx > this.canvas.clientWidth + 20 || sy > this.canvas.clientHeight + 20) return;
        if (o && o.leader) {
          // a number set a little way off is joined to its wall by a thin line
          ctx.strokeStyle = this.theme.outside;
          ctx.globalAlpha = 0.55;
          ctx.lineWidth = this._ui || 1;
          ctx.beginPath();
          ctx.moveTo(o.ax * s + tx, o.ay * s + ty);
          ctx.lineTo(o.lx * s + tx, o.ly * s + ty);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        ctx.font = `600 ${size}px Georgia, 'Times New Roman', serif`;
        ctx.lineWidth = Math.max(2, size * 0.18);
        const pale = o && this.theme.outside !== this.theme.wall; // (a number off the floors, on white paper)
        ctx.strokeStyle = pale ? this.theme.background : this.theme.labelHalo;
        ctx.fillStyle = pale ? this.theme.outside : this.theme.label;
        // centred on the square by the ink of the number itself: the middle of the line of text is not the middle of
        // the digits (Georgia's figures hang below the line), so the number would sit low or high in the square
        ctx.textBaseline = 'alphabetic';
        const ink = ctx.measureText(l.text);
        const lift = ink.actualBoundingBoxAscent !== undefined ? (ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent) / 2 : size * 0.32;
        ctx.strokeText(l.text, sx, sy + lift);
        ctx.fillText(l.text, sx, sy + lift);
        // a room with an encounter (see src/encounters.js) has two crossed swords beside its number
        if (l.room && l.room.encounter) {
          const at = this._swordsPlace(l, o);
          this._drawSwords(ctx, at.x * s + tx, at.y * s + ty, at.r * s, ctx.strokeStyle);
        }
        ctx.textBaseline = 'middle';
      });
    }

    /**
     * Where the crossed swords of an encounter go, in cells: { x, y, r }, the middle and half the width. Beside the
     * number `l` (`o`: its place outside the room, if it has one), at the right unless the left is clearer: inside, of
     * walls, stairs and treasure; outside, of rooms and hallways.
     */
    _swordsPlace(l, o) {
      const { ctx, model } = this;
      const { region, w, h } = model.grid;
      ctx.save();
      ctx.font = "600 100px Georgia, 'Times New Roman', serif"; // the font the numbers are drawn in
      const half = ((ctx.measureText(l.text).width / 100) * l.size) / 2;
      ctx.restore();
      const r = l.size * SWORDS_SIZE;
      const cx = o ? o.x : l.x;
      const y = o ? o.y : l.y;
      const taken = (qx, qy) => {
        const v = qx < 0 || qy < 0 || qx >= w || qy >= h ? 0 : region[qy * w + qx];
        if (o) return v !== 0;
        const here = (t) => t.x === qx && t.y === qy;
        return v !== l.room.id + 1 || model.stairs.some(here) || (l.room.treasure || []).some(here);
      };
      // how much of the swords' box lies on squares that are taken
      const covered = (x) => {
        let sum = 0;
        for (let qy = Math.floor(y - r); qy < y + r; qy++) {
          for (let qx = Math.floor(x - r); qx < x + r; qx++) {
            if (taken(qx, qy)) sum += (Math.min(qx + 1, x + r) - Math.max(qx, x - r)) * (Math.min(qy + 1, y + r) - Math.max(qy, y - r));
          }
        }
        return sum;
      };
      const off = half + l.size * 0.1 + r;
      const right = cx + off;
      const left = cx - off;
      return { x: covered(left) < covered(right) - 1e-6 ? left : right, y, r };
    }

    /** Two crossed swords, points up, in a box of half-width `r` round (x, y); `halo` is a color to set them off from what is under them. */
    _drawSwords(ctx, x, y, r, halo) {
      ctx.save();
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      for (const m of [1, -1]) {
        for (const [x0, y0, x1, y1] of SWORD_LINES) {
          ctx.moveTo(x + m * x0 * r, y + y0 * r);
          ctx.lineTo(x + m * x1 * r, y + y1 * r);
        }
      }
      const width = Math.max(1.2, r * 0.24);
      if (halo) {
        ctx.strokeStyle = halo;
        ctx.lineWidth = width + Math.max(2, r * 0.3);
        ctx.stroke();
      }
      ctx.strokeStyle = this.theme.arrow;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.restore();
    }

    _drawEntranceLabels() {
      const ctx = this.ctx;
      const { scale: s, tx, ty } = this.view;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = this.theme.arrow;
      const ui = this._ui || 1; // text grows with the picture when exporting
      const esize = Math.min(Math.max(s * 0.8, 11), 17) * ui;
      ctx.font = `700 ${esize}px system-ui, sans-serif`;
      for (const l of this._entranceLabels || []) {
        const sx = l.x * s + tx;
        const sy = l.y * s + ty;
        ctx.lineWidth = 3 * ui;
        ctx.strokeStyle = this.theme.background;
        ctx.strokeText(l.text, sx, sy);
        ctx.fillText(l.text, sx, sy);
      }
    }

    /**
     * Square numbers along the top (x) and left (y) edges of the map, the same x and y the editing
     * tools take. Every square when there is room, otherwise every 2nd, 5th or 10th; a longer tick
     * marks each multiple of five.
     */
    _drawCoordinates() {
      const { ctx, view, dungeon } = this;
      const s = view.scale;
      const ui = Math.max(1, s / 24);
      const size = 11 * ui;
      ctx.save();
      ctx.font = `${size}px system-ui, sans-serif`;
      ctx.fillStyle = this.theme.outside;
      ctx.strokeStyle = this.theme.outside;
      ctx.lineWidth = Math.max(1, ui * 0.8);
      const need = ctx.measureText('000').width * 1.2;
      const step = [1, 2, 5, 10, 20].find((n) => n * s >= need) || 50;
      const left = view.tx;
      const top = view.ty;
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'center';
      for (let x = 0; x < dungeon.width; x++) {
        if (x % step !== 0) continue;
        const sx = left + (x + 0.5) * s;
        ctx.fillText(String(x), sx, top - 6 * ui);
        ctx.beginPath();
        ctx.moveTo(sx, top - 3 * ui);
        ctx.lineTo(sx, top);
        ctx.stroke();
      }
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let y = 0; y < dungeon.height; y++) {
        if (y % step !== 0) continue;
        const sy = top + (y + 0.5) * s;
        ctx.fillText(String(y), left - 7 * ui, sy);
        ctx.beginPath();
        ctx.moveTo(left - 3 * ui, sy);
        ctx.lineTo(left, sy);
        ctx.stroke();
      }
      ctx.restore();
    }

    _drawScaleBar() {
      const ctx = this.ctx;
      const s = this.view.scale;
      const nice = [1, 2, 5, 10, 20, 50, 100, 200];
      let cells = nice[0];
      for (const n of nice) {
        cells = n;
        if (n * s >= 70) break;
      }
      const len = cells * s;
      const x = 18;
      const y = this.canvas.clientHeight - 22;
      ctx.fillStyle = this.theme.labelHalo;
      ctx.fillRect(x - 8, y - 20, len + 16 + 50, 32);
      ctx.strokeStyle = this.theme.wall;
      ctx.lineWidth = 2;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x, y);
      ctx.lineTo(x + len, y);
      ctx.lineTo(x + len, y - 6);
      ctx.stroke();
      ctx.fillStyle = this.theme.label;
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${cells * 5} ft`, x + len + 8, y - 4);
    }

    // ---- exporting ----------------------------------------------------------

    /**
     * Draw the whole map, as it looks now (colors, grid, room numbers, label position), on a new
     * canvas made for printing or sharing. With `legend`, a strip under the map gives `caption`,
     * a scale bar and a key to the colors, and `title` (the dungeon's name) is written over it. With `paper`, nothing is behind the dungeon but white (for printing).
     * `part` gives one half, for a page that sets them itself: 'map' (with a scale bar of its own under it, if `legend`),
     * or 'strip', always as wide for its text, whatever the map's shape. Returns the canvas, or null if there is no dungeon yet.
     */
    exportImage({ legend = true, caption = '', title = '', size = 3920, paper = false, part = 'all', numbers = true } = {}) {
      if (!this.dungeon || !this.model) return null;
      if (!numbers) {
        const options = this.options;
        try {
          this.options = { ...options, showLabels: false };
          return this.exportImage({ legend, caption, title, size, paper, part });
        } finally {
          this.options = options;
        }
      }
      if (paper) {
        const theme = this.theme;
        try {
          this.theme = DM.paperTheme(theme);
          return this.exportImage({ legend, caption, title, size, part });
        } finally {
          this.theme = theme;
        }
      }
      if (part === 'strip') return this._stripImage(caption);
      const MARGIN = 40; // px of paper round the map
      const MIN_WIDTH = 900; // so the strip under the map always has room for its details
      // as many pixels per cell as keep the longer side near 4000 px, but between 8 and 48
      let s = 24;
      for (let i = 0; i < 3; i++) {
        const b = this._bounds(s);
        s = Math.max(8, Math.min(48, Math.floor(size / Math.max(b.x1 - b.x0, b.y1 - b.y0))));
      }
      const b = this._bounds(s);
      const ui = Math.max(1, s / 24); // text and thin lines grow with the picture
      const whole = legend && part === 'all';
      const titleH = whole && title ? Math.ceil(40 * ui) : 0; // room for the name, clear of the dungeon
      const mapH = Math.ceil((b.y1 - b.y0) * s) + 2 * MARGIN + titleH;
      const W = Math.max(whole ? MIN_WIDTH : 0, Math.ceil((b.x1 - b.x0) * s) + 2 * MARGIN);
      const key = whole ? this._legendLayout(W, MARGIN, ui, s, caption) : null;
      const bar = legend && !whole ? 30 * ui : 0; // room for a scale bar under the map
      const H = mapH + (key ? key.height : Math.ceil(bar));

      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = this.theme.background;
      ctx.fillRect(0, 0, W, H);

      // the map is drawn by the same code as on screen, through a stand-in for the screen canvas
      const saved = { canvas: this.canvas, ctx: this.ctx, dpr: this.dpr, view: this.view, ui: this._ui, labels: this._entranceLabels };
      try {
        this.canvas = { width: W, height: mapH, clientWidth: W, clientHeight: mapH };
        this.ctx = ctx;
        this.dpr = 1;
        this.view = { scale: s, tx: (W - (b.x1 - b.x0) * s) / 2 - b.x0 * s, ty: MARGIN + titleH - b.y0 * s };
        this._ui = ui;
        this.draw({ scaleBar: false, edit: false }); // a picture never shows the editing rings
      } finally {
        this.canvas = saved.canvas;
        this.ctx = saved.ctx;
        this.dpr = saved.dpr;
        this.view = saved.view;
        this._ui = saved.ui;
        this._entranceLabels = saved.labels;
      }
      if (titleH) this._drawTitle(ctx, title, MARGIN, MARGIN / 2 + titleH / 2, W - 2 * MARGIN, ui);
      if (key) key.draw(ctx, mapH);
      if (bar) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.font = `${13 * ui}px system-ui, sans-serif`;
        const b2 = this._scaleBar(ctx, s, ui);
        this._drawBar(ctx, b2, (W - b2.width) / 2, mapH, ui);
      }
      return canvas;
    }

    /** The dungeon's name at the top left of a picture, its middle at y: smaller if that is what it takes to fit in `width`. */
    _drawTitle(ctx, title, x, y, width, ui) {
      const font = (px) => `${px}px "IM Fell English SC", Georgia, serif`;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.font = font(30 * ui);
      const need = ctx.measureText(title).width;
      if (need > width) ctx.font = font((30 * ui * width) / need);
      ctx.fillStyle = this.theme.outside;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(title, x, y);
      ctx.restore();
    }

    /** The strip under the map on its own (details and key, no scale bar: that is under the map, whose scale it shows). */
    _stripImage(caption) {
      const ui = 3;
      const canvas = document.createElement('canvas');
      canvas.width = 900 * ui;
      const strip = this._legendLayout(canvas.width, 20 * ui, ui, 24 * ui, caption, false);
      canvas.height = strip.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = this.theme.background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      strip.draw(ctx, 2 * ui);
      return canvas;
    }

    /** A scale bar as long as a round number of cells that comes to at least about 100 px: { len, label, gap, width } (the font is set on ctx). */
    _scaleBar(ctx, s, ui) {
      let cells = 1;
      for (const n of [1, 2, 5, 10, 20, 50, 100, 200]) {
        cells = n;
        if (n * s >= 100 * ui) break;
      }
      const label = `${cells * 5} ft`;
      const len = cells * s;
      const gap = 8 * ui;
      return { len, label, gap, width: len + gap + ctx.measureText(label).width };
    }

    /** Draw a scale bar with its left end at x, its middle at y. */
    _drawBar(ctx, bar, x, y, ui) {
      ctx.strokeStyle = this.theme.outside;
      ctx.fillStyle = this.theme.outside;
      ctx.lineWidth = 2 * ui;
      ctx.lineCap = 'butt';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.beginPath();
      ctx.moveTo(x, y - 6 * ui);
      ctx.lineTo(x, y + 4 * ui);
      ctx.lineTo(x + bar.len, y + 4 * ui);
      ctx.lineTo(x + bar.len, y - 6 * ui);
      ctx.stroke();
      ctx.fillText(bar.label, x + bar.len + bar.gap, y);
    }

    /** The picture (see exportImage) of another dungeon than the one on show, such as one floor of several; the view is not touched. */
    imageOf(dungeon, options) {
      if (dungeon === this.dungeon) return this.exportImage(options);
      const saved = { dungeon: this.dungeon, model: this.model };
      try {
        this.dungeon = dungeon;
        this.model = this._buildModel(dungeon);
        return this.exportImage(options);
      } finally {
        this.dungeon = saved.dungeon;
        this.model = saved.model;
      }
    }

    /**
     * Lay out the strip under an exported map: a line of details with a scale bar at its right,
     * then a key to what the colors mean (only the things this dungeon has).
     * Returns { height, draw(ctx, top) }.
     */
    _legendLayout(W, margin, ui, s, caption, withBar = true) {
      const d = this.dungeon;
      const font = `${13 * ui}px system-ui, sans-serif`;
      const scratch = document.createElement('canvas').getContext('2d');
      scratch.font = font;

      const items = [{ kind: 'room', text: 'Room' }];
      if (d.halls.length > 0) items.push({ kind: 'hall', text: 'Hallway' });
      items.push({ kind: 'wall', text: 'Wall' });
      if (this.model.doors.some((door) => !door.entrance && !door.locked)) items.push({ kind: 'door', text: 'Door' });
      if (this.model.doors.some((door) => door.locked)) items.push({ kind: 'locked', text: 'Locked door' });
      if (this.model.secrets.length > 0) items.push({ kind: 'secret', text: 'Secret door' });
      if (d.entrances.some((e) => e.kind !== 'stairs')) items.push({ kind: 'entrance', text: 'Entrance' });
      if (d.entrances.some((e) => e.kind === 'stairs')) items.push({ kind: 'stairs', text: 'Stairs entrance' });
      if ((d.stairs || []).length > 0) items.push({ kind: 'stairs', text: 'Stairs to another level (\u2193 down, \u2191 up)' });
      if (d.rooms.some((r) => r.encounter)) items.push({ kind: 'encounter', text: 'Encounter' });
      const spots = d.rooms.flatMap((r) => r.treasure || []);
      if (spots.some((t) => !DM.isSecretSpot(t) && !t.check)) items.push({ kind: 'treasure', text: 'Treasure' });
      if (spots.some((t) => !DM.isSecretSpot(t) && t.check)) items.push({ kind: 'hidden', text: 'Secret treasure' });
      if (spots.some(DM.isSecretSpot)) items.push({ kind: 'found', text: 'Secret' });

      const swW = 26 * ui;
      const swH = 16 * ui;
      const gap = 8 * ui;
      const between = 30 * ui;
      const rowH = 24 * ui;
      let x = margin;
      let row = 0;
      const placed = items.map((it) => {
        const w = swW + gap + scratch.measureText(it.text).width;
        if (x > margin && x + w > W - margin) {
          row++;
          x = margin;
        }
        const at = { ...it, x, row };
        x += w + between;
        return at;
      });
      const bar = withBar ? this._scaleBar(scratch, s, ui) : null;
      // at the right of the details if there is room, otherwise on a line of its own under them
      const barBelow = !!bar && margin + scratch.measureText(caption).width + between > W - margin - bar.width;

      const padTop = 18 * ui;
      const captionH = (barBelow ? 48 : 24) * ui;
      const padBetween = 12 * ui;
      // the names of the rooms that have one, as a table: "1 - Foyer", reading down the columns
      const named = d.rooms.filter((r) => typeof r.name === 'string' && r.name.trim() !== '').sort((a, b) => a.label - b.label);
      const maxText = W - 2 * margin;
      const fit = (text) => {
        if (scratch.measureText(text).width <= maxText) return text;
        let t = text;
        while (t.length > 1 && scratch.measureText(`${t}…`).width > maxText) t = t.slice(0, -1);
        return `${t}…`;
      };
      const entries = named.map((r) => fit(`${DM.roomTag(r)} - ${r.name.trim()}`));
      const colGap = 36 * ui;
      const colW = entries.reduce((m, t) => Math.max(m, scratch.measureText(t).width), 0);
      const cols = Math.max(1, Math.min(entries.length, Math.floor((maxText + colGap) / (colW + colGap))));
      const keyRows = Math.ceil(entries.length / cols);
      const keyHeader = 30 * ui;
      const keyH = entries.length > 0 ? 14 * ui + keyHeader + keyRows * rowH : 0;
      const height = Math.ceil(padTop + captionH + padBetween + (row + 1) * rowH + keyH + 18 * ui);

      const draw = (ctx, top) => {
        const T = this.theme;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.font = font;
        // a thin rule between the map and the strip
        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = T.outside;
        ctx.lineWidth = ui;
        ctx.beginPath();
        ctx.moveTo(margin, top);
        ctx.lineTo(W - margin, top);
        ctx.stroke();
        ctx.globalAlpha = 1;

        const capY = top + padTop + 12 * ui;
        ctx.fillStyle = T.outside;
        ctx.fillText(caption, margin, capY);
        if (bar) this._drawBar(ctx, bar, barBelow ? margin : W - margin - bar.width, barBelow ? capY + 24 * ui : capY, ui);

        for (const it of placed) {
          const y = top + padTop + captionH + padBetween + it.row * rowH + rowH / 2;
          this._drawSwatch(ctx, it.kind, it.x, y - swH / 2, swW, swH, ui);
          ctx.fillStyle = T.outside;
          ctx.fillText(it.text, it.x + swW + gap, y);
        }

        if (entries.length > 0) {
          const keyTop = top + padTop + captionH + padBetween + (row + 1) * rowH + 14 * ui;
          ctx.globalAlpha = 0.35;
          ctx.strokeStyle = T.outside;
          ctx.lineWidth = ui;
          ctx.beginPath();
          ctx.moveTo(margin, keyTop - 7 * ui);
          ctx.lineTo(W - margin, keyTop - 7 * ui);
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.fillStyle = T.outside;
          ctx.font = `700 ${font}`;
          ctx.fillText('Rooms', margin, keyTop + keyHeader / 2 - 2 * ui);
          ctx.font = font;
          entries.forEach((text, i) => {
            const col = Math.floor(i / keyRows);
            const r = i % keyRows;
            ctx.fillText(text, margin + col * (colW + colGap), keyTop + keyHeader + r * rowH + rowH / 2);
          });
        }
        ctx.restore();
      };
      return { height, draw };
    }

    /** One sample in the key of an exported map: a room, hallway, wall, door, locked or secret door, entrance or stairs. */
    _drawSwatch(ctx, kind, x, y, w, h, ui) {
      const T = this.theme;
      ctx.save();
      ctx.lineWidth = ui;
      const outline = (rx, ry, rw, rh) => {
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = T.outside;
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.globalAlpha = 1;
      };
      if (kind === 'room' || kind === 'hall') {
        ctx.fillStyle = kind === 'room' ? T.roomFloor : T.hallFloor;
        ctx.fillRect(x, y, w, h);
        outline(x, y, w, h);
      } else if (kind === 'wall') {
        // a wall line across a strip of room floor
        ctx.fillStyle = T.roomFloor;
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = T.wall;
        ctx.fillRect(x, y + h * 0.36, w, h * 0.28);
        outline(x, y, w, h);
      } else if (kind === 'door' || kind === 'locked' || kind === 'entrance') {
        const dw = w * 0.62;
        const dh = h * 0.55;
        ctx.fillStyle = kind === 'entrance' ? T.entranceFill : T.doorFill;
        ctx.strokeStyle = kind === 'entrance' ? T.entranceStroke : T.doorStroke;
        ctx.lineWidth = 1.5 * ui;
        ctx.fillRect(x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
        ctx.strokeRect(x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
        if (kind === 'locked') this._drawLock(ctx, x + w / 2, y + h / 2, h * 0.55, ui);
      } else if (kind === 'secret') {
        // a wall line across a strip of room floor, with the S written on it
        ctx.fillStyle = T.roomFloor;
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = T.wall;
        ctx.fillRect(x, y + h * 0.36, w, h * 0.28);
        outline(x, y, w, h);
        ctx.font = `700 ${h * 0.95}px Georgia, 'Times New Roman', serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(3, h * 0.3);
        ctx.strokeStyle = T.labelHalo;
        ctx.strokeText('S', x + w / 2, y + h / 2 + 0.5);
        ctx.fillStyle = T.label;
        ctx.fillText('S', x + w / 2, y + h / 2 + 0.5);
      } else if (kind === 'stairs') {
        const dw = w * 0.62;
        const x0 = x + (w - dw) / 2;
        ctx.fillStyle = T.roomFloor;
        ctx.fillRect(x0, y, dw, h);
        ctx.strokeStyle = T.arrow;
        ctx.beginPath();
        for (let i = 1; i <= 4; i++) {
          ctx.moveTo(x0 + dw * 0.15, y + (h * i) / 5);
          ctx.lineTo(x0 + dw * 0.85, y + (h * i) / 5);
        }
        ctx.stroke();
        ctx.strokeRect(x0, y, dw, h);
      } else if (kind === 'found') {
        this._drawSecretSpot(ctx, x + (w - h) / 2, y, h);
      } else if (kind === 'hidden') {
        this._drawChest(ctx, x + w / 2 - h * 0.28, y + h * 0.24, h * 0.56, h * 0.52);
        this._drawHiddenBox(ctx, x + (w - h) / 2, y, h);
      } else if (kind === 'treasure') {
        this._drawChest(ctx, x + w / 2 - h * 0.5, y + h * 0.04, h, h * 0.92);
      } else if (kind === 'encounter') {
        this._drawSwords(ctx, x + w / 2, y + h / 2, h * 0.5);
      }
      ctx.restore();
    }
  }

  DM.DungeonRenderer = DungeonRenderer;
})();
