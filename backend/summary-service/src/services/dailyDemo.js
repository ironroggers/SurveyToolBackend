// DEMO DATA for GET /api/v1/summary/daily and its job pages, to see them in the viewer.
// For circle=Kerala the endpoint returns this instead of the real data (see daily.service.js),
// and a demo entry's url opens a demo job page (see dailyJob.service.js).
// Remove this file and its uses to go back to real Kerala data.
//
// About 150 entries over 8 districts and 25 blocks, in the UGMagnetics getJobs format.
// A day always gives the same entries (seeded by the date). Today, so there is always
// something to see, they are spread from 00:00 IST to now: 20 just after midnight, growing
// to all of them by the end of the day (their times move as the day goes on). A past day
// shows every entry at its own time between 07:00 and 20:00 IST. Demo ids start with
// de0000 and carry the date and the entry's number, so a job page can be rebuilt from its id.

import { IST_OFFSET_MS, jobUrl, round, totalsOf } from "./dailyShared.js";

// Kerala blocks with an approximate centre, for placing the demo work
const DISTRICTS = {
  Thiruvananthapuram: { Nemom: [8.452, 76.999], Athiyannur: [8.386, 77.074], Perumkadavila: [8.47, 77.12], Vamanapuram: [8.72, 76.9] },
  Kollam: { Chittumala: [8.99, 76.66], Anchal: [8.93, 76.91], Kottarakkara: [9.0, 76.77] },
  Pathanamthitta: { Konni: [9.23, 76.85], Ranni: [9.38, 76.78], Pandalam: [9.22, 76.68] },
  Alappuzha: { Haripad: [9.28, 76.46], Champakulam: [9.41, 76.41], Kanjikuzhy: [9.6, 76.32] },
  Kottayam: { Pampady: [9.56, 76.64], Vaikom: [9.75, 76.39], Uzhavoor: [9.79, 76.6] },
  Idukki: { Adimali: [10.01, 76.95], Nedumkandam: [9.84, 77.15] },
  Ernakulam: { Koovappady: [10.12, 76.49], Muvattupuzha: [9.98, 76.58], Vypin: [10.08, 76.21] },
  Thrissur: { Chalakudy: [10.3, 76.33], Mathilakam: [10.29, 76.16], Wadakkanchery: [10.66, 76.25], Puzhakkal: [10.55, 76.17] },
};
const BLOCKS = Object.entries(DISTRICTS).flatMap(([district, blocks]) =>
  Object.entries(blocks).map(([block, centre]) => ({ district, block, centre }))
);

const USERS = [
  "Demo FE Anil", "Demo FE Bindu", "Demo FE Christy", "Demo FE Deepak", "Demo FE Elias",
  "Demo FE Fathima", "Demo FE Gopan", "Demo FE Haris", "Demo FE Indu", "Demo FE Jijo",
  "Demo FE Kiran", "Demo FE Lekha", "Demo FE Manoj", "Demo FE Nisha", "Demo FE Pradeep",
  "Demo FE Reshma", "Demo FE Sajan", "Demo FE Tessy",
];

// The kinds of work, with how often each comes up
const KINDS = [
  { weight: 18, category: "Excavation", workType: "HDD", code: "HDD" },
  { weight: 22, category: "Excavation", workType: "Open Trench", code: "OT" },
  { weight: 5, category: "Excavation", workType: "Clamping", code: "CLP" },
  { weight: 12, category: "Ducting" },
  { weight: 10, category: "Coupling" },
  { weight: 12, category: "Chamber" },
  { weight: 8, category: "Blowing" },
  { weight: 13, category: "Route marker" },
];
const STATUSES = [
  { weight: 30, status: "IN_PROGRESS" },
  { weight: 50, status: "PENDING_APPROVAL" },
  { weight: 15, status: "APPROVED" },
  { weight: 5, status: "REJECTED" },
];

const ENTRIES = 150;
const FIRST_SHOWN = 20; // entries shown just after midnight
const FIRST_MINUTE = 7 * 60; // 07:00 IST, an entry's own time on a past day
const LAST_MINUTE = 20 * 60; // 20:00 IST
const DAY_MINUTES = 24 * 60;
const DEMO_ID = /^de0000(\d{8})([0-9a-f]{4})[0-9a-f]{6}$/;

// Small seeded random number generator (mulberry32), so a day's data stays the same
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hashOf = (text) => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
const hex = (rand, length) => Array.from({ length }, () => Math.floor(rand() * 16).toString(16)).join("");
const pick = (rand, list) => {
  let r = rand() * list.reduce((t, k) => t + k.weight, 0);
  return list.find((k) => (r -= k.weight) < 0) || list[list.length - 1];
};
const between = (rand, low, high) => low + rand() * (high - low);
const pad = (n, width = 2) => String(n).padStart(width, "0");

