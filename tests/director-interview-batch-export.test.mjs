import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ExcelJS from "exceljs";

import { sanitizeSpreadsheetCell } from "../lib/director-application-export.js";
import {
  allBatchesExportFilename,
  buildInterviewBatchExportWorkbook,
  collectBatchExportRows,
  formatBatchExportDate,
  formatBatchExportTime,
  parseBatchExportOptions,
  selectBatchesForExport,
  singleBatchExportFilename,
  slotIsExportable,
} from "../lib/director-interview-batch-export.js";

const routeSource = readFileSync(
  resolve("app/api/director/interview-batches/export/route.js"),
  "utf8"
);
const uiSource = readFileSync(
  resolve("components/director/DirectorPublishedInterviews.jsx"),
  "utf8"
);

const publishedSlot = {
  id: "slot-pub",
  batch_name: "Batch 1",
  interview_date: "2026-11-17",
  interview_time: "09:00:00",
  end_time: "10:00:00",
  status: "scheduled",
  published_at: "2026-11-10T10:00:00Z",
};
const draftSlot = {
  id: "slot-draft",
  batch_name: "Batch Draft",
  interview_date: "2026-11-18",
  interview_time: "11:00",
  end_time: "12:00",
  status: "scheduled",
  published_at: null,
};
const cancelledSlot = {
  id: "slot-cancelled",
  batch_name: "Batch Cancelled",
  interview_date: "2026-11-19",
  interview_time: "08:00",
  end_time: "09:00",
  status: "cancelled",
  published_at: "2026-11-01T10:00:00Z",
};
const completedSlot = {
  id: "slot-done",
  batch_name: "Batch Done",
  interview_date: "2026-11-16",
  interview_time: "13:00",
  end_time: "14:00",
  status: "completed",
  published_at: "2026-11-01T10:00:00Z",
};

const applications = [
  {
    id: "app-1",
    full_name: "Ama Mensah",
    phone: "0241111111",
    university: "University of Ghana",
    program: "Economics",
    interview_slot_id: "slot-pub",
    profiles: { full_name: "Ama Mensah", email: "ama@example.com" },
  },
  {
    id: "app-2",
    full_name: "Kojo Boateng",
    phone: "0242222222",
    university: "KNUST",
    program: "Computer Science",
    interview_slot_id: null,
    profiles: { email: "kojo@example.com" },
  },
  {
    id: "app-dup",
    full_name: "Dup Candidate",
    phone: "0243333333",
    university: "UG",
    program: "Law",
    interview_slot_id: "slot-pub",
    profiles: { email: "dup@example.com" },
  },
];

const allocationsByApplicationId = {
  "app-1": {
    application_id: "app-1",
    interview_slot_id: "slot-pub",
    published_at: "2026-11-10T10:00:00Z",
    invitation_delivery_status: "sent",
    response_status: "attendance_confirmed",
  },
  "app-2": {
    application_id: "app-2",
    interview_slot_id: "slot-draft",
    published_at: null,
    invitation_delivery_status: null,
    response_status: null,
  },
  "app-dup": {
    application_id: "app-dup",
    interview_slot_id: "slot-pub",
    published_at: "2026-11-10T10:00:00Z",
    invitation_delivery_status: "pending",
    response_status: "awaiting_response",
  },
};

const invitees = [
  {
    id: "inv-1",
    full_name: "Adaeze Okonkwo",
    university: "University of Oxford",
    email: "adaeze@oxford.example",
    whatsapp_phone: "+447700900123",
    programme_of_study: "PPE",
    interview_slot_id: "slot-pub",
    published_at: "2026-11-10T10:00:00Z",
    invitation_delivery_status: "sent",
    response_status: "attendance_confirmed",
  },
  {
    id: "inv-draft",
    full_name: "Draft Invitee",
    university: "Ashesi",
    email: "draft@ashesi.example",
    whatsapp_phone: "0249999999",
    programme_of_study: null,
    interview_slot_id: "slot-draft",
    published_at: null,
    invitation_delivery_status: null,
    response_status: null,
  },
];

