// Helpers shared by the daily endpoint, its job pages and the demo data

export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

// "2026-12-21 14:05:09" in IST, like UGMagnetics' lastDepthCapturedAt
export function istTime(value) {
  if (!value) return null;
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return null;
  return new Date(time + IST_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
}

export const round = (value, places = 2) =>
  Number.isFinite(value) ? Math.round(value * 10 ** places) / 10 ** places : null;

// The link to a job's page, sent to BSNL as the entry's url.
// SUMMARY_PUBLIC_URL is the address BSNL can reach the summary service at.
export function jobUrl(id) {
  const base = (process.env.SUMMARY_PUBLIC_URL || "https://summary.annuprojects.com").trim().replace(/\/$/, "");
  return `${base}/api/v1/summary/daily/job/${id}`;
}

// Totals over a job's points: count, length laid, depth. lengthM overrides the length
// for jobs with no points (a duct or blowing run)
export function totalsOf(points, lengthM = null) {
  const depths = points.map((p) => p.depthM).filter((d) => d !== null && d > 0);
  const laid = points.reduce((t, p) => t + (p.lengthM || 0), 0);
  return {
    points: points.length,
    lengthM: lengthM ?? (points.length ? round(laid) : null),
    avgDepthM: depths.length ? round(depths.reduce((t, d) => t + d, 0) / depths.length) : null,
    minDepthM: depths.length ? round(Math.min(...depths)) : null,
    maxDepthM: depths.length ? round(Math.max(...depths)) : null,
  };
}
