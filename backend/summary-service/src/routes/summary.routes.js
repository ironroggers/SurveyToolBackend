import { Router } from "express";
import {
  getSummaryController,
  listSheetNames,
  getSheetDataController,
  listSummaryDocs,
  createSummaryDoc,
  getSummaryDocById,
  updateSummaryDocById,
  deleteSummaryDocById,
  deleteSummarySheet,
  createSummaryBulk,
} from "../controllers/summary.controller.js";

import { getDailyJobsController } from "../controllers/daily.controller.js";

export const summaryRouter = Router();

// Today's field work in one circle, for BSNL's daily update (live, from the app's data)
summaryRouter.get("/daily", getDailyJobsController);

// Aggregated summary (computed, not the collection)
summaryRouter.get("/", getSummaryController);

// Summary collection CRUD
summaryRouter.get("/sheets", listSheetNames);
summaryRouter.get("/sheets/:sheetName", getSheetDataController);

summaryRouter.get("/records", listSummaryDocs);
summaryRouter.post("/records", createSummaryDoc);
summaryRouter.post("/records/bulk", createSummaryBulk);
summaryRouter.get("/records/:id", getSummaryDocById);
summaryRouter.put("/records/:id", updateSummaryDocById);
summaryRouter.delete("/records/:id", deleteSummaryDocById);
summaryRouter.delete("/sheets/:sheetName", deleteSummarySheet);
