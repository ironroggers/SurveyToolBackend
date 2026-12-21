import mongoose from "mongoose";
import { demoJobDetail, isDemoId } from "./dailyDemo.js";
import { istTime, round, totalsOf } from "./dailyShared.js";

// One job of GET /api/v1/summary/daily, for its job page (the entry's url), like the
// UMmaps job detail page: where the work is, its points in order, depth and length.
// Read-only. A job is an excavation subsection (its job-card entries are the points)
// or a stage record (its own location, or the chambers / pits it runs between).

const WORK_TYPES = { HDD: "HDD", OT: "Open Trench", CLAMP: "Clamping" };
const STAGE_LABELS = {
  DUCTING: "Ducting",
  COUPLING: "Coupling",
  CHAMBER: "Chamber",
  BLOWING: "Blowing",
  ROUTE_MARKER: "Route marker",
};

const num = (value) => {
  const n = Number(value);
  return value === null || value === undefined || value === "" || !Number.isFinite(n) ? null : n;
};

// Latitude/longitude of a record: its own fields, or a "lat,lng" text
function coords(doc, text) {
  let latitude = num(doc?.latitude);
  let longitude = num(doc?.longitude);
  if ((latitude === null || longitude === null) && typeof text === "string") {
    const [a, b] = text.split(",").map((v) => num(v.trim()));
    latitude = a;
    longitude = b;
  }
  return latitude !== null && longitude !== null && !(latitude === 0 && longitude === 0) ? { latitude, longitude } : null;
}

const marker = (label, doc, text) => {
  const at = coords(doc, text);
  return at ? { label, ...at } : null;
};

async function placeOf(db, sectionId, blockProfileId) {
  const section = sectionId ? await db.collection("Section").findOne({ _id: sectionId }, { projection: { name: 1, blockProfile: 1 } }) : null;
  const blockId = blockProfileId || section?.blockProfile;
  const block = blockId
    ? await db.collection("BlockProfile").findOne({ _id: blockId }, { projection: { state: 1, district: 1, block: 1 } })
    : null;
  return {
    state: block?.state || null,
    district: block?.district || null,
    block: block?.block || null,
    section: section?.name || null,
  };
}

async function subsectionJob(db, sub) {
  const entries = await db
    .collection("Trenching")
    .find({ subSection: sub._id })
    .project({ latitude: 1, longitude: 1, trenchLatLong: 1, trenchLength: 1, trenchDepth: 1, capturedAt: 1, createdAt: 1, landmark: 1, remarks: 1 })
    .toArray();
  entries.sort((a, b) => new Date(a.capturedAt || a.createdAt) - new Date(b.capturedAt || b.createdAt));

  let distance = 0;
  const points = entries.map((e, i) => {
    const lengthM = num(e.trenchLength);
    distance += lengthM || 0;
    return {
      no: i + 1,
      time: istTime(e.capturedAt || e.createdAt),
      ...(coords(e, e.trenchLatLong) || { latitude: null, longitude: null }),
      lengthM,
      distanceM: round(distance),
      depthM: num(e.trenchDepth),
      note: [e.landmark, e.remarks].filter(Boolean).join(" · ") || null,
    };
  });

  const lastEntryAt = entries.length ? entries[entries.length - 1].createdAt : null;
  return {
    id: String(sub._id),
    name: sub.name || null,
    category: "Excavation",
    workType: WORK_TYPES[sub.typeOfWork] || sub.typeOfWork || null,
    status: sub.executionStatus || null,
    ...(await placeOf(db, sub.section)),
    userName: sub.createdBy?.name || null,
    createdAt: istTime(sub.createdAt),
    lastActivityAt: istTime([sub.updatedAt, lastEntryAt].filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0]),
    plannedLengthM: num(sub.subSectionLength),
    markers: [marker("Start pit", sub.start), marker("End pit", sub.end)].filter(Boolean),
    points,
    totals: totalsOf(points),
  };
}

async function stageRecordJob(db, record) {
  const markers = [marker(record.name || STAGE_LABELS[record.stage] || "Location", record)];
  const linked = async (id) => (id ? db.collection("StageRecord").findOne({ _id: id }, { projection: { name: 1, latitude: 1, longitude: 1 } }) : null);
  const links = record.links || {};
  if (links.fromChamber || links.toChamber) {
    const [from, to] = await Promise.all([linked(links.fromChamber), linked(links.toChamber)]);
    markers.push(marker(`From ${from?.name || "chamber"}`, from), marker(`To ${to?.name || "chamber"}`, to));
  }
  if (links.subSection) {
    const sub = await db.collection("SubSection").findOne({ _id: links.subSection }, { projection: { name: 1, start: 1, end: 1 } });
    markers.push(marker(`${sub?.name || "Subsection"} start`, sub?.start), marker(`${sub?.name || "Subsection"} end`, sub?.end));
  }
  const lengthM = record.stage === "DUCTING" ? num(record.data?.lengthM) : record.stage === "BLOWING" ? num(record.data?.blownLengthM) : null;
  return {
    id: String(record._id),
    name: record.name || null,
    category: STAGE_LABELS[record.stage] || record.stage,
    workType: record.data?.type || record.data?.cable || null,
    status: record.status || null,
    ...(await placeOf(db, record.section, record.blockProfile)),
    userName: record.createdBy?.name || null,
    createdAt: istTime(record.createdAt),
    lastActivityAt: istTime(record.updatedAt),
    plannedLengthM: null,
    markers: markers.filter(Boolean),
    points: [],
    totals: totalsOf([], lengthM),
  };
}

// The job with this id (a daily entry's id), or null
export async function getDailyJob(id, now = new Date()) {
  if (isDemoId(id)) return demoJobDetail(id, now);
  if (!mongoose.isValidObjectId(id) || !/^[0-9a-f]{24}$/i.test(id)) return null;
  const db = mongoose.connection.db;
  const _id = new mongoose.Types.ObjectId(id);
  const sub = await db.collection("SubSection").findOne({ _id, typeOfWork: { $in: Object.keys(WORK_TYPES) } });
  if (sub) return subsectionJob(db, sub);
  const record = await db.collection("StageRecord").findOne({ _id });
  if (record) return stageRecordJob(db, record);
  return null;
}
