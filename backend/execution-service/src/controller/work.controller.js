import mongoose from "mongoose";
import Section from "../models/section.model.js";
import SubSection from "../models/subSection.model.js";
import Restoration from "../models/restoration.model.js";
import Trenching from "../models/trenching.model.js";
import StageRecord from "../models/stageRecord.model.js";
import { STAGES, STAGE_ORDER, executionConfig, executionLimits } from "../config/executionTypes.js";
import { PERMISSIONS, normalizeRole, permissionsForRole } from "../config/permissions.js";
import { HttpError, sendError } from "../utils/httpError.js";
import { sectionExecutionSummaries } from "../services/progress.service.js";
import { entryStats, sectionContexts, subsectionFlags, subsectionSummary } from "../services/views.service.js";
import { actorRole, can, visibleSectionIds } from "../services/access.service.js";
import { REVIEW_SLOTS } from "../services/review.service.js";
import { recordLineViews } from "../services/stageViews.service.js";

// Most recent first; a long list is cut here and the counts say how many there are
const GROUP_LIMIT = 200;

// GET /api/execution/config   (any user)
export const getExecutionConfig = (req, res) => res.json(executionConfig());

// GET /api/permissions?role=   (any user) — the whole matrix without a role
export const getPermissions = (req, res) => {
  const { role } = req.query;
  if (role) return res.json({ role: normalizeRole(role), actions: permissionsForRole(role) });
  res.json({ matrix: PERMISSIONS });
};

// { section: { $in: ids } } for the user's blocks, or {} when they see every block
const visibleSections = async (req) => {
  const ids = await visibleSectionIds(req);
  return ids ? { section: { $in: ids } } : {};
};

const summarise = async (subs) => {
  const [stats, contexts] = await Promise.all([
    entryStats(subs.map((s) => s._id)),
    sectionContexts([...new Set(subs.map((s) => String(s.section)))]),
  ]);
  return subs.map((s) => subsectionSummary(s, stats.get(String(s._id)), contexts.get(String(s.section))));
};

// A stage record on My work or in the approvals queue
const stageRecordCards = async (records) => {
  const contexts = await sectionContexts([...new Set(records.map((r) => String(r.section)))]);
  const lines = await recordLineViews(records);
  const { accuracyLimitM } = executionLimits();
  return records.map((r) => ({
    ...lines.get(String(r._id)),
    kind: "stageRecord",
    _id: r._id,
    name: r.name,
    stage: r.stage,
    stageLabel: STAGES[r.stage].label,
    status: r.status,
    ...contexts.get(String(r.section)),
    remark: r.status === "REJECTED" ? r.approval?.remark : undefined,
    review: r.review || {},
    submittedAt: r.submittedAt,
    submittedBy: r.submittedBy,
    updatedAt: r.updatedAt,
    flags: {
      mediaAboveLimit: (r.photos || []).filter((m) => m.accuracyAboveLimit || (m.locationSource === "GPS" && m.accuracy > accuracyLimitM)).length,
      gpsAboveLimit: r.accuracyAboveLimit ? 1 : 0,
      uploaded: (r.photos || []).filter((m) => m.source === "UPLOAD").length,
      locationTyped: (r.photos || []).filter((m) => m.locationSource === "MANUAL").length,
    },
  }));
};

const restorationCards = async (restorations, extra = () => ({})) => {
  const contexts = await sectionContexts(restorations.map((r) => String(r.section)));
  return restorations.map((r) => ({
    kind: "restoration",
    ...contexts.get(String(r.section)),
    status: r.status,
    remark: r.status === "REJECTED" ? r.approval?.remark : undefined,
    submittedAt: r.submittedAt,
    updatedAt: r.updatedAt,
    ...extra(r),
  }));
};

// Earliest date among the items, or null
const oldestOf = (items, dateOf) =>
  items.reduce((min, item) => {
    const at = dateOf(item) ? new Date(dateOf(item)) : null;
    return at && (!min || at < min) ? at : min;
  }, null);

const OPEN_KEYS = { REJECTED: "needsFix", IN_PROGRESS: "inProgress", NOT_STARTED: "notStarted", PENDING_APPROVAL: "waitingApproval" };

