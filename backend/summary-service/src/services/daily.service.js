import mongoose from "mongoose";
import { demoDailyResults } from "./dailyDemo.js";

// Today's field work in one circle (state), for BSNL's daily update.
// Read-only: it reads the execution service's collections in the same database.
// Same shape and fields as the UGMagnetics getJobs response:
// circle → districts → blocks → user_urls, each entry with id, url, userId, userName,
// machinedId, state, district, block, lastDepthCapturedAt. We have no job link or machine,
// so url and machinedId are null; lastDepthCapturedAt holds the time the work was created.

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

// Excavation subsections (the execution wizard's ducting work types)
const WORK_TYPES = ["HDD", "OT", "CLAMP"];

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

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Excavation subsections and stage records created on the IST day that holds `now`,
// in the block profiles whose state is `circle` (case ignored)
export async function getDailyJobs(circle, now = new Date()) {
  const db = mongoose.connection.db;
  const circleName = circle.trim();
  const { date, start, end } = istDay(now);

  // DEMO DATA: Kerala always gets demo entries in place of the real data (see dailyDemo.js)
  if (circleName.toLowerCase() === "kerala") {
    const nowMinute = Math.floor((now.getTime() - start.getTime()) / 60000);
    return demoDailyResults(circleName, date, nowMinute);
  }

  const createdToday = { createdAt: { $gte: start, $lt: end } };
  const fields = { createdBy: 1, createdAt: 1 };

  const blocks = await db
    .collection("BlockProfile")
    .find({ state: { $regex: `^\\s*${escapeRegex(circleName)}\\s*$`, $options: "i" } })
    .project({ district: 1, block: 1 })
    .toArray();

  const results = { date, circles: [] };
  if (!blocks.length) return results;

  const blockIds = blocks.map((b) => b._id);
  const sections = await db
    .collection("Section")
    .find({ blockProfile: { $in: blockIds } })
    .project({ blockProfile: 1 })
    .toArray();
  const blockOfSection = new Map(sections.map((s) => [String(s._id), String(s.blockProfile)]));

  const [subsections, records] = await Promise.all([
    db
      .collection("SubSection")
      .find({ section: { $in: sections.map((s) => s._id) }, typeOfWork: { $in: WORK_TYPES }, ...createdToday })
      .project({ section: 1, ...fields })
      .toArray(),
    db
      .collection("StageRecord")
      .find({ blockProfile: { $in: blockIds }, ...createdToday })
      .project({ blockProfile: 1, ...fields })
      .toArray(),
  ]);

  const workByBlock = new Map();
  const add = (blockId, work) => {
    if (!workByBlock.has(blockId)) workByBlock.set(blockId, []);
    workByBlock.get(blockId).push(work);
  };
  for (const sub of subsections) add(blockOfSection.get(String(sub.section)), sub);
  for (const record of records) add(String(record.blockProfile), record);

  // district → block, only blocks with work today; newest first, as UGMagnetics lists them.
  // The state is spelt differently across block profiles (KERALA, Kerala), so the circle
  // and each entry's state keep the caller's spelling.
  const districts = new Map();
  for (const block of blocks) {
    const work = workByBlock.get(String(block._id));
    if (!work?.length) continue;
    const districtName = block.district || "";
    const user_urls = work
      .map((w) => ({
        id: String(w._id),
        url: null,
        userId: w.createdBy?.id ? String(w.createdBy.id) : null,
        userName: w.createdBy?.name || null,
        machinedId: null,
        state: circleName,
        district: districtName,
        block: block.block || "",
        lastDepthCapturedAt: istTime(w.createdAt),
      }))
      .sort((a, b) => (b.lastDepthCapturedAt || "").localeCompare(a.lastDepthCapturedAt || ""));
    if (!districts.has(districtName)) districts.set(districtName, { district_name: districtName, blocks: [] });
    districts.get(districtName).blocks.push({ block_name: block.block || "", user_urls });
  }

  if (districts.size) {
    results.circles = [
      {
        circle_name: circleName,
        districts: [...districts.values()]
          .map((d) => ({ ...d, blocks: d.blocks.sort((a, b) => a.block_name.localeCompare(b.block_name)) }))
          .sort((a, b) => a.district_name.localeCompare(b.district_name)),
      },
    ];
  }
  return results;
}
