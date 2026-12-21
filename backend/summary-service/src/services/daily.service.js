import mongoose from "mongoose";

// Today's field work in one circle (state), for BSNL's daily update.
// Read-only: it reads the execution service's collections in the same database.
// Shaped like the UGMagnetics getJobs response: circle → districts → blocks → jobs.

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const WORK_TYPES = { HDD: "HDD", OT: "Open Trench", CLAMP: "Clamping" };
const STAGE_LABELS = {
  DUCTING: "Ducting",
  COUPLING: "Coupling",
  CHAMBER: "Chamber",
  BLOWING: "Blowing",
  ROUTE_MARKER: "Route marker",
};

// The IST calendar day that holds `now`: its date and its UTC start and end
export function istDay(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const date = ist.toISOString().slice(0, 10);
  const start = new Date(Date.parse(`${date}T00:00:00Z`) - IST_OFFSET_MS);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { date, start, end };
}

// "2026-12-21 14:05:09" in IST, like UGMagnetics' lastDepthCapturedAt
function istTime(value) {
  if (!value) return null;
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return null;
  return new Date(time + IST_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
}

const round = (value, places = 2) =>
  Number.isFinite(value) ? Math.round(value * 10 ** places) / 10 ** places : null;

const latest = (...dates) =>
  dates.filter(Boolean).reduce((a, b) => (new Date(a) > new Date(b) ? a : b), null);

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function subsectionJob(sub, section, entries) {
  const lengths = entries.map((e) => Number(e.trenchLength)).filter(Number.isFinite);
  const depths = entries.map((e) => Number(e.trenchDepth)).filter((d) => Number.isFinite(d) && d > 0);
  const lastEntryAt = latest(...entries.map((e) => e.createdAt));
  return {
    id: String(sub._id),
    category: "Excavation",
    workType: WORK_TYPES[sub.typeOfWork] || sub.typeOfWork,
    name: sub.name || null,
    sectionName: section?.name || null,
    status: sub.executionStatus || null,
    userName: sub.createdBy?.name || null,
    userRole: sub.createdBy?.role || null,
    createdAt: istTime(sub.createdAt),
    lastActivityAt: istTime(latest(sub.updatedAt, lastEntryAt)),
    plannedLengthM: round(Number(sub.subSectionLength)) || null,
    laidLengthM: round(lengths.reduce((total, l) => total + l, 0)),
    avgDepthM: depths.length ? round(depths.reduce((total, d) => total + d, 0) / depths.length) : null,
    entries: entries.length,
    latitude: sub.start?.latitude ?? null,
    longitude: sub.start?.longitude ?? null,
  };
}

function stageRecordJob(record, section) {
  const lengthM =
    record.stage === "DUCTING" ? Number(record.data?.lengthM)
    : record.stage === "BLOWING" ? Number(record.data?.blownLengthM)
    : NaN;
  return {
    id: String(record._id),
    category: STAGE_LABELS[record.stage] || record.stage,
    workType: record.data?.type || record.data?.cable || null,
    name: record.name || null,
    sectionName: section?.name || null,
    status: record.status || null,
    userName: record.createdBy?.name || null,
    userRole: record.createdBy?.role || null,
    createdAt: istTime(record.createdAt),
    lastActivityAt: istTime(record.updatedAt),
    lengthM: Number.isFinite(lengthM) ? round(lengthM) : null,
    latitude: record.latitude ?? null,
    longitude: record.longitude ?? null,
  };
}

// Excavation subsections and stage records created on the IST day that holds `now`,
// in the block profiles whose state is `circle` (case ignored)
export async function getDailyJobs(circle, now = new Date()) {
  const db = mongoose.connection.db;
  const { date, start, end } = istDay(now);
  const createdToday = { createdAt: { $gte: start, $lt: end } };

  const blocks = await db
    .collection("BlockProfile")
    .find({ state: { $regex: `^\\s*${escapeRegex(circle.trim())}\\s*$`, $options: "i" } })
    .project({ state: 1, district: 1, block: 1, blockCode: 1 })
    .toArray();

  const results = { date, circles: [] };
  if (!blocks.length) return results;

  const blockIds = blocks.map((b) => b._id);
  const sections = await db
    .collection("Section")
    .find({ blockProfile: { $in: blockIds } })
    .project({ name: 1, blockProfile: 1 })
    .toArray();
  const sectionById = new Map(sections.map((s) => [String(s._id), s]));

  const [subsections, records] = await Promise.all([
    db
      .collection("SubSection")
      .find({ section: { $in: sections.map((s) => s._id) }, typeOfWork: { $in: Object.keys(WORK_TYPES) }, ...createdToday })
      .project({ name: 1, section: 1, typeOfWork: 1, executionStatus: 1, subSectionLength: 1, start: 1, createdBy: 1, createdAt: 1, updatedAt: 1 })
      .toArray(),
    db
      .collection("StageRecord")
      .find({ blockProfile: { $in: blockIds }, ...createdToday })
      .project({ name: 1, section: 1, blockProfile: 1, stage: 1, status: 1, data: 1, latitude: 1, longitude: 1, createdBy: 1, createdAt: 1, updatedAt: 1 })
      .toArray(),
  ]);

  const entries = subsections.length
    ? await db
        .collection("Trenching")
        .find({ subSection: { $in: subsections.map((s) => s._id) } })
        .project({ subSection: 1, trenchLength: 1, trenchDepth: 1, createdAt: 1 })
        .toArray()
    : [];
  const entriesBySub = new Map();
  for (const entry of entries) {
    const key = String(entry.subSection);
    if (!entriesBySub.has(key)) entriesBySub.set(key, []);
    entriesBySub.get(key).push(entry);
  }

  const jobsByBlock = new Map();
  const add = (blockId, job) => {
    const key = String(blockId);
    if (!jobsByBlock.has(key)) jobsByBlock.set(key, []);
    jobsByBlock.get(key).push(job);
  };
  for (const sub of subsections) {
    const section = sectionById.get(String(sub.section));
    add(section.blockProfile, subsectionJob(sub, section, entriesBySub.get(String(sub._id)) || []));
  }
  for (const record of records) {
    add(record.blockProfile, stageRecordJob(record, sectionById.get(String(record.section))));
  }

  // district → block, only blocks with work today; newest work first. The state is spelt
  // differently across block profiles (KERALA, Kerala), so the circle keeps the caller's name.
  const districts = new Map();
  for (const block of blocks) {
    const jobs = jobsByBlock.get(String(block._id));
    if (!jobs?.length) continue;
    jobs.sort((a, b) => (b.lastActivityAt || "").localeCompare(a.lastActivityAt || ""));
    const districtName = block.district || "Unknown";
    if (!districts.has(districtName)) districts.set(districtName, { district_name: districtName, blocks: [] });
    districts.get(districtName).blocks.push({ block_name: block.block, block_code: block.blockCode, jobs });
  }

  if (districts.size) {
    results.circles = [
      {
        circle_name: circle.trim(),
        districts: [...districts.values()]
          .map((d) => ({ ...d, blocks: d.blocks.sort((a, b) => a.block_name.localeCompare(b.block_name)) }))
          .sort((a, b) => a.district_name.localeCompare(b.district_name)),
      },
    ];
  }
  return results;
}