// Executed vs planned metres for the visible execution subsections, overall and per block
const workProgress = async (notHidden) => {
  const subs = await SubSection.find({ typeOfWork: { $exists: true }, ...notHidden })
    .select("_id section subSectionLength calculatedLength executionStatus updatedAt")
    .lean();
  const [stats, contexts] = await Promise.all([
    entryStats(subs.map((s) => s._id)),
    sectionContexts([...new Set(subs.map((s) => String(s.section)))]),
  ]);
  const blank = () => ({ plannedM: 0, doneM: 0, subsTotal: 0, subsApproved: 0, open: { needsFix: 0, inProgress: 0, notStarted: 0, waitingApproval: 0 } });
  const total = blank();
  const blocks = new Map();
  for (const sub of subs) {
    const block = contexts.get(String(sub.section))?.block;
    const key = String(block?._id || block?.name || "other");
    if (!blocks.has(key)) blocks.set(key, { _id: block?._id, name: block?.name, district: block?.district, ...blank() });
    for (const acc of [total, blocks.get(key)]) {
      acc.plannedM += Number(sub.subSectionLength ?? sub.calculatedLength) || 0;
      acc.doneM += stats.get(String(sub._id))?.doneM || 0;
      acc.subsTotal += 1;
      if (sub.executionStatus === "APPROVED") acc.subsApproved += 1;
      const open = OPEN_KEYS[sub.executionStatus];
      if (open) acc.open[open] += 1;
    }
  }
  const openCount = (b) => b.open.needsFix + b.open.inProgress + b.open.notStarted + b.open.waitingApproval;
  return {
    subs,
    stats,
    progress: { plannedM: total.plannedM, doneM: total.doneM, subsTotal: total.subsTotal, subsApproved: total.subsApproved },
    // Most open work first
    blocks: [...blocks.values()].sort((a, b) => b.open.needsFix - a.open.needsFix || openCount(b) - openCount(a)),
  };
};

const SHOWN_SECTIONS = 50;
const OPEN_SUB = ["NOT_STARTED", "IN_PROGRESS", "REJECTED"];