test("single-batch export includes applicants and special invitees for that batch only", async () => {
  const built = await buildInterviewBatchExportWorkbook({
    slots: [publishedSlot, draftSlot, cancelledSlot],
    applications,
    allocationsByApplicationId,
    invitees,
    options: { scope: "single", batch_id: "slot-pub" },
  });
  assert.equal(built.ok, true);
  assert.equal(built.batch_count, 1);
  assert.equal(built.count, 3);
  assert.ok(built.records.some((r) => r.application_id === "app-1"));
  assert.ok(built.records.some((r) => r.special_invitee_id === "inv-1"));
  assert.ok(built.records.every((r) => r.batch_name === "Batch 1"));
  assert.equal(built.filename, "KSP_Batch_1_2026-11-17.xlsx");

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(built.buffer);
  assert.ok(workbook.worksheets.length >= 2);
  assert.equal(workbook.getWorksheet("Summary").name, "Summary");
});

test("all-batches export builds summary, master, and per-batch sheets", async () => {
  const built = await buildInterviewBatchExportWorkbook({
    slots: [publishedSlot, completedSlot, draftSlot, cancelledSlot],
    applications,
    allocationsByApplicationId,
    invitees,
    options: { scope: "all" },
  });
  assert.equal(built.ok, true);
  assert.equal(built.batch_count, 2);
  assert.match(built.filename, /^KSP_All_Interview_Batches_\d{4}\.xlsx$/);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(built.buffer);
  const names = workbook.worksheets.map((ws) => ws.name);
  assert.ok(names.includes("Summary"));
  assert.ok(names.includes("All candidates"));
  assert.ok(names.includes("Batch 1"));
  assert.ok(names.includes("Batch Done"));
  assert.ok(!names.includes("Batch Draft"));
  assert.ok(!names.includes("Batch Cancelled"));
});

test("draft versus published assignment selection", () => {
  assert.equal(slotIsExportable(publishedSlot, { includeDraft: false }), true);
  assert.equal(slotIsExportable(draftSlot, { includeDraft: false }), false);
  assert.equal(slotIsExportable(draftSlot, { includeDraft: true }), true);
  assert.equal(slotIsExportable(cancelledSlot, { includeDraft: true }), false);
  assert.equal(slotIsExportable(cancelledSlot, { includeCancelled: true }), true);

  const publishedRows = collectBatchExportRows({
    slot: publishedSlot,
    applications,
    allocationsByApplicationId,
    invitees,
    includeDraft: false,
  });
  assert.equal(publishedRows.length, 3);

  const draftExcluded = collectBatchExportRows({
    slot: draftSlot,
    applications,
    allocationsByApplicationId,
    invitees,
    includeDraft: false,
  });
  assert.equal(draftExcluded.length, 0);

  const draftIncluded = collectBatchExportRows({
    slot: draftSlot,
    applications,
    allocationsByApplicationId,
    invitees,
    includeDraft: true,
  });
  assert.equal(draftIncluded.length, 2);
  assert.ok(draftIncluded.every((r) => r.assignment_state === "draft"));

  const draftOnly = selectBatchesForExport([publishedSlot, draftSlot, completedSlot], {
    includeDraft: true,
    draftOnly: true,
  });
  assert.deepEqual(
    draftOnly.map((s) => s.id),
    ["slot-draft"]
  );
});

