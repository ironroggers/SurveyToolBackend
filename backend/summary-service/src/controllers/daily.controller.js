import { getDailyJobs } from "../services/daily.service.js";

// GET /api/v1/summary/daily?circle=Rajasthan
// Today's work (IST) in one circle, in the UGMagnetics getJobs envelope
export async function getDailyJobsController(req, res) {
  const circle = typeof req.query.circle === "string" ? req.query.circle.trim() : "";
  if (!circle) {
    return res.status(400).json({ status: "INVALID_REQUEST", error_message: "circle is required, e.g. ?circle=Rajasthan", results: null });
  }
  try {
    const results = await getDailyJobs(circle);
    res.json({ status: "OK", error_message: "", results });
  } catch (err) {
    res.status(500).json({ status: "ERROR", error_message: "Could not read today's work", results: null });
  }
}