// The sections being worked on: every stage's state and the stage to continue with.
// Same states as the section's stage screen: to fix, complete, not started, in progress.
const activeSections = async (subs, stats, restorationOfSection) => {
  const subsBySection = new Map();
  for (const sub of subs) {
    const key = String(sub.section);
    if (!subsBySection.has(key)) subsBySection.set(key, []);
    subsBySection.get(key).push(sub);
  }
  const ids = [...subsBySection.keys()];
  if (!ids.length) return { total: 0, list: [] };
  const objectIds = ids.map((id) => new mongoose.Types.ObjectId(id));
  const [sections, recordRows] = await Promise.all([
    Section.find({ _id: { $in: objectIds } }).select("stageCompletion review.stage").lean(),
    StageRecord.aggregate([
      { $match: { section: { $in: objectIds } } },
      {
        $group: {
          _id: { section: "$section", stage: "$stage", status: "$status" },
          n: { $sum: 1 },
          lengthM: { $sum: { $ifNull: ["$data.lengthM", 0] } },
          blownLengthM: { $sum: { $ifNull: ["$data.blownLengthM", 0] } },
          lastAt: { $max: "$updatedAt" },
        },
      },
    ]),
  ]);
  const records = new Map();
  for (const row of recordRows) {
    const key = `${row._id.section}:${row._id.stage}`;
    const acc = records.get(key) || { n: 0, fixes: 0, lengthM: 0, blownLengthM: 0, lastAt: null };
    acc.n += row.n;
    if (row._id.status === "REJECTED") acc.fixes += row.n;
    acc.lengthM += Number(row.lengthM) || 0;
    acc.blownLengthM += Number(row.blownLengthM) || 0;
    if (row.lastAt && (!acc.lastAt || row.lastAt > acc.lastAt)) acc.lastAt = row.lastAt;
    records.set(key, acc);
  }
  const fmt = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

  const cards = [];
  for (const section of sections) {
    const id = String(section._id);
    const restoration = restorationOfSection(id);
    // Finished: restored, or frozen by Admin
    if (restoration === "APPROVED" || section.review?.stage === "FROZEN") continue;
    const own = subsBySection.get(id) || [];
    const excavatedM = own.reduce((sum, s) => sum + (stats.get(String(s._id))?.doneM || 0), 0);
    const ductedM = records.get(`${id}:DUCTING`)?.lengthM || 0;
    let lastAt = own.reduce((max, s) => (s.updatedAt > max ? s.updatedAt : max), new Date(0));

    const stages = STAGE_ORDER.map((stage) => {
      const complete = Boolean(section.stageCompletion?.[stage]?.at);
      if (stage === "EXCAVATION") {
        const fixes = own.filter((s) => s.executionStatus === "REJECTED").length;
        const notStarted = own.filter((s) => s.executionStatus === "NOT_STARTED").length;
        const open = own.filter((s) => OPEN_SUB.includes(s.executionStatus)).length;
        const state = fixes ? "FIX" : complete ? "COMPLETE" : !own.length ? "NOT_STARTED" : "IN_PROGRESS";
        const parts = [`${fmt(excavatedM)} done`, `${own.length} subsection${own.length === 1 ? "" : "s"}`];
        if (fixes) parts.push(`${fixes} to fix`);
        else if (notStarted) parts.push(`${notStarted} not started`);
        // Nothing open left: the user's next step is a later stage, not this one
        return { key: stage, label: STAGES[stage].label, state, fixes, open, line: parts.join(" · ") };
      }
      const r = records.get(`${id}:${stage}`) || { n: 0, fixes: 0, lengthM: 0, blownLengthM: 0 };
      if (r.lastAt && r.lastAt > lastAt) lastAt = r.lastAt;
      const state = r.fixes ? "FIX" : complete ? "COMPLETE" : !r.n ? "NOT_STARTED" : "IN_PROGRESS";
      let line = r.n ? `${r.n} ${r.n === 1 ? STAGES[stage].one : STAGES[stage].many}` : "None yet";
      if (stage === "DUCTING") line = `${fmt(r.lengthM)} of ${fmt(excavatedM)} excavated`;
      if (stage === "BLOWING" && r.n) line = `${fmt(r.blownLengthM)} blown of ${fmt(ductedM)} ducted`;
      if (r.fixes) line += ` · ${r.fixes} to fix`;
      return { key: stage, label: STAGES[stage].label, state, fixes: r.fixes, open: r.n, line };
    });

    // Continue: anything sent back first, then the first stage that still needs work
    const next =
      stages.find((s) => s.state === "FIX") ||
      stages.find((s) => s.state !== "COMPLETE" && !(s.key === "EXCAVATION" && own.length && !s.open)) ||
      null;
    cards.push({
      _id: section._id,
      stages,
      next: next?.key || null,
      fixes: stages.reduce((sum, s) => sum + s.fixes, 0),
      completeCount: stages.filter((s) => s.state === "COMPLETE").length,
      restoration,
      lastAt,
    });
  }
  cards.sort((a, b) => (b.fixes > 0) - (a.fixes > 0) || new Date(b.lastAt) - new Date(a.lastAt));
  const shown = cards.slice(0, SHOWN_SECTIONS);
  const contexts = await sectionContexts(shown.map((c) => String(c._id)));
  return { total: cards.length, list: shown.map((c) => ({ ...c, ...contexts.get(String(c._id)) })) };
};

