#!/usr/bin/env node
/*
 * Pinned links: share links with a fingerprint of the dungeon each one builds, kept in tests/pinned-links.json.
 * tests/run.js opens every pinned link and checks it still builds the same dungeon, so a change to the generator or to the
 * page's starting values that would change an old link's dungeon cannot slip in unnoticed.
 *
 *   node tools/pin-links.js          check every pinned link (the same check tests/run.js makes)
 *   node tools/pin-links.js --add    pin the standard settings below at the current link version (links already pinned
 *                                    are left alone; run it once after adding a version in src/share.js)
 *
 * Never re-pin an existing link to make a test pass: if one changes, the change broke old links.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'tests', 'pinned-links.json');

function load(dir = ROOT) {
  for (const m of ['rng', 'shapes', 'layout', 'building', 'generator', 'labels', 'palette', 'share']) {
    const p = path.join(dir, 'src', `${m}.js`);
    if (fs.existsSync(p)) require(p);
  }
  return globalThis.DM;
}

/** A fingerprint of the map a dungeon draws: everything but its settings (which may gain new, unused entries over time). */
function fingerprint(d) {
  const { params, ...map } = d; // eslint-disable-line no-unused-vars
  return crypto.createHash('sha256').update(JSON.stringify(map)).digest('hex').slice(0, 16);
}

/** Build the dungeon a link describes, as the page does: its starting values, then what the link names. */
function build(DM, text) {
  return DM.generateDungeon({ ...DM.formDefaults(), ...DM.decodeShare(text).form });
}

/** Settings to pin at each version: a spread of every input, mode and layout (each with its own seed). */
const SETTINGS = [
  {},
  { roomCount: 6 },
  { roomCount: 30, avgRoomSize: 20 },
  { hallWidth: 1 },
  { hallWidth: 3 },
  { sizeVariance: 80, minRoomWidth: 2, minRoomLength: 4 },
  { roomShapes: ['rect', 'L', 'T', 'U', 'H', 'plus', 'Z', 'chamfer'] },
  { hallTypes: ['curly'], hallDoors: 'none' },
  { hallTypes: ['spine', 'branching'], hallDoors: 'less', connectionRandomness: 60 },
  { connectionType: 'door' },
  { connectionType: 'hall', connectionRandomness: 100, roomCount: 16 },
  { spacing: 'normal' },
  { spacing: 'spaced', entrances: 3, edgeEntrancesOnly: false },
  { layout: 'cathedral' },
  { layout: 'ring' },
  { layout: 'spiral' },
  { layout: 'gauntlet' },
  { layout: 'radial' },
  { layout: 'mainst' },
  { layout: 'square' },
  { layout: 'long' },
  { layout: 'wide' },
  { levels: 2, levelStairs: 2 },
  { levels: 3, roomCount: 8 },
  { tileMode: true },
  { tileMode: true, tileSizes: ['4x4', '5x5', '5x6', '5x7'] },
  { tileMode: true, tileDoors: 'markers', tileSizes: ['4x6', '4x8', '5x8', '6x6'] },
  { building: true },
  { building: true, footprint: 'courtyard', circulation: 'mix', levels: 2 },
  { building: true, footprint: 'random', circulation: 'rooms', roomCount: 20 },
  { building: true, circulation: 'hall', hallWidth: 1 },
];

/** Links for the standard settings, written by the given copy of the code (its own link format and starting values). */
function standardLinks(DM, tag) {
  return SETTINGS.map((raw, i) => {
    const d = DM.generateDungeon({ ...DM.formDefaults(), ...raw, seed: `pin-${tag}-${i}` });
    const link = DM.encodeShare({ params: d.params });
    return { link, rooms: d.rooms.length + (d.floors || []).reduce((a, f) => a + f.rooms.length, 0), fingerprint: fingerprint(build(DM, link)) };
  });
}

function check(DM) {
  const pinned = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const failures = [];
  for (const group of pinned.groups) {
    for (const p of group.links) {
      let got;
      try {
        got = fingerprint(build(DM, p.link));
      } catch (err) {
        got = `threw ${err.message}`;
      }
      if (got !== p.fingerprint) failures.push({ group: group.name, link: p.link, want: p.fingerprint, got });
    }
  }
  return { pinned, failures, count: pinned.groups.reduce((a, g) => a + g.links.length, 0) };
}

module.exports = { fingerprint, build, standardLinks, check, load, SETTINGS, FILE };

if (require.main === module) {
  const DM = load();
  if (process.argv.includes('--add')) {
    const pinned = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { about: '', groups: [] };
    const name = `version ${DM.LINK_VERSION}`;
    if (pinned.groups.some((g) => g.name === name)) {
      console.log(`${name} is already pinned; nothing added`);
    } else {
      pinned.groups.push({ name, version: DM.LINK_VERSION, made: new Date().toISOString().slice(0, 10), links: standardLinks(DM, `v${DM.LINK_VERSION}`) });
      fs.writeFileSync(FILE, `${JSON.stringify(pinned, null, 2)}\n`);
      console.log(`pinned ${SETTINGS.length} links at ${name}`);
    }
  }
  const { failures, count } = check(DM);
  console.log(`${count - failures.length} of ${count} pinned links build the same dungeon`);
  for (const f of failures) console.log(`  CHANGED (${f.group}): ${f.link}  want ${f.want}, got ${f.got}`);
  process.exit(failures.length ? 1 : 0);
}