// Minutes since IST midnight (fractions allowed) → "YYYY-MM-DD HH:mm:ss"
function clock(date, minute) {
  const s = Math.floor(minute * 60);
  return `${date} ${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

// How `date`'s demo entries are timed when viewed at `now`:
//  - today: the first `count` entries, their 07:00–20:00 slots squeezed into 00:00–now
//  - a past day: every entry at its own slot
//  - a future day: nothing
function timing(date, now) {
  const nowMinute = (now.getTime() - (Date.parse(`${date}T00:00:00Z`) - IST_OFFSET_MS)) / 60000;
  if (nowMinute < 0) return { nowMinute, count: 0, at: (slot) => slot, scale: 1 };
  if (nowMinute >= DAY_MINUTES) return { nowMinute, count: ENTRIES, at: (slot) => slot, scale: 1 };
  const scale = nowMinute / (LAST_MINUTE - FIRST_MINUTE);
  return {
    nowMinute,
    count: Math.max(FIRST_SHOWN, Math.round((ENTRIES * nowMinute) / DAY_MINUTES)),
    at: (slot) => (slot - FIRST_MINUTE) * scale,
    scale: Math.min(1, scale),
  };
}

// Every demo entry of a day, whatever the time now
function dayEntries(date) {
  const rand = seeded(Number(date.replace(/-/g, "")));
  const users = USERS.map((name) => ({ name, id: hex(rand, 24) }));
  // Each block has two people, the first doing most of the work
  const teams = new Map(BLOCKS.map((b, i) => [b.block, [users[i % users.length], users[(i + 7) % users.length]]]));
  const entries = [];
  for (let index = 0; index < ENTRIES; index += 1) {
    const place = BLOCKS[Math.floor(rand() * BLOCKS.length)];
    const user = teams.get(place.block)[rand() < 0.7 ? 0 : 1];
    // The entry's own time on a past day, 07:00–20:00 IST, in minutes
    const slot = FIRST_MINUTE + Math.floor(rand() * (LAST_MINUTE - FIRST_MINUTE)) + Math.floor(rand() * 60) / 60;
    const kind = pick(rand, KINDS);
    const id = `de0000${date.replace(/-/g, "")}${pad(index.toString(16), 4)}${hex(rand, 6)}`;
    entries.push({ id, index, ...place, user, slot, kind });
  }
  return entries;
}

// The entries of `date` shown at `now`, each with its time (`minute`)
function shownEntries(date, now) {
  const { count, at } = timing(date, now);
  return dayEntries(date)
    .filter((e) => e.index < count)
    .map((e) => ({ ...e, minute: at(e.slot) }));
}

// GET /daily?circle=Kerala: the day's entries shown now, grouped like UGMagnetics
export function demoDailyResults(circleName, date, now) {
  const entries = shownEntries(date, now);
  const districts = new Map();
  for (const e of entries) {
    if (!districts.has(e.district)) districts.set(e.district, new Map());
    const byBlock = districts.get(e.district);
    if (!byBlock.has(e.block)) byBlock.set(e.block, []);
    byBlock.get(e.block).push({
      id: e.id,
      url: jobUrl(e.id),
      userId: e.user.id,
      userName: e.user.name,
      machinedId: null,
      state: circleName,
      district: e.district,
      block: e.block,
      lastDepthCapturedAt: clock(date, e.minute),
    });
  }
  const circles = districts.size
    ? [
        {
          circle_name: circleName,
          districts: [...districts]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([district_name, byBlock]) => ({
              district_name,
              blocks: [...byBlock]
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([block_name, user_urls]) => ({
                  block_name,
                  user_urls: user_urls.sort((a, b) => b.lastDepthCapturedAt.localeCompare(a.lastDepthCapturedAt)),
                })),
            })),
        },
      ]
    : [];
  return { date, circles };
}

export const isDemoId = (id) => DEMO_ID.test(String(id));

// A point `metres` away from [lat, lng] along `bearing` (radians)
function step([lat, lng], metres, bearing) {
  const dLat = (metres * Math.cos(bearing)) / 111320;
  const dLng = (metres * Math.sin(bearing)) / (111320 * Math.cos((lat * Math.PI) / 180));
  return [lat + dLat, lng + dLng];
}
const at = (label, [latitude, longitude]) => ({ label, latitude: round(latitude, 7), longitude: round(longitude, 7) });

// The job page of a demo entry, or null if there is no such entry (or its time hasn't come)
export function demoJobDetail(id, now = new Date()) {
  const match = DEMO_ID.exec(String(id));
  if (!match) return null;
  const date = `${match[1].slice(0, 4)}-${match[1].slice(4, 6)}-${match[1].slice(6)}`;
  // Timed as in the day's list at `now`
  const { count, at: timeAt, scale, nowMinute } = timing(date, now);
  const found = dayEntries(date).find((e) => e.id === id);
  if (!found || found.index >= count) return null;
  const entry = { ...found, minute: timeAt(found.slot) };

  // Its details come from their own seed, so the day's list stays as it is
  const rand = seeded(hashOf(id));
  const { kind } = entry;
  const status = pick(rand, STATUSES).status;
  const gp = 1 + Math.floor(rand() * 6);
  const section = rand() < 0.2 ? `GP${gp} – Block router` : `GP${gp} – GP${gp + 1}`;
  const start = step(entry.centre, between(rand, 200, 2500), between(rand, 0, 2 * Math.PI));
  const bearing = between(rand, 0, 2 * Math.PI);
  const seq = 1 + Math.floor(rand() * 40);

  const detail = {
    id,
    name: null,
    category: kind.category,
    workType: kind.workType || null,
    status,
    state: "Kerala",
    district: entry.district,
    block: entry.block,
    section,
    userName: entry.user.name,
    createdAt: clock(date, entry.minute),
    lastActivityAt: clock(date, entry.minute),
    plannedLengthM: null,
    markers: [],
    points: [],
    totals: null,
  };

  if (kind.category === "Excavation") {
    // Job-card entries every few metres along the route, a few minutes apart
    // (closer together while today's times are squeezed into 00:00–now)
    const points = 8 + Math.floor(rand() * 23);
    const [low, high] = kind.workType === "HDD" ? [1.5, 3] : kind.workType === "Open Trench" ? [1, 1.65] : [0, 0];
    let here = start;
    let heading = bearing;
    let minute = entry.minute;
    let distance = 0;
    for (let i = 0; i < points; i += 1) {
      const lengthM = round(kind.workType === "Clamping" ? between(rand, 3, 6) : between(rand, 5, 12), 1);
      heading += between(rand, -0.15, 0.15);
      here = step(here, lengthM, heading);
      minute += between(rand, 1, 4) * scale;
      distance += lengthM;
      if (minute > nowMinute) break;
      detail.points.push({
        no: i + 1,
        time: clock(date, minute),
        ...at(null, here),
        lengthM,
        distanceM: round(distance),
        depthM: low ? round(between(rand, low, high)) : null,
        note: null,
      });
    }
    detail.points.forEach((p) => delete p.label);
    detail.name = `${entry.block.toUpperCase()}-${kind.code}-${pad(seq, 3)}`;
    detail.plannedLengthM = round(distance + between(rand, -5, 15), 1);
    detail.markers.push(at("Start pit", start));
    if (status !== "IN_PROGRESS" && detail.points.length) {
      const last = detail.points[detail.points.length - 1];
      detail.markers.push(at("End pit", [last.latitude, last.longitude]));
    }
    if (detail.points.length) detail.lastActivityAt = detail.points[detail.points.length - 1].time;
    detail.totals = totalsOf(detail.points);
    return detail;
  }

  // Stage records: one place, or the two ends of a run
  let lengthM = null;
  if (kind.category === "Ducting" || kind.category === "Blowing") {
    lengthM = round(kind.category === "Ducting" ? between(rand, 20, 150) : between(rand, 50, 400), 1);
    const end = step(start, lengthM, bearing);
    if (kind.category === "Ducting") {
      detail.name = `DCT-${pad(seq, 3)}`;
      detail.markers.push(at("Duct start", start), at("Duct end", end));
    } else {
      detail.name = `BLW-${pad(seq, 3)}`;
      detail.workType = rand() < 0.75 ? "New" : "Incremental";
      detail.markers.push(at(`From MH ${seq}`, start), at(`To MH ${seq + 1}`, end));
    }
  } else if (kind.category === "Chamber") {
    detail.workType = ["MH", "HH", "LC"][Math.floor(rand() * 3)];
    detail.name = `${detail.workType} ${seq}`;
    detail.markers.push(at(detail.name, start));
  } else if (kind.category === "Coupling") {
    detail.name = `CPL ${seq}`;
    detail.markers.push(at(detail.name, start));
  } else {
    detail.name = `RI ${seq}`;
    detail.markers.push(at(detail.name, start));
  }
  detail.totals = totalsOf([], lengthM);
  return detail;
}