// GET /api/my-work   (viewExecution) — the work in the blocks the user may see
export const getMyWork = async (req, res) => {
  try {
    const notHidden = await visibleSections(req);
    const execSubs = { typeOfWork: { $exists: true }, ...notHidden };
    const subsWith = (executionStatus) =>
      SubSection.find({ executionStatus, ...notHidden }).sort({ updatedAt: -1 }).limit(GROUP_LIMIT);
    const [rejected, inProgress, pending, notStarted, notStartedCount, restorations, sectionIds, rejectedRecords, { subs, stats, ...overview }] = await Promise.all([
      subsWith("REJECTED"),
      subsWith("IN_PROGRESS"),
      subsWith("PENDING_APPROVAL"),
      // Not started yet in the user's blocks, in route order within a section
      SubSection.find({ ...execSubs, executionStatus: "NOT_STARTED" }).sort({ section: 1, createdAt: 1 }).limit(GROUP_LIMIT),
      SubSection.countDocuments({ ...execSubs, executionStatus: "NOT_STARTED" }),
      Restoration.find({ status: { $in: ["REJECTED", "PENDING_APPROVAL"] }, ...notHidden }).sort({ updatedAt: -1 }).lean(),
      SubSection.distinct("section", execSubs),
      StageRecord.find({ status: "REJECTED", ...notHidden }).sort({ updatedAt: -1 }).limit(GROUP_LIMIT).lean(),
      workProgress(notHidden),
    ]);

    // Sections whose subsections have all ended and whose restoration isn't submitted yet
    const summaries = await sectionExecutionSummaries(sectionIds);
    const readyIds = [...summaries].filter(([, s]) => s.restoration.status === "READY").map(([id]) => id);
    const [readyContexts, sections] = await Promise.all([
      sectionContexts(readyIds),
      activeSections(subs, stats, (id) => summaries.get(id)?.restoration.status),
    ]);

    const [rejectedCards, inProgressCards, pendingCards, notStartedCards, restorationList, recordCards] = await Promise.all([
      summarise(rejected),
      summarise(inProgress),
      summarise(pending),
      summarise(notStarted),
      restorationCards(restorations),
      stageRecordCards(rejectedRecords),
    ]);
    const subCards = (cards) => cards.map((c) => ({ kind: "subsection", ...c }));
    const needsFix = [...subCards(rejectedCards), ...recordCards, ...restorationList.filter((r) => r.status === "REJECTED")];
    const waitingApproval = [...subCards(pendingCards), ...restorationList.filter((r) => r.status === "PENDING_APPROVAL")];
    const readyForRestoration = readyIds.map((id) => ({
      kind: "restoration",
      ...readyContexts.get(id),
      status: "READY",
      total: summaries.get(id).total,
    }));

    // When each rejected item was sent back
    const sentBackAt = new Map([
      ...rejected.map((s) => [String(s._id), s.approval?.at]),
      ...rejectedRecords.map((r) => [String(r._id), r.approval?.at]),
      ...restorations.map((r) => [`r${r.section}`, r.approval?.at]),
    ]);

    res.json({
      needsFix,
      inProgress: subCards(inProgressCards),
      notStarted: subCards(notStartedCards),
      readyForRestoration,
      waitingApproval,
      counts: {
        needsFix: needsFix.length,
        inProgress: inProgressCards.length,
        notStarted: notStartedCount,
        sections: sections.total,
        waitingApproval: waitingApproval.length,
        readyForRestoration: readyForRestoration.length,
      },
      // How long the oldest item has been sitting
      oldest: {
        needsFix: oldestOf(needsFix, (c) => sentBackAt.get(c.kind === "restoration" ? `r${c.section?._id}` : String(c._id)) || c.updatedAt),
        waitingApproval: oldestOf(waitingApproval, (c) => c.submittedAt),
      },
      sections: sections.list,
      ...overview,
    });
  } catch (error) {
    sendError(res, error);
  }
};

// The section stage each section reviewer acts on
const SECTION_REVIEW_STAGE = { "ZONAL MANAGER": "ZONAL", ADMIN: "ADMIN" };

