import path from "path";
import { fileURLToPath } from "url";
import { getDailyJobs } from "../services/daily.service.js";
import { getDailyJob } from "../services/dailyJob.service.js";

const JOB_PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "views", "dailyJob.html");

// GET /api/v1/summary/daily?circle=Rajasthan
// The last 24 hours of work in one circle, in the UGMagnetics getJobs envelope
export async function getDailyJobsController(req, res) {
  const circle = typeof req.query.circle === "string" ? req.query.circle.trim() : "";
  if (!circle) {
    return res.status(400).json({ status: "INVALID_REQUEST", error_message: "circle is required, e.g. ?circle=Rajasthan", results: null });
  }
  try {
    const results = await getDailyJobs(circle);
    res.json({ status: "OK", error_message: "", results });
  } catch (err) {
    res.status(500).json({ status: "ERROR", error_message: "Could not read the last 24 hours of work", results: null });
  }
}

// GET /api/v1/summary/daily/job/:id — the job page an entry's url opens (map, points, depth).
// The page loads its data from …/job/:id/data, so the Refresh button needs no reload.
export function getDailyJobPage(req, res) {
  res.set("Cache-Control", "no-store");
  res.sendFile(JOB_PAGE);
}

// GET /api/v1/summary/daily/job/:id/data
export async function getDailyJobData(req, res) {
  res.set("Cache-Control", "no-store");
  try {
    const result = await getDailyJob(String(req.params.id || ""));
    if (!result) return res.status(404).json({ status: "NOT_FOUND", error_message: "No such job", result: null });
    res.json({ status: "OK", error_message: "", result });
  } catch (err) {
    res.status(500).json({ status: "ERROR", error_message: "Could not read this job", result: null });
  }
}