test("cancelled batches excluded by default and missing fields stay blank", async () => {
  const selected = selectBatchesForExport([publishedSlot, cancelledSlot], {});
  assert.deepEqual(
    selected.map((s) => s.id),
    ["slot-pub"]
  );

  const sparseApp = {
    id: "app-sparse",
    full_name: "Sparse Person",
    phone: null,
    university: null,
    program: null,
    interview_slot_id: "slot-pub",
    profiles: { email: null },
  };
  const rows = collectBatchExportRows({
    slot: publishedSlot,
    applications: [sparseApp],
    allocationsByApplicationId: {
      "app-sparse": {
        application_id: "app-sparse",
        interview_slot_id: "slot-pub",
        published_at: "2026-11-10T10:00:00Z",
      },
    },
    invitees: [],
    includeDraft: false,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phone, "");
  assert.equal(rows[0].institution, "");
  assert.equal(rows[0].programme, "");
  assert.equal(rows[0].email, "");
  assert.equal(rows[0].invitation_delivery_status, "pending");
});

test("duplicate prevention keeps one row per applicant even if allocation and application both point at batch", () => {
  const rows = collectBatchExportRows({
    slot: publishedSlot,
    applications: [applications[0], applications[0]],
    allocationsByApplicationId,
    invitees: [invitees[0], invitees[0]],
    includeDraft: false,
  });
  assert.equal(rows.filter((r) => r.application_id === "app-1").length, 1);
  assert.equal(rows.filter((r) => r.special_invitee_id === "inv-1").length, 1);
});

test("date and time formatting preserve Ghana local clock strings", () => {
  assert.equal(formatBatchExportDate("2026-11-17"), "2026-11-17");
  assert.equal(formatBatchExportDate("2026-11-17T00:00:00.000Z"), "2026-11-17");
  assert.equal(formatBatchExportTime("09:00:00"), "09:00");
  assert.equal(formatBatchExportTime("9:00"), "09:00");
  assert.equal(singleBatchExportFilename(publishedSlot), "KSP_Batch_1_2026-11-17.xlsx");
  assert.match(allBatchesExportFilename(new Date("2026-11-17T12:00:00Z")), /2026/);
});

test("spreadsheet formula injection is neutralized in workbook cells", async () => {
  assert.equal(sanitizeSpreadsheetCell("=HYPERLINK(\"http://evil\")"), "'=HYPERLINK(\"http://evil\")");
  assert.equal(sanitizeSpreadsheetCell("+cmd"), "'+cmd");
  assert.equal(sanitizeSpreadsheetCell("-1+1"), "'-1+1");
  assert.equal(sanitizeSpreadsheetCell("@sum"), "'@sum");

  const built = await buildInterviewBatchExportWorkbook({
    slots: [publishedSlot],
    applications: [
      {
        id: "app-evil",
        full_name: "=cmd|'/c calc'!A0",
        phone: "+123",
        university: "@University",
        program: "-Law",
        interview_slot_id: "slot-pub",
        profiles: { email: "+evil@example.com" },
      },
    ],
    allocationsByApplicationId: {
      "app-evil": {
        application_id: "app-evil",
        interview_slot_id: "slot-pub",
        published_at: "2026-11-10T10:00:00Z",
        invitation_delivery_status: "sent",
        response_status: "awaiting_response",
      },
    },
    invitees: [],
    options: { scope: "single", batch_id: "slot-pub" },
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(built.buffer);
  const sheet = workbook.worksheets.find((ws) => ws.name === "Batch 1");
  const values = sheet.getRow(2).values.slice(1).map(String);
  assert.ok(values.some((v) => v.startsWith("'=")));
  assert.ok(values.some((v) => v.startsWith("'@")));
  assert.ok(values.some((v) => v.startsWith("'-")));
  assert.ok(values.some((v) => v.startsWith("'+")));
});

test("empty exports still succeed with headers", async () => {
  const built = await buildInterviewBatchExportWorkbook({
    slots: [publishedSlot],
    applications: [],
    allocationsByApplicationId: {},
    invitees: [],
    options: { scope: "single", batch_id: "slot-pub" },
  });
  assert.equal(built.ok, true);
  assert.equal(built.count, 0);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(built.buffer);
  assert.ok(workbook.worksheets.length >= 1);
  assert.equal(workbook.getWorksheet("Summary").getRow(1).getCell(1).value, "Batch name");
});

test("API requires active director and does not mutate assignments", () => {
  assert.match(routeSource, /requireActiveDirector/);
  assert.match(routeSource, /interview\.batches_exported/);
  assert.match(routeSource, /buildInterviewBatchExportWorkbook/);
  assert.doesNotMatch(routeSource, /\.update\(/);
  assert.doesNotMatch(routeSource, /\.insert\(/);
  assert.doesNotMatch(routeSource, /publishBatch|sendInvitation|access_token/);
});

test("UI exposes Download This Batch and Download All Batches controls", () => {
  assert.match(uiSource, /Download All Batches/);
  assert.match(uiSource, /Download Draft Batches/);
  assert.match(uiSource, /Download this batch|Download this draft batch/);
  assert.match(uiSource, /\/api\/director\/interview-batches\/export/);
  assert.match(uiSource, /include_draft/);
});

test("parse options and draft exclusion errors", async () => {
  assert.deepEqual(parseBatchExportOptions({ scope: "single", batch_id: "x" }), {
    scope: "single",
    batchId: "x",
    includeDraft: false,
    includeCancelled: false,
    draftOnly: false,
  });
  const draftBlocked = await buildInterviewBatchExportWorkbook({
    slots: [draftSlot],
    applications,
    allocationsByApplicationId,
    invitees,
    options: { scope: "single", batch_id: "slot-draft" },
  });
  assert.equal(draftBlocked.ok, false);
  assert.equal(draftBlocked.code, "DRAFT_EXCLUDED");
});
