import mongoose from "mongoose";
import { IST_OFFSET_MS, istTime, jobUrl } from "./dailyShared.js";

// The last 24 hours of field work in one circle (state), for BSNL's daily update.
// Read-only: it reads the execution service's collections in the same database.
// Same shape and fields as the UGMagnetics getJobs response:
// circle → districts → blocks → user_urls, each entry with id, url, userId, userName,
// machinedId, state, district, block, lastDepthCapturedAt. url opens the job's page
// (map, points, depth; see dailyJob.service.js). We record no machine, so machinedId is
// null; lastDepthCapturedAt holds the time the work was created.

// Excavation subsections (the execution wizard's ducting work types)
const WORK_TYPES = ["HDD", "OT", "CLAMP"];

const WINDOW_MS = 24 * 60 * 60 * 1000;

// The 24 hours up to `now`: the IST date of `now`, and the window's UTC start and end
export function last24Hours(now = new Date()) {
  const date = new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const end = new Date(now.getTime());
  const start = new Date(end.getTime() - WINDOW_MS);
  return { date, start, end };
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Excavation subsections and stage records created in the 24 hours up to `now`,
// in the block profiles whose state is `circle` (case ignored)
export async function getDailyJobs(circle, now = new Date()) {
  const db = mongoose.connection.db;
  const circleName = circle.trim();
  const { date, start, end } = last24Hours(now);

  const createdInWindow = { createdAt: { $gte: start, $lte: end } };
  const fields = { createdBy: 1, createdAt: 1 };

  const blocks = await db
    .collection("BlockProfile")
    .find({ state: { $regex: `^\\s*${escapeRegex(circleName)}\\s*$`, $options: "i" } })
    .project({ district: 1, block: 1 })
    .toArray();

  const results = { date, from: istTime(start), to: istTime(end), circles: [] };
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
      .find({ section: { $in: sections.map((s) => s._id) }, typeOfWork: { $in: WORK_TYPES }, ...createdInWindow })
      .project({ section: 1, ...fields })
      .toArray(),
    db
      .collection("StageRecord")
      .find({ blockProfile: { $in: blockIds }, ...createdInWindow })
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

  // district → block, only blocks with work in the window; newest first, as UGMagnetics lists them.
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
        url: jobUrl(String(w._id)),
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
