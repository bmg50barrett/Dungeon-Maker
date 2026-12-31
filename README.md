# Dungeon Drafter

Generates dungeon maps on a 5 ft grid and draws them on screen. No build step, no
dependencies: open `index.html` in a browser. The name sits across the top of the map,
above the dungeon (so it never covers it), in wine, over a 2pt gold rule.

The page is styled in the house style of Duckweed's D&D Tools (see **Look** below), shared with the
[Encounter Roller](https://github.com/bmg50barrett/duckweeds-encounter-roller) and the
[Loot Generator](https://github.com/bmg50barrett/Loot-Generator). Its three typefaces are files in `fonts/`, so the
page looks the same offline. Your dungeons are never sent anywhere.

## Look

The house style is a printed-book look: parchment, ink, and two accents, wine and gold. It lives in two files that
the three tools share: `aeldara.css` (the fonts, both themes as custom properties, the type and strokes, the top bar)
and `aeldara.js` (the theme and the top bar's buttons). This repo holds the originals; the other two tools keep
identical copies, and their tests fail if a copy drifts. `styles.css` holds this page's own rules and writes no
colors of its own.

- **The top bar** across every tool: the house name (Duckweed's D&D Tools), links to all the tools (the one you are
  in is underlined in gold), and the theme. On a narrower window the tools go on a line of their own. Opened as a file from a folder that holds the repos side by side,
  the links go to the sibling folders; otherwise to the GitHub Pages sites.
- **Two themes**, chosen in the top bar: **Parchment** (the default) and **Lamplight**, for a dim room: leather and
  gilt. Parchment: paper `#f4ecd9`, ink `#2a211b`, wine `#6b1f1a`, gold `#b0843a`, tint `#e9dcbf`, tint 2 `#efe4cb`,
  muted `#5b4a3a`, write-in lines `#a89276`. Lamplight (`[data-theme="dark"]`): paper `#1f1814` on a `#1c1612` ground,
  ink (bone) `#ede2c9`, headings in gilt `#d7b26c`, gold lines `#b8904a`, fills in deep wine `#7d2a22` with bone text
  `#f3e6cc`, tint `#2a211a`, tint 2 `#34281f`, muted `#b9a78c`, write-in lines `#7d6a55`. The choice is remembered
  on this device under one key for all three tools (`duckweed.theme`), and set before the page is drawn, so there is
  no flash of the wrong one.
- **The map follows the theme** while its colors are one theme's ready-made set: Parchment's usual colors, or
  Lamplight's Night background, Umber rooms, Soot hallways, Bone lines, Tobacco grid, Gold doors and Rust entrances
  (`DM.themeColors`). Pick any color yourself under Colors and the map keeps your colors in both themes; Reset
  colors goes back to the theme's set. The PNG matches the picture on screen; the printout does too, but
  leaves out the background round the dungeon.
- **Type**: IM Fell English SC for the title, column headings and the main buttons; Crimson Pro for everything
  else; IM Fell English italic for hint lines. The fonts are files in `fonts/` (Latin letters only; anything else
  falls back to Georgia). They are open fonts (SIL Open Font License); each license is beside its font.
- **Rules of the house**: square corners everywhere, no all caps (small caps instead), no shadows. A column or
  section heading has a 1pt gold rule under it, the title a 2pt one. The map sits in a double gold frame
  (a 1.5pt line, then a 0.5pt line 5pt inside it). The segment chosen in a choice and Random Seed are filled
  (wine, or deep wine with bone text in Lamplight); Generate Dungeon is filled gold with dark text; a chip that is on shows a gold
  diamond; color swatches are square with a gold outline on the one chosen; a dropdown is an input's square box with
  a triangle, drawn in CSS. Every input, dropdown and button is 44px tall. The brand has no icon set, so the little
  shape pictures on the chips are hidden: the diamond is the only mark.

## Inputs

| Input | Range | Meaning |
|---|---|---|
| Building | On / Off (default Off) | At the top of the Layout column. On: the dungeon is laid out like architecture, with a neat outline cut into rooms that share walls; see *Building mode* below. Two dropdowns appear under it, Footprint and Circulation. While it is on, Overall layout, Room spacing, Room shapes, Connections and Hallway types are switched off (and tinted) |
| Overall layout | A dropdown: Random / Cathedral / Ring / Spiral / Gauntlet / Radial / Main St. / Square / Long / Wide (default Random) | The shape the dungeon as a whole leans towards; see below. Hover over it (or focus it) and a tip says what the one chosen does |
| Room count | 1-99 | Number of rooms |
| Average room size | 1-999 | Mean room area, in grid squares (1 square = 5 ft x 5 ft) |
| Minimum room size: width and length | 1-30 each (default 3 x 3 on the page and for Claude) | The least a room can measure across the map (width) and up and down it (length): 3 x 8 means every room is at least 3 wide and 8 long. 1 x 1 means no minimum (and is what the generator uses when a program leaves the minimum out) |
| Room size variance | 0-100 | Standard deviation of room area, as a % of the average |
| Room shapes | at least one on (default on the page: Rectangle and Chamfered) | Which shapes rooms may take: rectangle, chamfered, L, T, U, H, Z, plus. Switch each on or off; rooms pick at random among the ones that are on, and every shape that is on is used by at least one room (given rooms enough, and one big enough for it) |
| Room spacing | A dropdown: Compact / Normal / Spread (default Compact) | In the Layout column. How far apart rooms are; see below. Compact rooms can share walls and rooms a hallway joins are at most 4 squares apart; Normal rooms are 1-6 apart and never touch; Spread rooms are 2-12 apart and never touch. Long Straight hallways are the exception to the furthest gap: they keep their own, longer length |
| Label position | Inside / Outside (default Inside) | Where room numbers are drawn: on the room's middle square, or just beyond one of its walls without overlapping any room (see below). A display option: it changes at once, without regenerating |
| Levels | 1-20 (default 1) | In the Layout column. How many floors the dungeon has; see *Levels and stairs* below |
| Stairs between levels | 1-10 (default 1) | In the Layout column. How many stairs join each floor to the one below it. Only matters with more than one level |
| Entrances | 1-10 (default 1) | External entrances into the dungeon (on level 1 only, when there are several levels) |
| Entrances on outer edge only | On / Off (default On) | On: every entrance is a door in the outer wall. Off: entrances can be in any room (see below) |
| Connections | A dropdown: Hallways / Doorways | How most rooms are joined |
| Connection randomization | 0-100 (default 14) | % chance that a connection uses the other type. 14 is about 1 in 7; 0 never mixes; 50 is an even mix; 100 flips every connection |
| Hallway types | short, spine, curly, branching (default on the page: Short Straight (`short`), Long Straight (`spine`) and Branching) | Which kinds of hallway may be built; see below. At least one of short, spine and curly must be on wherever hallways can occur at all. Every type that is on is used at least once in the dungeon: the builder favours a type that has not turned up yet, and builds the dungeon again (a few times, from other numbers) if one still has not. This holds where hallways can occur at all and the dungeon has hallways enough; a Gauntlet has no spines, and Radial and Main St. have few hallways, so they cannot always manage it |
| Hallway width | Whole number 1–10 (default 2, so 10 ft) | How many squares across the generated hallways are. A wide hallway is a band that many squares across, with a full square at each bend; rooms still open onto it through a single door square, as before. The spacing rules stay the same, so the dungeon simply comes out bigger, and at wide settings a small or tightly packed dungeon may fit fewer rooms than asked for (the page says so). Hallways you draw yourself in Edit mode, or add with the MCP server's `edit_dungeon`, are always 1 wide. The page started at 1 until November 2026 (link version 1); a link from before then leaves the width out and still builds 5 ft hallways (see *Share and export*) |
| Doors | A dropdown: None / Less / More / All (default All on the page) | How many openings, from hallways into rooms and between two rooms that share a wall, have a door rather than an open archway: none, about 1 in 3, about 2 in 3, or all. Entrances from outside always have a door. Links from version 7 and earlier, when this was only about hallways, keep a door between every two rooms (`dway=1` in a link keeps that for a dungeon built from one). Changing it only adds or removes doors: with the same seed the rooms and hallways stay put |
| Double doors | A dropdown: None / Less / More / All (default Less). Greyed out, and not used, while Hallway width is 1 | For hallways 2 or more squares wide: how many of their openings into rooms are two squares wide: none, about 1 in 3, about 2 in 3, or every one where two fit. With a door it is a double door, two doors side by side; without one (see Doors) it is a wide open archway, so this counts even with Doors on None. Both squares always join the hallway to the room (an opening where a second square would open onto rock, another room or another doorway stays single). Changing it changes only which openings are double: with the same seed everything else stays put. `dbl` in links (left out when Less). Links made before it came in (link version 3 and earlier) build no double doors, as they did then, and links from version 6 and earlier keep their open archways 1 square wide (`arch=1` in a link keeps that for a dungeon built from one) |
| Seed (optional) | any text | Same inputs + same seed = identical dungeon. If the box is blank when you press **Generate Dungeon**, the seed that was used is put in the box, so you can keep it, change it or share it; the next Generate then rebuilds that same dungeon, so clear the box (or use **Random Seed**, which ignores whatever is in the box, builds a new dungeon and puts its seed in the box) for a new one. The first dungeon, drawn when the page opens, does not fill the box |

Room areas follow a normal distribution centred on the average. A room cannot be
smaller than one square, which would nudge the mean upward at high variance, so the
distribution is shifted to keep the mean on target. The standard deviation of what you
actually get is slightly below the nominal value at 75-100%.

**Minimum room size** sets a floor on a room's width (across the map) and length (up and
down it), the size of its bounding box, so an L or a T is measured across its whole
extent. Rooms are never turned to fit: 3 wide x 8 long means at least 3 across and 8
down, so every room is tall rather than wide at the minimum, and 8 x 3 gives the
opposite. Set both to the same number for rooms that can be either way round. If the
average room size is smaller than width x length (an average of 5 with a minimum of
5 x 5 = 25 squares), rooms are built around width x length instead, and the variance
percentage is taken of that. The average is still held, and no room is ever below the
minimum, so there is little room for variation when the average is at or just above
the minimum: nearly every room is exactly the minimum size, with a few larger (the real
mean ends up about 4% above at 30% variance, 20% above at 100%). The variance only
spreads rooms out once the average is comfortably above width x length. Very lopsided
minimums (1 wide x 15 long) leave little choice: a room 1 wide can only be a strip, and
any other shape needs a wider box than its area calls for, so those rooms average
larger than asked. Hallway lengths follow the size rooms are built around. A minimum of
1 x 1 changes nothing.

### Building mode

Building mode makes a dungeon that looks like a building: a keep, a temple, a manor, a monastery. The other layouts place
rooms one at a time with rock between them. A building works the other way round: it starts from the outline and carves it
into rooms, so the rooms share walls and the outside is a neat shape.

- **Footprint** is the outline. *Rectangle* is a plain rectangle, square to about 2:1, and it can come out either way round.
  *Courtyard* is a ring of rooms round an open courtyard; the courtyard is drawn and numbered as a room of its own.
  *Random* picks one of the two.
- **Circulation** is how you get from room to room.
  - *Corridors*: straight corridors with rooms off both sides. Round a courtyard, this is a cloister (a corridor running
    all the way round it), and the rooms open off the cloister.
  - *Great hall*: one big room that most others open off. Round a courtyard, the courtyard itself plays that part.
  - *Room to room*: no corridors at all; rooms open into one another.
  - *Mix*: a corridor leading to a great hall at one end. Round a courtyard, the cloister runs round three sides, and the
    rooms on the fourth (south) side open straight onto the courtyard.
- Almost all of the outline is floor. A few inner pieces are left as solid stone (pillars of masonry, or a space nobody can
  reach), but never on the outer wall, never as thin slivers, and never in a way that cuts any room off.
- Rooms are rectangles. Room count, average room size, minimum room size, size variance, hallway width, doors,
  connection randomization (more of it means more extra doorways between neighbours) and the entrance settings all work as
  usual. Overall layout, room spacing, room shapes, connections and hallway types are set by Building mode itself.
- Entrances are doors in the outer wall, spread round it. With *Entrances on outer edge only* off, later entrances can be
  stairs inside a room, as usual.
- **Levels**: every level of a building has the same outline, stacked one above the other, and the stairs line up. Only
  level 1 has the open courtyard; on the levels below, that space is a great hall instead. Stairs never go in the courtyard.
  **Generate Level** (and the MCP server's `regenerate_level`) keeps the outline too.
- Small buildings fall back to simpler circulation and say so: a courtyard needs at least 5 rooms (it builds a plain
  rectangle with fewer), and corridors need at least 8 (with fewer it builds a great hall, or room to room).
- A shared link keeps it (`bld=1`, plus `fp=` and `circ=` when they are not the defaults), and the saved settings record
  it as `building`, `footprint` and `circulation`. A dungeon made without it carries none of these, so older dungeons and
  links are unchanged.
- Edit mode works on a building like any other dungeon. It does not hold you to the outline: a room you move or add can
  stick out of it.

## The map

- Rooms are sets of whole grid squares, so every wall is a straight horizontal or
  vertical line with its corners on grid vertices, and every corner is 90 degrees
  (inside) or 270 degrees (outside). Shapes: rectangle, L, T, U, H, plus, Z/step,
  chamfered, each of which can be switched on or off (**Room shapes**). Shapes come
  in any rotation. No holes, no pinch points.
- A shape is only offered to a room big enough to look like it (an L needs 5 squares,
  an H 7, a plus or Z 10, a chamfered room 16). If every shape you left on is too big
  for a small room, that room is a plain rectangle and the summary says how many were.
  Rectangles are the one shape that fits any size, so with only a large shape on, a
  dungeon of tiny rooms is mostly rectangles.
- **Overall layout** (Layout column, ahead of Rooms) leans the whole dungeon towards a familiar
  shape. It is a *bias*, not a rule: the generator prefers places inside the shape, and gives ground a
  little at a time when it cannot find room, so a layout never costs a dungeon any of its rooms. How big
  the shape is follows from the room count, the room size and the Room spacing, so it fits what you ask
  for. The first room goes at the middle of the shape (on the circle, for a ring), and the rest grow
  out from it as usual.

  | Layout | The shape |
  |---|---|
  | Random | No shape: rooms grow outward in any direction (the way the generator always worked, and the same dungeons as before for a given seed) |
  | Cathedral | A Latin cross: a long nave up and down the map crossed by a shorter transept nearer the top, the rooms in a line along both |
  | Ring | The rooms are put in order round a circle with an empty middle, a courtyard. When the last room comes round near enough to the first, one more connection joins them, a doorway where they share a wall or else a short hallway (so a ring is the one place hallways run in a circle). It closes in most dungeons, not all: if the ends do not come close enough, it is left open like a C. With Short hallways switched off it closes by a doorway or not at all |
  | Spiral | The rooms are put in order along a curve that winds outward from the first room, each chained to the one before, so the dungeon ends in a tip on the outside. The first two entrances are at the two ends: one in the tip's room and one in the room where the spiral began (any more are placed by the usual rules). The middle of a spiral is usually walled in by its own turns, so with *Entrances on outer edge only* on, a middle room with no outside wall cannot host an entrance and the second one is placed by the usual rules instead; with it off, that room gets a stairway |
  | Gauntlet | One chain: every room is joined only to the one before it and the one after, laid out as a snake that runs along the map and turns back at the end of each row. There are no spines or loops, and Long Straight is ignored. With Branching off a hallway never serves a third room; with Branching on, a hallway can fork to a side room, a dead end of one room and no more, while the path goes on (the last room is always the end of the path). If no other hallway type is on, Short Straight is used. The first two entrances are at the two ends, one in the first room and one in the last (any more are placed by the usual rules) |
  | Radial | A wheel: the biggest room is the hub in the middle, and every hallway starts at it. Up to four long straight spines leave by different sides of the hub (more rooms, more spokes) with the other rooms along their sides, so every other room is on a hallway that comes from the hub and there are no doorways between rooms. It works best with Long Straight on; with Branching off only spines take rooms along their sides, and with neither Long Straight nor Branching every room gets a spoke of its own (so a large dungeon may crowd the hub). Where the settings allow no hallway at all, rooms are doorways off the hub instead |
  | Main St. | One very long straight hallway across the middle, running up and down the map, with the rooms opening straight onto it along both sides and some on short straight branches (alleys) off it. The street's length grows with the number of rooms (it can be over a hundred squares for a big dungeon); the whole dungeon is a single hallway with branches. The street is a spine, so it needs Long Straight switched on (and at least three rooms) to be long: without it the first hallway is an ordinary one, with the rooms along its sides; with Branching off there are no alleys. There are no doorways between rooms, except that where the settings allow no hallway at all the rooms come in a row of doorways |
  | Square | Packed into a square: as broad as it is long, and fuller than Random |
  | Long | Tall and narrow: two to three times as long up and down the map as across |
  | Wide | Wide and shallow: two to three times as long across the map as up and down |

  Everything else works the same: Room spacing, hallway types, doors and entrances are all kept to.
  A tiny dungeon (a few rooms) is too small to show much of a shape. Choosing a layout changes the dungeon
  for a given seed; Random does not.
- **Room spacing** (Layout column) sets how far apart rooms are. A *gap* is the number of
  empty squares between two rooms, in a straight line: rooms that touch are 0 apart, and a
  room at another's corner counts as touching.

  | Spacing | Closest | Furthest (rooms a hallway joins) |
  |---|---|---|
  | Compact | 0: rooms can share a wall | 4 |
  | Normal | 1 | 6 |
  | Spread | 2 | 12 |

  **A door overrides the closest rule.** Two rooms joined by a doorway share a wall (the door is
  in it), in every spacing. Every other pair of rooms keeps the closest gap, so in Normal and
  Spread rooms only touch where a door joins them. A room is placed against a room it is
  joined to by a door, never against one it is not. (A room that touches its parent can still
  have its own gap to every other room.) Compact has no closest gap, so any rooms may touch.
  The furthest rule holds for rooms that a hallway joins: every room a hallway serves is within
  it of another room that hallway serves. **A spine is the exception**: it is a long straight
  passage by nature (8-20 squares at the default room size), so the rooms at its ends are as far
  apart as the spine is long, whatever the spacing. (Its closest gap still applies.) Held to 4 or 6
  squares, a spine left too little room for the rooms along its sides, and a dungeon of only
  spines and branching fell back to doorways.

  The furthest rule shortens hallways that would be longer: a short hallway is cut to
  fit (2-4 squares at Compact, up to 6 at Normal), a spine is not (it keeps its own 8-20), and a curly hallway shrinks its runs and jogs to fit (at Compact it is two jogs of
  one or two squares). Long Straight hallways are always straight. This applies on top of the scaling with room
  size below, so a larger room no longer means a longer hallway beyond the limit.
- Doorways join rooms that share a wall. Each is a door or an open archway, as set by **Doors**.
- Hallways are 1 square wide and may bend, but one hallway can serve **many rooms**: a
  room can sit at each end, along either long side, or at the end of a branch that
  forks off the hallway. Some hallways run long and straight so that rooms line up
  along them. Every room's entrance into a hallway is a door or an open archway, as
  set by **Doors**; into a hallway 2 or more squares wide, some openings are two squares wide
  (**double doors**, or a wide archway where there is no door), as set by **Double doors**. A hallway can bend round a room that is in its way, but it
  is never allowed to be more than 1.5 times as long as the direct gap it crosses (plus
  4 squares), so no hallway wraps round the dungeon to reach a room that is close by; a
  room that cannot be reached more directly is placed somewhere else. Curly hallways wind
  on purpose and are not held to this.
- **Hallway types** are switched on and off like room shapes. Three are ways of
  starting a new hallway from a room, picked at random among the ones that are on
  (short 40, spine 40 and curly 20 parts in 100, shared out again when one is off):
  - **Short Straight** (`short` in links and the MCP server): a short straight passage, always shorter than a Long Straight
    one (2-7 squares at the default room size, cut to fit the Room spacing: at most 4 at Compact, 6 at Normal). The one that
    closes a Ring is straight when it can be, and bends only where no straight one fits. Links made before this change
    (link version 2 and earlier) still build their short hallways as they did then, when they could end a few squares off
    to one side and bend round what was in the way (`bend=1` in a link keeps that for a dungeon built from one).
  - **Long Straight** (`spine` in links and the MCP server): a long straight passage (8-20 squares at the default room size, whatever the Room
    spacing; a crowded dungeon may stretch one by up to half as long again) with rooms lined up along its
    sides, so it serves several rooms. **Every spine serves at least 3 rooms**, whatever else
    is on, Branching included: the two rooms it joins and at least one more along its side.
    A spine is built together with its third room, and if no room fits along a candidate
    spine, that spine is not built at all (so a spine is never a plain two-room hallway).
    The last room of a dungeon can only join an existing spine, never start one; with Long Straight
    the only hallway type on, that room is now and then reached by a doorway instead, when
    no spine has space beside it. Other rooms then hang along the spine's sides as usual
    (about 4 rooms per spine with only Long Straight on). In a dungeon that is mostly doorways
    there are few hallway connections to go round, so it has fewer spines.
  - **Curly**: a winding passage that jogs sideways two or three times, so it has at
    least four bends. It runs about 15-20 squares in all at the default room size with Spread
  spacing (shorter at Normal and Compact, where it still keeps its four bends).
  - **Branching**: hallways can fork (a branch is itself a short, spine or curly passage,
    whichever are on), and rooms can hang off the side of **any** hallway, not just a
    spine, so short and curly hallways can serve 3 or more rooms too. With it off, a hallway
    that is not a spine joins exactly two rooms.

  Hallways never loop: they only ever lead to rooms that are not connected yet, so if
  every connection is a hallway there is exactly one route between any two rooms. (There
  is no Loops type to switch on.) The one exception is the closing connection of a **Ring** layout.

  Doorways are not a hallway type: they are chosen with **Connections**. With every
  connection a doorway (Doorways at 0%, or Hallways at 100%) no hallway is built, so the
  types are not used. If a dungeon is crowded and the type it asked for does not fit,
  the other connection type is used as a last resort, but hallways built then still keep
  to the types that are on.
- Hallway lengths scale with room size, so the dungeon looks the same at any scale:
  at the default 30 squares a hallway between two rooms is 2-8 squares (8-20 for a long
  straight one); at 3 squares it is 1-3, and from about 270 squares up it stays at 6-24 (3x). The
  scale follows the room's side (the square root of its area) and stops at 0.3x and 3x.
  Each straight run of a curly hallway scales the same way (2-4 squares at the default).
  The figures for short hallways are before **Room spacing** caps them (4, 6 or 12 squares between rooms);
  spines are not capped.
- A few extra doorways are added after the rooms are joined, between rooms that share a
  wall, so some dungeons have a circuit. (Only doorways: hallways never make one. Rooms only
  share a wall where a doorway joined them, so at Normal and Spread there are none to add.)
- Entrances are labelled E1, E2... With **Entrances on outer edge only** On they are
  doors in the outer walls, spread as far apart as possible, with an arrow pointing
  into the dungeon. A wall is on the outside only if a straight line out from its door,
  away from the room, runs to the edge of the map without crossing any room or hallway.
  A door that opens into a pocket between rooms, even one that winds round to open
  ground, is not on the outside.
- With it Off, entrances are spread over the whole dungeon and can be in any room. A
  room with a wall on the outside (by the same line test) still gets a door and arrow.
  A room buried inside the dungeon gets a **stairs** marker on its floor (a stairway or
  shaft to the surface) instead, kept clear of doorways. How many are stairs depends on
  how many rooms are buried: about 1 in 8 for a typical 14-room dungeon.
- Rooms are numbered breadth-first starting from E1's room.
- **Label position** (Display column) chooses where each room's number is drawn. **Inside**
  puts it on the square nearest the room's middle that has floor on all eight sides, so in an L or T
  (where the middle can fall beside a notch) it still never sits against a wall, centred on that square
  (a room too narrow for any such square gets the best one it has, and its number spills over the walls).
  Every number is the same size, 1.25 squares high, whatever the room. **Outside** moves it just beyond one of the room's
  walls, in the gap between rooms, and never on top of any room (its own included). Each
  number goes on the nearest free wall, preferring the top and the side facing away from
  the middle of the dungeon, and keeps clear of other numbers, hallways and the arrows
  and labels of entrances where it can. If the only free place is a few squares from the
  wall, a thin line joins the number back to it. A room with no free place within reach
  keeps its number inside. This only changes how the map is drawn, so it applies at once
  without regenerating, and the map refits so the outside numbers are not cut off.
- **Hatched edges** (Display column, on to start with) draws short pen strokes in the rock along the walls, as on a
  hand-drawn map, in the Lines and text color. Points are scattered at random, never closer than half a square, and each
  gets a few parallel strokes at an angle of its own, cut off where the next point's begin (`src/hatch.js`; the method is
  the one [Watabou describes](https://www.patreon.com/watawatabou/posts/hatching-in-1pdg-31716880) for One Page Dungeon).
  The way in to an entrance is kept clear. The same map always gets the same strokes. It only changes how the map is
  drawn, so it applies at once, and the picture and printout have it too.
- **Cave walls** (Display column, off to start with) draws the walls and floors as a cave has them: wavering, with rounded
  corners (`src/cave.js`). Only the drawing changes: rooms, hallways, doors and stairs keep their squares, and the walls run
  straight at every door and round stairs. The same map always gets the same walls. It goes well with Hatched edges, and
  like it applies at once and is in the picture and printout.
- **Colors** (Display column) has a row for each kind of thing on the map, each with four
  ready-made colors and a free color picker (the dashed square with a plus on the end; once you use
  it, it shows your color). The ready-made colors are the brand's own. The first one in every row is the
  default, which is the parchment look: Background Parchment `#f4ecd9`, Rooms Ivory `#fbf7ec`, Hallways Clay
  `#e2d2ae`, Lines and text Ink `#2a211b`, Grid Faded `#a89276`, Doors Gold `#b0843a`, Entrances Wine `#6b1f1a`.
  The legend on the map follows the colors, and **Reset** puts them all back. The
  rows:

  | Row | What it colors |
  |---|---|
  | Background | the paper behind the map, and the halo round the entrance labels |
  | Rooms | room floors (room numbers and the scale bar sit on a slightly see-through copy of it) |
  | Hallways | hallway floors |
  | Lines and text | walls, room numbers, the lines tying an outside number to its wall, the scale bar |
  | Grid | the 5 ft grid, fainter on bare ground and stronger on floors |
  | Doors | doors between rooms and hallways: the picked color, with a darker outline worked out from it |
  | Entrances | the arrow, its E1 label, the stairs marker, and the entrance door mark (a lighter shade, with a darker outline) |

  A color is one value, `#rrggbb`; the colors that go with it are worked out in
  `src/palette.js`. Colors are remembered between visits (see Remembered settings).
- Controls: scroll to zoom, drag to pan, double-click (or press **F**) to fit the map. The **+**, **−** and **Fit** buttons are only shown on a touch screen, which has no scroll wheel.
- **Edit mode** (the **Edit** button at the top right of the map). Click it to start editing
  doors, hallways, rooms and stairs, and click it again to stop. While it is on, the button stays pressed in, the map has a
  coloured frame, and the Edit menu opens under it, down the right side of the map: the tools, then
  **Room names** and **Encounters**, which open a list over the left of the map (the tools for treasure, secrets and encounters are under Treasure and secrets, and Encounters, below). Leaving edit mode closes an open list. Leaving edit mode keeps the edits,
  and turning it on again starts on **Doors**. The line under the map
  gives the controls of the picked tool, for a mouse or for touch. What an edit did takes its place for six seconds. **Keys:** **E** turns Edit mode on and off, and in Edit mode **D**
  picks Doors, **H** Hallway, **R** Room and **S** Stairs (only with several levels). They are ignored while you type in a
  box, with Ctrl, Cmd or Alt held, and in the All view. **Escape** goes back one step at a time: it drops a drag, closes an open
  list, puts the tool down (a drag then pans), and with nothing else left turns Edit mode off.
  - **Doors.** Adds, changes and removes doors, with the same controls as the other tools. Every door between rooms (and
    hallways) has a ring round it, so a doorway with no door in it can be seen too.
    - **Add:** **click a wall that has no door**; hovering one draws a heavy line along it and the tag says what a click
      will do. If a hallway is beside the wall, the door opens into it; if another room is, the two rooms get a doorway
      between them; and if nothing is beside it, the door is an **entrance** from outside (level 1 only, and only in an
      outer wall that is not shut in: a line straight out from it must leave the map without meeting a room or hallway).
      A wall that cannot take a door is drawn dashed and the tag says why. The new door is a plain one.
    - **Change:** **click a door** to change it to the next state: door, locked door (a padlock on it), secret door (the
      wall stays solid, with an **S** on it), no door (the wall is left open, with nothing in the gap), then back to a plain
      door. Hovering a door names what it is now. Entrance doors (the ones with arrows) are not changed by a click.
    - **Remove:** **right-click a door** (on a touch screen, press and hold) to remove it altogether: whatever kind it was,
      an archway too, the opening is gone and the wall is solid there again (no ring, no gap). A hallway it led into stays,
      as a dead end if it was its only way in (the dungeon is not checked for rooms that can no longer be reached), and a
      doorway joining two rooms is gone. Right-clicking an entrance removes it too (the dungeon keeps at least one).
    - Hold the **middle button** and drag to pan. A left drag still pans with this tool as well (a click that wobbles a few
      pixels is still a click), which is how a touch screen pans. A quick double-click on a door is for the door, not Fit.
      The legend names locked and secret doors only while the map has some.
  - **Hallway.** Draws and deletes hallways. **Draw:** press and drag over the squares you want as hallway; a dashed preview follows the
    pointer, and the squares go in when you let go. Esc cancels a stroke that is still down. Dragging does
    not pan with this tool: hold **Space** while you drag (or use the middle mouse button) to pan. On a
    touch screen there is no Space key, so switch to **Doors** to pan, and back to draw (the zoom buttons
    and **Fit** work with any tool).
    - **Delete:** **right-click** a hallway (on a touch screen, press and hold; the browser's own menu stays away). Hovering a
      hallway picks out one **stretch** in red, with a tag: the squares between one junction and the next, or up to a dead
      end. A *junction* is a square with three or more hallway neighbours, or a side door into a room. The stretch goes
      with its doors, and what is left is re-counted, so deleting a junction can split one hallway into several. A whole
      hallway can be removed this way, generated ones included. Room numbers are not renumbered after a hallway edit.
    - **Branching.** Squares that touch are one hallway, so a stroke that starts on, crosses or ends next to
      a hallway joins it, and a stroke from the middle of a hallway is a branch. Strokes that touch nothing
      are fine too: a hallway may be a dead end and serve no rooms at all.
    - **Rooms.** Where a stroke ends against a room's wall (or runs on into the room) it makes an opening into
      that room, and the opening follows the generator's **Doors** setting: with *All*, every new
      opening has a door; with *None*, every one is an archway; in between, some are. The ring in the preview
      shows each opening that will be made, and the chance is worked out from the seed and the spot, so the
      preview is what you get. Running *along* a wall opens nothing. Room squares cannot be drawn on (a
      stroke through a room simply skips it), and neither can the square just outside an entrance door.
      The new openings can then be changed with the **Doors** tool like any others.
    - **The map grows to fit.** A stroke past the edge makes the map bigger (up to 1200 squares across),
      and the picture does not jump when it does. Deleting what was drawn out there shrinks it again.
  - **Room.** Draws, moves, expands and deletes rooms, by where the pointer is. Hovering a room turns it red and the tag
    says what the buttons will do; the hand cursor replaces the cross-hair.
    - **Draw:** drag (left button) over empty squares, from one corner to the opposite one. A dashed rectangle follows
      the pointer, with its size in squares and feet, and the room goes in when you let go (a click alone makes nothing).
      Every square it covers must be empty (no room, no hallway, and not the square just outside an entrance door); a
      room can be up to 60 squares across, and the map grows to fit, as for hallways. The new room gets the next number
      and has no doors: draw a hallway to it, or let one end against it.
    - **Move:** drag a room. A ghost shows where it will land and the tag says how many doors will go. Its doors go with
      it where a hallway (or the room a doorway joins) is still against them; the others are taken away, as are entrance
      doors that would no longer be in an outer wall. It cannot land on another room, on a hallway, or on the square in
      front of an entrance, cannot leave the dungeon with no entrance, and cannot carry stairs (remove them first).
      Hallways stay where they are.
    - **Expand:** hold **Shift** and drag (left button) a rectangle that starts in the room, or that starts outside and
      reaches into it. The squares of the rectangle are added to the room when you let go, so a corner-to-corner drag widens
      it and a smaller one adds an alcove or makes an L. 
      **Join:** a rectangle that covers squares of two rooms or more makes them one room, with everything between them in the
      rectangle. The lowest number stays, with that room's name (or the other's, if it has none) and encounter; the doors,
      entrances and stairs of all of them are kept, doorways between them go, and the rooms after are renumbered. If the join would delete more than a
      number and a name (the encounter or loot of a room taken in, or an entrance left without an outer wall), a box says what and asks
      **Continue** or **Cancel** first. Hallway squares it covers become part of the room: the doors move out to the new
      wall, a hallway that is cut opens into the room at each end, and another room's door into it becomes a doorway between
      the two rooms. An entrance moves out with its wall too, and goes if that is no longer an outer wall (the last one cannot
      go). The room keeps its number, name and stairs, and can be up to 60 squares across.
    - **Delete:** right-click a room (on a touch screen, press and hold; the browser's own menu stays away). The room
      goes with its doors, its entrances and any stairs in it, and the rooms after it are renumbered so the numbers stay
      1 to N. Hallways stay (as dead ends if they led only to that room). The dungeon keeps at least one room and one
      entrance, and each pair of levels at least one stair; the tag says why a room stays.
    - Esc cancels a drag; hold **Space** (or use the middle mouse button) to pan. A room can be expanded but not made
      smaller: for that, draw a new one and delete the old.
  - **Stairs** (only with several levels). While this tool is picked, a faint copy of the level below lies over the
    map (the level above on the last level, or while **Shift** is held), so you can see where rooms overlap and
    stairs can go. It is never in a picture or a printout. Hover a room square: it lights up if stairs can go there, and the tag says
    what a click does. **Click** to put stairs *down* to the next level (on the last level, up to the one above;
    **Shift-click** goes the other way). A square works when it is a room square on both of the levels the stairs
    join, with no door, opening or entrance on it and no other stairs. **Click stairs to remove them**; each pair of
    levels keeps at least one, so every level can be reached. A new stair gets the next free letter. To move stairs,
    remove them and add new ones (the MCP server's `move_stair` keeps the letter).
  - The edits are made to the dungeon on the page, so **Picture (PNG)**, **Data (JSON)** and **Print**
    have them (the picture never shows edit mode's rings or a stroke's preview), and the results in the
    Export column (hallway count, footprint and so on) follow them. **Copy link** does not: a link holds
    the settings and rebuilds the dungeon from them, so it gives the doors and hallways the generator made;
    the status line under the share buttons says so once something has been changed.
  - **Undo and Redo** (the counter-clockwise and clockwise arrow buttons left of Edit, or **Ctrl+Z** and **Ctrl+Y**; **Ctrl+Shift+Z**
    also redoes; **Cmd** on a Mac). Each change is a step: a door changed, a hallway drawn or deleted, a room drawn, moved or deleted, stairs added
    or removed, a room named (typing in one box is one step, kept when you leave the box), the room names
    cleared, a level built again. Undo puts the dungeon back as it was before the last step and Redo makes it again;
    the buttons are greyed out when there is nothing to do, and hovering one says which step it would take. A new
    change after an undo ends what could be redone. The map is put back with its size and place too, so a hallway that
    grew the map is taken back whole, and the picture stays where it was on the screen. They work whether or not Edit
    mode is on, and across levels (the level on the map is kept). The history holds the last 100 steps (fewer on a very
    big dungeon) and is wiped when a new dungeon is built. Ctrl+Z inside a text box is that box's own undo.
  - **Generate Dungeon**, **Random Seed**, **Reset all** and a share link opened in the
    address bar all build a new dungeon, so if a door or hallway has been changed they first ask in a box:
    *"Re-generating the dungeon will lose all edits you made to its doors and hallways. To keep them, save the
    picture or the data first."* **Keep editing** (also Esc, or a click outside the
    box) leaves everything as it was; **Generate anyway** goes ahead. An edit that is put back as it was
    is not an edit, so four clicks on a door, or drawing a hallway and deleting it, and the box does not
    appear. Changing the inputs or the colors, or the Display choices, never builds a new dungeon, so it
    never asks.
- **Helper text is a tooltip.** The notes under the inputs (ranges, what a choice does, how many shapes are on) are tips that appear to the
  right of a field (so they never cover the field below it; under it when there is no room at the right, and on a phone) when the
  mouse rests on it (after a short pause) or it has the keyboard focus, and do not take up room in the column. They
  update as you type. A tip does not cover an error, which stays on show. The status line under the share buttons is not helper
  text and stays a line.
- The inputs are in five columns side by side: **Layout** (the overall layout, room spacing, levels, entrances and the seed), **Rooms** (count, sizes, shapes),
  **Hallways** (connection type, randomization, hallway types, doors, entrances),
  **Export** (the results, share and export, settings) and **Display** (theme, label position, the
  grid and room-number switches, and colors). Display only changes how the map is
  drawn (and, for the theme, the page around it), so it applies at once. Click a
  column's title bar to collapse it into a tab in one narrow bar at the left (the collapsed columns stack there, in the same order) and give the map more room, and
  click its tab to open it again (a collapsed column shows only its arrow and its picture: two rooms for Layout, a room for Rooms, a hallway's two walls for Hallways, a sword for Encounters, an arrow out of a tray for Export, a screen for Display); the open columns stay side by side, in their usual order, beside the bar. Which columns are collapsed is remembered; on a first visit only Layout and Hallways are open. A
  collapsed column opens by itself if one of its inputs has an error. On a narrow
  screen the columns stack and collapse like an accordion.
- **The dungeon's name** is in the top left corner of the map: click it and type (up to 60 characters). Enter, or a click
  anywhere else, keeps it, Esc puts the old one back, and it is one step to undo. It is written over the picture and on each
  page of the printout (with **Legend and details** on), heads the page of room details, and is in the file names
  (`The-Sunken-Crypt.png`), the data, the notes, the title of the page and the share link (`name`). The player version has it
  too, as a title. A dungeon built again (**Generate Dungeon**, **Random Seed**) keeps its name, so nothing asks first; a share
  link brings its own (or none), and **Reset all** clears it. A dungeon with a name is remembered between visits, edited or not.
- The **legend** is a small card in the bottom right corner of the map, not in a column, so it
  stays in view however many columns are collapsed. Click its title to fold it away if it
  is covering part of the dungeon, and again to bring it back. On a phone (a screen under 760 pixels wide) the
  map is a small picture, 60% of the screen high, and nothing lies over it: its buttons (undo, redo,
  zoom, Fit, Edit, and the Edit menu) are in rows above it, and the legend is below it.

## Remembered settings

The page keeps your settings in this browser and puts them back on your next visit:
every input in the Layout, Rooms and Hallways columns (the layout, spacing, counts, sizes, shapes, hallway types, doors,
entrances, the outer-edge switch), the display choices (label position, the grid, room-number
hatched-edges and cave-walls switches) and every color. They are saved as you change them. Which columns are collapsed is
remembered too, separately, and so is the theme (Parchment or Lamplight, under `duckweed.theme`, shared by the three tools). The
theme is about the viewer, not the dungeon, so a share link does not hold it and **Reset all** leaves it alone.

- The **seed is not remembered**: it would make every visit open the same dungeon. The
  first dungeon of a visit is built with a new random seed.
- **An edited dungeon is remembered.** Once you have changed the dungeon (a door, a hallway, a room, stairs, a room name,
  a level built again), the whole dungeon is kept after each change and comes back on your next visit, as you left
  it, instead of a new one; a line under the map says so. A dungeon with a name is kept in the same way. One you have not changed or named is not kept, so a visit still
  starts with a new one. What is kept goes when a new dungeon is built (**Generate Dungeon**, **Random
  Seed**, **Reset all**), which asks first, as always. **Undo and Redo** start empty again after a visit. A share link
  opened in the address bar wins over a kept dungeon, which stays kept until you change something or build a new
  dungeon. It lives under `dungeonMaker.dungeon`; if the browser will not store it (blocked, or full), the page says so
  when you edit, and the picture and the data export are the way to keep it.
- A **share link** opened in the address bar wins over what is remembered, and does not
  replace it: your own settings come back next time you open the page without a link. (Once
  you change something while a link's settings are showing, the whole set is remembered.)
- **Reset all** (the Settings section at the bottom of the Export column) puts every
  input, switch and color back to how the page first comes, forgets what was kept, and builds
  a new dungeon.
- The settings are stored in the browser's `localStorage` under `dungeonMaker.settings`,
  as the same text a share link holds (so they are read as forgivingly: anything that is not
  valid is dropped and the usual value is used). Unlike a link, remembered settings follow the page's starting values: an
  input you changed is kept, and one left at its starting value takes the new one when a starting value changes (so the
  10 ft hallway width reaches settings remembered before it). Nothing is sent anywhere. If the browser
  blocks storage (private windows, a local file in some browsers), the page works as before
  and nothing is remembered. Clearing the site's data forgets them.

## Levels and stairs

**Levels** above 1 makes a dungeon of several floors. Every floor is built from the same settings (room count,
shapes, layout, hallways and so on) with its own random numbers, so each has the room count you asked for, and
every floor is connected inside itself. Level 1 is the top and has the entrances from outside; the floors below
are reached by stairs only.

- Every floor has the same size of map (the largest floor's), and a floor may be slid within it so that its
  stairs line up with the floor above.
- A **stair** is one room square at the same (x, y) on the two floors it joins, away from doors, hallway
  openings and entrances. **Stairs between levels** is how many join each pair of floors; they are spread
  far apart, and each pair of floors chooses its own, so the stairs down from level 2 need not be where the
  stairs down from level 1 land. If a floor has no room for that many stairs, the lower floor is rebuilt a few
  times, then the dungeon settles for fewer stairs and a warning says so (small dungeons often do).
- Rooms are numbered by level and number: room 5 of level 2 is **2-5**. Stairs are drawn as a stair symbol
  with an arrow, down (↓) or up (↑), and a letter that is the same at both ends (↓A on the upper
  floor, ↑A on the lower).
- A room's number keeps clear of the badge of a stair: where its usual place, the middle of the room, would run into one, the number
  goes on the next best square of the room that does not, and goes back to the middle if the stair is moved or removed
  (a room with no such square keeps the middle).
- On the page, tabs above the map pick a level, and **All** shows every level side by side. Clicking a level
  there opens it. Room names are per room, and the legend and key are per level. **Picture (PNG)** and
  **Print** ask what to hold: all levels (a stacked picture, one printed page for each level) or only the
  level on the map.
- **Edit mode works on the level on the map** (doors, hallways and room names, as on one level); pick another level's
  tab and the same tool edits that one. The levels share one map, so a hallway that makes it bigger moves every level
  and every stair with it, and the map shrinks to fit all the levels together. No hallway is given a door into a
  square where stairs lead to another level, and an entrance cannot be put on one. Entrances stay on level 1 (adding
  and removing them is the MCP server's). The **All** view is for looking: Edit mode goes off there. The MCP server's
  `edit_dungeon` takes a `level` too, and has `add_stair`, `move_stair` and `remove_stair` for the stairs, and `add_room`, `move_room`, `expand_room` and `delete_room` for the rooms.
- **Generate Level** (at the right above the map, the first of the three build buttons, before **Generate Dungeon** and **Random Seed**, on a single level's tab) builds the level on the map again from
  other random numbers, and leaves the others as they are. It has the dungeon's settings (room count, layout and so
  on); its rooms are numbered from 1 and have no names. The stairs to the levels next to it stay where they still fit
  on the new floor, and others are placed again on squares that work for both; if the new floor cannot be joined to
  its neighbours, nothing changes. The map is fitted to all the levels afterwards, so it may grow or shrink and move
  every level together. If that level was edited by hand, a box asks first. Like any edit, it is not in a share link
  (the link rebuilds the dungeon from its settings and seed).
- A share link holds `levels` and `lstairs` (stairs between levels), and rebuilds every floor from them.

## Encounters

Encounters put a fight in the rooms, from
[Encounter Roller](https://github.com/bmg50barrett/duckweeds-encounter-roller). The settings are in the
**Encounters** column (after Hallways, before Export; folded away on a first visit), and the **Encounters** button in the Edit menu
on the map opens a panel with what was rolled: each room's encounter, with Reroll, Reroll all and Save as note. Each room gets the roller's
encounter check. On a hit it gets what the roller makes: a themed group of creatures built to the party's XP budget, a find
of loot, and who spots who. A room with an encounter has two crossed swords in red (the Entrances color) beside its
number on the map, and in the legend and the picture's key.

- **The roller is not part of this app.** It lives in its own repo, and the page loads its headless build
  (`dist/encounters.js`) by itself: from a `duckweeds-encounter-roller` folder beside this one when the page is opened from a
  file there, else from the roller's GitHub Pages site (https://encounter.duckweed.dev/). To use
  another copy (offline, or a version you are working on), press **Load encounters.js** in the Encounters column and pick it: this
  browser keeps it and uses it first from then on. The column says so while it does (a copy gets no updates), with **Use the live roller** to go back and **Load another copy**; Reset all goes back too. The copy is dropped only once the live roller has loaded. Without the roller, everything else works as before. The settings are kept, and a dungeon that already has encounters still shows them.
- **Settings** (the Encounters column): Encounters in rooms (on or off; off to start with), Party levels (one per character, like `3, 3, 4`),
  Difficulty (Low, Moderate, High, by the 2024 XP budgets), Chance per room (1 in 6, 1 in 3, 1 in 2, or every room: the
  roller's Wilderness, Dangerous, Treacherous and Certain checks), **Theme** (the
  roller's 2d6 table: **Random monsters**, which has no theme, **Wilderness** (the starting theme), which draws on every
  creature, or one made for dungeons: Crypt or tomb, Underdark caverns, Bandit hideout, Fiendish temple, Monster lair or Arcane
  vault; a link from before Wilderness was the start, which names no theme, still rolls on the roller's Countryside table), **Environment** (where the creatures live: the roller's filtered themes keep to it) and **Creature types**
  (with Random monsters only: tick some to keep the creatures to those types, or use All or None beside the heading; none ticked is every type. Any other theme
  picks its own creatures, so the chips are locked, greyed like the inputs Building mode takes over). Changing a setting does not roll anything: pick the settings, then press
  **Reroll** on a room or **Reroll all** in the Encounters panel to roll with them (switching encounters on rolls a dungeon
  that has none yet). Until then the column and the panel say the settings are not rolled yet. The map never changes.
- **Habitats** and **Creature types** are folded to start, as in the roller. Their All and None links, and how many are on when not all are, show while folded.
- **Sources** (folded, at the foot of the settings): the source books creatures come from, from the roller's own list, with All, None,
  Default (the core books the roller starts with), 5e and 5.5e. It is this page's own choice, kept with its settings and in
  share links; a link that names none uses the default books, as links always have.
- **Place encounter** (at the top of the column) turns on the **Encounter** tool of Edit mode (key **N**). Click anywhere in a room to give it an
  encounter, rolled with the column's settings; it always gets one, whatever the chance per room. The swords go beside the room's number.
  Click a room that has one to see it in the panel, right-click it (on a touch screen, press and hold) to remove it. When the dungeon has no encounters,
  the first one placed switches Encounters in rooms on and leaves the other rooms empty. Placing is an edit: undo takes it back, and the
  dungeon is kept on this device. A placed encounter (`room.encounter.placed`) rerolled, also by Reroll all, always gives another. A share link brings it back.
- When the settings can't make an encounter (for example the Crypt theme with only Fiend creatures for a level 3 party),
  the column warns as soon as they are picked, from 24 trial rolls, before any room is rolled.
- A room whose roll fits nothing in the budget, or only a crowd of more than 20 small creatures, has its 2d6 rolled again
  (up to five times), as the roller's Reroll the 2d6 does. Its seed code still replays it exactly.
- **Reroll** beside a room gives it fresh dice, with the column's settings (so rooms can differ: a boss room at High,
  say). **Reroll all** does every room, and its settings become the dungeon's. **Save as note (.md)** writes the encounters
  as one Markdown note, room by room, with D&D Beyond links and each room's roller seed code.
- **Remove** beside a room's encounter takes just that one away, with its loot. Undo brings it back, and Reroll rolls the room
  again (Reroll all rolls every room, removed ones too). A share link leaves the room empty as well.
- **Saved with the seed.** Encounters never change the map, and every room's roll has a seed of its own, made from the
  dungeon's seed, the room, and how many times it has been rerolled. So a share link holds the encounter settings and the
  rerolls, and opening it rolls the same encounters, with the same roller. The data (JSON) and an edited dungeon kept on this
  device hold each room's encounter as it was rolled (`room.encounter`, and the settings in `encounters`), so they do not
  depend on the roller staying the same. Every encounter has the roller's seed code (`code`), which replays it in the roller:
  **Open in roller** under a room's encounter opens it there (without changing the roller's own settings).
  Rooms are rolled as the roller's single encounters (no hex, no area check of the roller's own: the room's chance is decided
  by the same d6), so a code opens in the roller's Single encounter mode.
- A room drawn by hand has no encounter until it is rerolled. A level built again gets fresh ones.
- **Loot.** Each fight in the Encounters panel has **Loot** (pocket coins for each group of creatures, by CR and count) and
  **Hoard** (one treasure hoard by the fight's highest CR, items by party level, theme from the creatures), from the
  [Loot Generator](https://github.com/bmg50barrett/Loot-Generator). Its `loot.js` is loaded like the roller, never copied:
  from a `Loot-Generator` folder beside this one, else its GitHub Pages site. Loot is seeded from the encounter's seed code,
  so it matches the roller's Roll loot for the same encounter; pressing again rolls fresh. Rolling loot never changes an
  encounter, and rerolling a room's encounter takes its loot away. Beasts, oozes and plants carry no pocket coins, and the line says so. The loot is in Save as note, in the room's data
  (`room.encounter.treasure`), and in share links (`encl`: `level-id.<i or h><times>`, by commas).

The link keys are `enc=1` (on), then only what is not the starting value: `encp` (party, like `5-5-5-4`), `encd`
(`l`, `m`, `h`), `enca` (`w`, `d`, `t`, `c`), `encz` (zone) and `encg` (gang) (only in links from before the Faction zone choice was taken out: rooms are now rolled as in a neutral zone, and those links still bring back the rolls they made), `enct` (table), `ency` (creature types, by
commas, only with `enct=random`), `encv` (environment), `encb` (source books, as the roller's seed codes write a set of them; none is the roller's starting four), `ench=0` (rolled without the Encounter Roller's filled-in habitats: links from before link version 5 open that way, so their rooms roll as they did; a room's own code says `h0`) or `ench=1` (`h1`: rolled as link version 5 did, before the creatures of a group had to share a habitat that is on, and before beasts, oozes and plants stopped carrying coins; changing a setting in the column rolls by today's rules), `encs` (rooms rolled with other settings than the dungeon's: `level-id~code` by commas, the code
like `p5-5.dh.tcrypt.yundead`: p party, d difficulty, a chance, z zone, g gang, t table, y types by `_`, v environment, b source books) and
`encx` (rooms whose encounter was removed, `level-id` by commas) and `encr` (rerolls, `level-id.count` by commas,
where `id` is the room's id in the data, not its number). Pages from before encounters ignore them.

## Treasure and secrets

The **Treasure & Secrets** column (after Encounters; folded away on a first visit) puts treasure and secrets on squares of the rooms. Treasure is rolled by the
[Loot Generator](https://github.com/bmg50barrett/Loot-Generator). Treasure is a chest on the map, a secret a question mark in a dashed box, and secret treasure a chest in one; the legend and the picture's key have them too.

- **Place treasure** turns on the **Treasure** tool of Edit mode (key **T**). Click a square inside a room to put treasure there; it is
  rolled at once. Click a chest to open its settings, drag it to another square to move it, right-click it (on a touch screen,
  press and hold) to remove it. Treasure cannot share a square with stairs or other treasure. A room's number keeps clear of its chests.
- **Edit** opens a spot's own settings, and **Done**, above and below them, closes them. For treasure they are the generator's options for its kind: **Hoard** (monster CR, party level, theme,
  multiplier, average coins, hoarder, coins only), **Individual** (monster CR, number of creatures, multiplier, average coins) or **Magic
  items** (number of items, rarity, party level, theme). A new spot starts with the settings used last; the first is a hoard for the
  party of the Encounters column. Changing a setting does not roll: press **Roll**. **Reroll** rolls fresh dice.
- **Place secret** (the **Secret** tool, key **C**) puts a secret on a square in the same way: anything to find that is not treasure. It has the
  **skill check** and **DC** (1 to 30) that find it, and its **details**, a paragraph of your own (up to 2,000 characters).
- **Secret** in a treasure's settings hides it: it then has a skill check and a DC too. The roll does not change.
- The skill list starts with the four of the Search action (Perception, Insight, Medicine, Survival); under a line are the other skills, by name.
- **Open in Loot Generator** opens the same roll there. **Save as note (.md)** writes all the treasure and secrets, room by room.
- Placing, moving, removing, writing and rolling are edits: undo takes them back, and the dungeon is kept on this device. Treasure goes with its room when
  the room is moved or joined to another, and goes when the room is deleted or its level is built again.
- A share link holds the spots (`trs`: `level-x-y~settings~seed`, by commas, the settings like `h.c5.l7.tarcana.x150`, then `~skill.dc` for secret treasure; `sec`: `level-x-y~skill.dc~details`, once for each secret), except those in rooms
  changed by hand, which the link does not rebuild; Copy link says how many. So a link shows anyone who opens it the secrets too. The data (JSON) has each room's in `room.treasure`.
- The generator's `loot.js` is loaded, never copied, as for the loot of an encounter. The MCP server describes and draws treasure, but does not place it.

## Share and export

At the bottom of the Export column (Share & export). All of it is made in the page: nothing is uploaded.

- **Copy link** copies a link that opens this exact dungeon. It holds the inputs, the seed
  that was really used (even if the seed box was blank) and how the map is drawn: label
  position, grid and room-number switches, and any colors you changed. Open it, or paste
  it into the address bar of a page that is already open, and the form fills in and the
  same dungeon is built. The link is for the dungeon on the map, not for what is typed in
  the form now, so change something and press Generate first if you want a link to that.
  If the browser will not let the page use the clipboard, the link appears in a box to
  copy by hand. Making any new dungeon takes the link out of the address bar.
- **Links keep working across versions of the page.** A link leaves out every input at its starting value, so every
  link starts with `v=` and the version of the starting values it was made with (version 2 today). When a starting value
  changes, the page reads each link with the starting values of its own version, so the link builds what it built when it
  was made. Links from before versions were added have no `v=` and are read as version 1. So far one starting value has
  changed: the hallway width, from 1 (5 ft) in version 1 to 2 (10 ft) in version 2, so an old link with no width still
  builds 5 ft hallways. A link from a newer version of the page than the one opening it (an old copy, cached or saved) is
  still opened, with a note under the map saying it may not come out the same.
- What versions cannot cover is a change to how dungeons are built: a link holds the inputs and the seed, not the map, so
  a change to the generator could build a different dungeon from the same link. To stop that happening by accident, the
  tests keep a set of real links (`tests/pinned-links.json`) with a fingerprint of the dungeon each one built when it was
  pinned, and fail if any of them builds something else. The version 1 set was written and fingerprinted by the page as it
  was before versions. Edits made by hand are not in a link either (see *Remembered settings*).
- **Player version** (a switch, off at each visit) makes everything below, and **Copy link**, safe to give the players:
  treasure, secrets and encounters are left out, a secret door is only wall and a locked door an ordinary one
  (`DM.playerVersion`). **Rooms and hallways that can only be reached through a secret door are not on it.** They are found by
  walking from every entrance through every opening but a secret door, and up and down stairs, so a room with a second,
  ordinary way in stays. (With no entrance, the walk starts at the lowest numbered room.) Nothing gives them away: there are no
  room numbers or names, the map is cut to what is left, and the caption, the data and the file name (`dungeon-player.png`, or
  `The-Sunken-Crypt-player.png` for a dungeon with a name) have no seed. The dungeon's own name stays, as the title. The status line tells you how many rooms were left out. The map on the page does not change. A link
  cannot hold a secret door, so with one on the map no player link is copied, and the status line says to use the picture.
- **Picture (PNG)** saves the whole map, not just the part on screen, as `dungeon-<seed>.png`,
  or under the dungeon's name if it has one.
  It is drawn bigger than the screen (about 4000 pixels on the long side, but never less
  than 8 pixels a square, so a very large dungeon gives a larger file) so it stays sharp
  when printed. With **Legend and details on the picture** on, a strip under
  the map shows the seed, room count and size, a scale bar and a key to the symbols that
  dungeon actually has.
- **Data (JSON)** saves the dungeon as data (see the model below) for other programs.
- **Print** prints the map on one page, with the same picture (and the same legend switch), but no background round
  the dungeon: only the paper. Lines too pale to see on white (Lamplight's) are printed in dark ink there.
  After the map comes a page of **room details** (`src/details.js`): each room's name, encounter, loot, treasure, secrets,
  entrances, stairs, and secret and locked doors, or "Empty room." It is left out of the player version, and when no room has any of it.
  Ctrl+P and the browser's own Print menu print the map too, but the picture is made at
  the last moment there, so the Print button is the more dependable way.

A link holds only what differs from the page's usual starting values (the ones in the table of inputs above), so it is
short: a dungeon made from the usual inputs has a link that is just its seed, and one with three entrances and other
room shapes reads like

```
#ent=3&shapes=rect,L,T&seed=679300265
```

Whatever a link leaves out has its usual value (opening a link puts the usual value back in every input it does not name).
It can also carry `label`, `grid`, `nums`, `hatch`, `cave` and `color.<category>` for how the map is drawn, again only where that is not the
usual. The keys for the inputs are `rooms`, `size`, `minw`, `minl`, `var`, `ent`, `rand`, `hallw`, `levels`, `lstairs`,
`conn`, `edge`, `shapes`, `halls`, `doors`, `spacing`, `layout` and `seed`. A key with a value the page cannot use is
ignored, and a link with no seed asks for a random dungeon. The usual values are `DM.FORM_DEFAULTS` in `src/share.js`; a
test checks them against the page and the MCP server.

The display keys (`label`, `grid`, `nums`, `hatch`, `cave`, `color.<row>`) appear only when they differ from
the usual look, so what a link leaves out is the usual. (Hatched edges started off before link version 9, so an older link that does not name them opens without them. Links made before the brand colors came in leave out the colors the map then started in, so they now open in the parchment look; to bring the old tan map back, add `color.background=e6dbc0&color.hallways=e2c9a8&color.doors=d9a45a&color.entrances=c0392b&color.lines=2a2018&color.grid=78623e`.) Anything in a link that is not
valid is ignored, key by key, so a damaged link still opens with what is left. Links
need the page they were made on to still exist: one made from a file on your computer
only works on your computer.

A link holds the inputs, not the dungeon, so it relies on the generator making the same
dungeon from the same inputs. That holds for as long as the generator does not change;
an update to the layout rules can make an old link open a different (but still valid)
dungeon. The JSON file does not have that problem.

## Using it with Claude (MCP server)

The `mcp/` folder is a small server that lets Claude, in the Claude desktop app, make dungeons with this
generator, change them with the Edit mode tools, and draw them with this page's own picture code (the
picture is the one **Picture (PNG)** makes). So a campaign can be drafted in one conversation: Claude makes
the map, then writes the content for each room by the numbers printed on it.

**Setup** (once; needs Node.js 18 or newer):

1. In the `mcp` folder run `npm install`. It brings `@napi-rs/canvas`, the one package, which draws the picture.
2. Add the server to Claude's config file (`claude_desktop_config.json`; in Claude, Settings, Developer,
   **Edit Config** opens it). Add a `"mcpServers"` entry next to what is already there, with the paths of
   your own Node and of `mcp/server.js`:

   ```json
   {
     "mcpServers": {
       "dungeon-maker": {
         "command": "C:\\Program Files\\nodejs\\node.exe",
         "args": ["C:\\Users\\you\\OneDrive\\D&D\\Dungeon Maker\\mcp\\server.js"]
       }
     }
   }
   ```

   Backslashes are doubled in JSON. To save maps somewhere other than the `maps` folder next to the app, add
   `"env": { "DUNGEON_MAKER_MAPS": "C:\\somewhere\\else" }` inside the `"dungeon-maker"` entry.
3. Quit Claude completely and open it again. In a new chat the tools are under the tools menu.

**What Claude can do.** Each tool answers in words, and with the picture where it says so.

| Tool | What it does |
| --- | --- |
| `generate_dungeon` | Makes a dungeon from any of the page's settings (all optional, with the page's starting values) and a seed. Answers with the picture and a description of every room, door, hallway and entrance. `levels` (1-20) and `levelStairs` (1-10) make a dungeon of several floors: the description then lists the stairs, then each level in turn, with rooms named like `2-5`, and the picture shows every level one above the other. |
| `open_dungeon` | Opens a dungeon saved as **Data (JSON)**, from the page or from `save_dungeon`. A bare file name is looked for in the maps folder. |
| `describe_dungeon` | The description alone: each room by its number on the map, with its shape, size in feet and place on the map, its doors and what they lead to. |
| `edit_dungeon` | A list of edits: change a door (door, locked, secret, no door), add or remove one, draw a hallway through some squares, delete a stretch of hallway, add and remove entrances, renumber and name rooms, draw, move and delete rooms, and (several levels) add, move and remove stairs. The rules are Edit mode's. |
| `regenerate_level` | For a dungeon of several levels: builds one `level` again (from a random `seed`, or the one given) and leaves the others as they are, keeping the stairs that still fit. Answers with the new description and picture. |
| `roll_encounters` | Encounters in the rooms from [Encounter Roller](https://github.com/bmg50barrett/duckweeds-encounter-roller) (see Encounters above): `encounters` (`party`, `difficulty`, `chance`, `table`, `env`, `types`; rooms are rolled as in the roller's neutral faction zone) rolls every room, `reroll` (room numbers like `"5"` or `"2-5"`) rolls those again, `off` takes them away. `generate_dungeon` takes `encounters` too. The description then lists each room's creatures, XP, who spots who and roller seed code. The server finds the roller at `ENCOUNTER_ROLLER` (the path of its `dist/encounters.js`, set in the `"env"` of the server entry) or in a `duckweeds-encounter-roller` folder beside this app's folder. |
| `undo_edit` | Takes back the last change made with `edit_dungeon` or `regenerate_level` (it can be called again to go further back). Answers with what was undone, the new description and picture. |
| `redo_edit` | Makes a change again that `undo_edit` took back. A new edit after an undo ends what could be redone. |
| `draw_map` | The picture alone, with the legend, grid, room numbers, number position, hatched edges, cave walls and colors as chosen. For a dungeon of several levels, `level` draws just that one (the default is all, one above the other). |
| `save_dungeon` | Writes the picture (`.png`) and the data (`.json`) to the maps folder. A name already used gets `-2`, `-3`, ... unless `overwrite` is set. |
| `list_dungeons` | The dungeons in use, and the saved maps. |

Things to know:

- Claude always calls rooms by the numbers on the map (a room's `label`, which is not its index in the data), so
  what it writes matches the picture.
- A door is written like `(12,7) east`: the east side of square (12,7), counted from the top left. That is
  what `edit_dungeon` takes to change it. Hallways are changed by the squares they pass through.
- Dungeons live in memory under ids (`d1`, `d2`, ...) while the server runs; the files from `save_dungeon` are
  what stays. As with the page, a seed no longer gives the dungeon once it has been edited, so save the data.
- If a hallway reaches past the top or left edge the map grows and every square's coordinates move; the
  answer says by how much, and hallways are numbered again (H1, H2, ...).
- `undo_edit` and `redo_edit` keep a history for each dungeon id: one step per `edit_dungeon` call (all its edits together) or
  `regenerate_level`, the last 100, from when the dungeon was made or opened. Changes made on the page are not in it, and
  if a step moved the map, undoing it moves every square back (the answer says by how much).
- On a dungeon of several levels `edit_dungeon` works one level at a time: give `level` once for the call or in each edit (it is needed), and `room` is the number on that level's map (the 5 of 2-5). Entrances can only be added on level 1. A hallway that makes the map bigger moves every level and every stair, and the answer says by how much. Entrance doors cannot be changed, as in Edit mode. Nothing is sent anywhere: the server runs on your
  computer and Claude only gets what the tools answer.

`node tests/mcp.js` checks the tools, the protocol and the real process (after `npm install` in `mcp/`).

## Files

```
index.html, styles.css   page (its own rules; the house style is in aeldara.css and aeldara.js)
src/theme.js             Parchment or Lamplight: the names Dungeon Drafter uses for aeldara.js's theme (loaded in the <head>)
src/rng.js               seedable random numbers
src/shapes.js            room shapes (rectilinear polyominoes), `DM.SHAPE_KINDS`
src/layout.js            the overall layouts and the shape each leans towards: `DM.LAYOUTS`, `DM.makeLayout`
src/building.js          Building mode: footprints, circulation, and the floor cut into rooms: `DM.buildingFloor`
src/generator.js         layout: placement, hallway routing (A*), entrances, output model
src/labels.js            where room numbers go (inside, or outside the walls): `DM.placeOutsideLabels`
src/hatch.js             hatched edges, the pen strokes along the walls: `DM.hatchStrokes`
src/cave.js              cave walls, the wavering outlines of walls and floors: `DM.caveOutline`
src/palette.js           map colors: the ready-made choices per category, `DM.themeFrom`
src/encounters.js        encounters in the rooms from the Encounter Roller (loaded from the user's copy): `DM.rollEncounters`, `DM.rerollRoom`, `DM.placeEncounter`, link keys, the Markdown note
src/details.js           what is in each room, in words, for the printed page after the map: `DM.roomDetails`
src/treasure.js          treasure on the map from the Loot Generator: `DM.addTreasure`, `DM.rollTreasureSpot`, link key, the Markdown note
src/share.js             share links, file names, JSON and caption for exports: `DM.encodeShare`, `DM.decodeShare`
src/edit.js              hallway and room editing on the data: `DM.planHallway`, `DM.addHallway`, `DM.deleteHallStretch`, `DM.planRoom`, `DM.addRoom`, `DM.planMoveRoom`, `DM.moveRoom`, `DM.planExpandRoom`, `DM.expandRoom`, `DM.deleteRoom`, `DM.editState`, `DM.walkCells`
src/history.js           undo and redo: `DM.EditHistory`, steps kept as copies of the dungeon
src/render.js            canvas drawing, zoom/pan, the Edit mode tools (clicks, strokes), the exported picture (`exportImage`)
src/app.js               form handling, export buttons, opening links, the Edit button and tools, the lose-edits warning
tests/run.js             headless validation:  node tests/run.js
mcp/server.js            the MCP server Claude connects to: the protocol, over stdin and stdout
mcp/lib/tools.js         the tools Claude can call, and what each accepts
mcp/lib/dm.js            loads src/ into Node, and draws the picture with the page's own renderer
mcp/lib/describe.js      a dungeon in words, by the numbers on the map
mcp/lib/store.js         dungeons in use, saving and opening files
tests/mcp.js             tests of the server:  node tests/mcp.js  (after npm install in mcp/)
tools/pin-links.js       checks the pinned links in tests/pinned-links.json (node tools/pin-links.js); --add pins a new version's links
tests/pinned-links.json  real share links and a fingerprint of the dungeon each builds, checked by tests/run.js
```

`DM.generateDungeon(params)` returns plain JSON-serialisable data, which is what
future export / editing features should build on:

```
{ width, height,                 // in squares
  rooms:       [{ id, label, kind, area, bbox, labelCell, cells: [[x, y], ...] }],
               // kind: 'rect' | 'chamfer' | 'L' | 'T' | 'U' | 'H' | 'Z' | 'plus'
  halls:       [{ id, kind, cells: [[x, y], ...], rooms: [roomId, ...], connection }],
               // kind: how the hallway started: 'short' | 'spine' | 'curly', or 'drawn' (Edit mode);
  connections: [{ id, type: 'door'|'hall', rooms: [roomId, ...], hall,
                  openings: [{ x, y, d, style, room, double? }] }],
               // double: a double door or wide archway, its second square on the room square beside (x, y) along the wall:
               // +1 or -1 in x for a north or south wall, in y for an east or west one (DM.doubleLeaf(opening))
  entrances:   [{ id, label, kind: 'door'|'stairs', room, x, y, d }],
  warnings, stats, seed, params }
```

A dungeon of several levels (`params.levels` above 1) has all of that for level 1, as above, and in addition
`levels` (the count), `floors` (the same kind of model for levels 2 to N: `rooms`, `halls`,
`connections`, `entrances` (none), `stats`) and `stairs`:
`[{ id, letter, x, y, upper, lower, upperRoom, lowerRoom }]`, a stair at square (x, y) between level `upper` and
level `lower` (= `upper` + 1), in the room with that id on each. Every room has a `level` (from 1). The
width and height are shared by all floors. `DM.levelCount(model)`, `DM.floorView(model, n)` (one floor as a
model of its own, with its `stairs` and `level`), `DM.floorStairs(model, n)`, `DM.allRooms(model)` and
`DM.roomTag(room)` (`"2-5"`) are the ways in. A dungeon of one level has none of these fields.

`params.hallTypes` lists the hallway types that were on. `stats.hallTypeCounts` says how
often each was used, `{ short, spine, curly, branching }`: a branch off an existing
hallway counts as its own kind and as `branching`, and so does a room hung off a hallway's
side (unless Branching is off: rooms along a spine are then just part of the spine).

`params.spacing` is the room spacing (`'compact'`, the default when it is left out, `'normal'` or
`'spaced'`); `DM.SPACING_GAPS` holds each one's closest and furthest gap. `params.layout` is the overall
layout (one of `DM.LAYOUTS`: `'random'`, the default when it is left out, `'cathedral'`, `'ring'`, `'spiral'`, `'gauntlet'`,
`'radial'`, `'mainst'`, `'square'`, `'long'` or `'wide'`). Each layout other than random is a footprint (`DM.makeLayout`) that candidate
places are scored against and, early on, kept inside; it draws its numbers from a stream of its own, so
random dungeons come out as they always did. A ring's closing connection is the one hallway between rooms
that are already joined.

An opening's `style` is `'door'` or `'open'` (an archway) as the generator makes it; Edit mode can also
make it `'locked'` or `'secret'` (`DM.DOOR_STYLES`, in the order the clicks go round, with
`DM.nextDoorStyle` and `DM.DOOR_LABELS`). A secret door is drawn as solid wall with an S on it. The
Data (JSON) export has whatever the styles are when it is saved.

A `'door'` connection joins exactly two rooms through one opening. A `'hall'`
connection is one hallway: its `cells` form a single connected (possibly branching)
passage, `rooms` lists every room it serves (2 or more), and each of those rooms has
exactly one entry in `openings`. That is what the generator makes. Dungeons changed with the
Edit mode hallway tools are looser: a hallway may serve 0 or 1 rooms (a dead end), and may have
several openings into the same room. A hallway's `kind` after an edit is the kind that
contributed most of its squares, or `'drawn'` when it is all new. Rooms keep their numbers through hallway edits and moves; a room drawn gets the next number, and deleting one renumbers the rooms after it so `label` stays 1 to N (`id` is always the room's index in `rooms`). A
hall's `id` is always its index in `halls`. The edits live in `src/edit.js`, which changes the squares
and then rebuilds `halls`, `connections`, the map's size (squares of the map shift if it grows up or
left, so the rooms and entrances move with them) and `stats`. `DM.editState(dungeon)` is a canonical
text of the hallway squares and every opening's style, in an order that does not depend on how the
dungeon got there: the page compares it with the state as built to tell whether anything has been edited.

On a dungeon of several levels the edit functions take one floor, `DM.floorView(dungeon, level)`, which shares its rooms, openings and entrances with the dungeon and knows the dungeon it came from; when the map has to change size they move every floor and every stair together (`DM.moveFloor`), and `DM.editState` covers every floor.

Coordinates start at (0, 0) top-left, y grows downward. Cell `(x, y)` covers the
square `[x, x+1] x [y, y+1]`. `d` is a side of the cell: 0 = N, 1 = E, 2 = S, 3 = W.
An opening is the edge on side `d` of room cell `(x, y)` (`room` says which room that
is); across that edge is the other room, or the hallway. A `'door'` entrance is the
edge on that side of that cell. A `'stairs'` entrance is the floor cell `(x, y)`
itself, and `d` is the wall side the stairs climb towards.

## Tuning

`DM.GENERATOR_CONFIG` in `src/generator.js` holds the knobs: how many extra doorways
to add (`extraConnectionFraction`), hallway length, how many openings get a door for each Doors
setting (`hallDoorChance`), how often each kind of new hallway is chosen (`hallKindWeights`:
short, spine, curly), how winding curly hallways are (`curlySegment`, `curlyJogs`), how
often a room joins an existing hallway instead of starting a new one
(`hallParentChance`), how
tightly the dungeon packs together, and so on.

How far apart rooms are is the `SPACING` table (`DM.SPACING_GAPS`): the closest and furthest gap
for each Room spacing choice. It caps the distances of every hallway but a spine, whatever the room size.

The hallway distances there (`hallLength`, `spineLength`, `curlySegment`, `hallLateral`,
`maxHallPath`, `pathMargin`) are for rooms of `hallScaleSize` (30) squares and are
scaled for other sizes by `DM.hallSettings(avgRoomSize)`. `maxDetour` and `detourSlack` set
how much longer than the direct gap a routed hallway may be (`DM.hallPathLimit`). Set `hallScaleMin` and
`hallScaleMax` to 1 to switch the scaling off, or widen them to scale further.

The randomization percentage is the chance for each connection, not a quota, so a
small dungeon can land a little above or below it. It is also not a hard guarantee:
if the layout leaves no room for the chosen type at some spot (for example a
doorway where no wall can be shared), the other type is used instead. If every
hallway type that can start a hallway is switched off, that fallback is not available
either, and a crowded dungeon may end up with fewer rooms than asked for (the summary
says so).