// GET /api/approvals?kind=&district=&blockProfile=&typeOfWork=&stage=
// What's waiting for this user: subsections and stage records (Cluster Head, GIS Head: the ones
// they haven't approved yet), sections (Zonal Manager at ZONAL, Admin at ADMIN) and restorations (Admin).
export const getApprovals = async (req, res) => {
  try {
    const slot = REVIEW_SLOTS[actorRole(req)];
    const sectionStage = can(req, "reviewSection") ? SECTION_REVIEW_STAGE[actorRole(req)] : null;
    const reviewsSubs = can(req, "reviewSubsection") && slot;
    const approvesRestoration = can(req, "approveRestoration");
    if (!reviewsSubs && !sectionStage && !approvesRestoration) throw new HttpError(403, "You don't review anything", { code: "FORBIDDEN" });

    const { kind, district, blockProfile, typeOfWork, stage: recordStage } = req.query;
    const sectionFilter = { blockProfile: { $exists: true } };
    const visible = await visibleSectionIds(req, "viewExecution");
    if (visible) sectionFilter._id = { $in: visible };
    if (blockProfile && mongoose.isValidObjectId(blockProfile)) sectionFilter.blockProfile = blockProfile;
    if (district) sectionFilter.district = district;
    const sectionIds = (await Section.find(sectionFilter).select("_id").lean()).map((s) => s._id);

    let subsections = [];
    if (reviewsSubs && (!kind || kind === "subsection")) {
      const filter = { section: { $in: sectionIds }, executionStatus: "PENDING_APPROVAL", [`review.${slot}.status`]: { $ne: "APPROVED" } };
      if (typeOfWork) filter.typeOfWork = typeOfWork;
      // Oldest submission first
      const subs = await SubSection.find(filter).sort({ "end.at": 1 }).limit(GROUP_LIMIT);
      const entries = await Trenching.find({ subSection: { $in: subs.map((s) => s._id) } })
        .select("subSection trenchLength accuracyAboveLimit mediaFiles")
        .lean();
      const cards = await summarise(subs);
      subsections = cards.map((card, i) => {
        const own = entries.filter((e) => String(e.subSection) === String(subs[i]._id));
        return { kind: "subsection", ...card, submittedBy: subs[i].end?.by, flags: subsectionFlags(subs[i], own, card.doneM) };
      });
    }

    let stageRecords = [];
    if (reviewsSubs && (!kind || kind === "stageRecord")) {
      const filter = { section: { $in: sectionIds }, status: "PENDING_APPROVAL", [`review.${slot}.status`]: { $ne: "APPROVED" } };
      if (recordStage) filter.stage = recordStage;
      stageRecords = await stageRecordCards(await StageRecord.find(filter).sort({ submittedAt: 1 }).limit(GROUP_LIMIT).lean());
    }

    let sections = [];
    if (sectionStage && (!kind || kind === "section")) {
      const waiting = await Section.find({ _id: { $in: sectionIds }, "review.stage": sectionStage })
        .select("name blockProfile sectionLength review.history review.zonal")
        .lean();
      const [contexts, summaries] = await Promise.all([
        sectionContexts(waiting.map((s) => String(s._id))),
        sectionExecutionSummaries(waiting.map((s) => s._id)),
      ]);
      sections = waiting
        .map((s) => ({
          kind: "section",
          ...contexts.get(String(s._id)),
          stage: sectionStage,
          sectionLength: s.sectionLength,
          subsectionCount: summaries.get(String(s._id))?.total || 0,
          // When it reached this stage
          submittedAt: [...(s.review?.history || [])].reverse().find((h) => h.type === "forwarded" || h.type === "approved")?.at,
          zonal: s.review?.zonal,
        }))
        .sort((a, b) => new Date(a.submittedAt || 0) - new Date(b.submittedAt || 0));
    }

    let restorations = [];
    if (approvesRestoration && (!kind || kind === "restoration")) {
      const pending = await Restoration.find({ section: { $in: sectionIds }, status: "PENDING_APPROVAL" })
        .sort({ submittedAt: 1 })
        .lean();
      const summaries = await sectionExecutionSummaries(pending.map((r) => r.section));
      const { accuracyLimitM } = executionLimits();
      restorations = await restorationCards(pending, (r) => {
        const summary = summaries.get(String(r.section));
        const media = r.items.flatMap((it) => [...(it.photos || []), it.video].filter(Boolean));
        return {
          itemCount: r.items.length,
          submittedBy: r.submittedBy,
          totalSubs: summary?.total || 0,
          approvedSubs: summary?.approved || 0,
          approveBlocked: (summary?.approved || 0) < (summary?.total || 0),
          flags: {
            mediaAboveLimit: media.filter((m) => m.accuracyAboveLimit || (m.locationSource === "GPS" && m.accuracy > accuracyLimitM)).length,
            uploaded: media.filter((m) => m.source === "UPLOAD").length,
            locationTyped: media.filter((m) => m.locationSource === "MANUAL").length,
          },
        };
      });
    }

    res.json({
      subsections,
      stageRecords,
      sections,
      restorations,
      counts: {
        subsections: subsections.length,
        stageRecords: stageRecords.length,
        sections: sections.length,
        restorations: restorations.length,
        total: subsections.length + stageRecords.length + sections.length + restorations.length,
      },
    });
  } catch (error) {
    sendError(res, error);
  }
};
