/**
 * Director Interview Batches Excel export.
 * Reuses ExcelJS + spreadsheet sanitization. Does not mutate assignments.
 */

import ExcelJS from "exceljs";
import { sanitizeSpreadsheetCell } from "./director-application-export.js";
import { isInterviewSlotPublished } from "./director-interview-batches.js";
import { UNIVERSITY_INVITEE_LABEL } from "./director-interview-invitees.js";

export const BATCH_EXPORT_CANDIDATE_TYPES = Object.freeze({
  APPLICANT: "Regular Applicant",
  SPECIAL_INVITEE: "University Special Invitee",
});

export const BATCH_EXPORT_COLUMNS = Object.freeze([
  { header: "Batch name", key: "batch_name", width: 22 },
  { header: "Interview date", key: "interview_date", width: 14 },
  { header: "Start time", key: "start_time", width: 12 },
  { header: "End time", key: "end_time", width: 12 },
  { header: "Candidate type", key: "candidate_type", width: 26 },
  { header: "Application ID", key: "application_id", width: 38 },
  { header: "Full name", key: "full_name", width: 28 },
  { header: "Institution / university", key: "institution", width: 28 },
  { header: "Programme of study", key: "programme", width: 28 },
  { header: "Email", key: "email", width: 32 },
  { header: "Phone number", key: "phone", width: 18 },
  { header: "Invitation delivery status", key: "invitation_delivery_status", width: 24 },
  { header: "Confirmation / response status", key: "response_status", width: 28 },
  { header: "Assignment state", key: "assignment_state", width: 14 },
]);

export const BATCH_SUMMARY_COLUMNS = Object.freeze([
  { header: "Batch name", key: "batch_name", width: 22 },
  { header: "Interview date", key: "interview_date", width: 14 },
  { header: "Start time", key: "start_time", width: 12 },
  { header: "End time", key: "end_time", width: 12 },
  { header: "Batch status", key: "batch_status", width: 14 },
  { header: "Publication", key: "publication", width: 14 },
  { header: "Assigned total", key: "assigned_total", width: 14 },
  { header: "Regular applicants", key: "applicant_count", width: 18 },
  { header: "University special invitees", key: "invitee_count", width: 26 },
  { header: "Invitations sent", key: "invitations_sent", width: 16 },
  { header: "Invitations pending", key: "invitations_pending", width: 18 },
  { header: "Invitations failed", key: "invitations_failed", width: 16 },
  { header: "Attendance confirmed", key: "attendance_confirmed", width: 18 },
]);

export const BATCH_EXPORT_APPLICATION_SELECT =
  "id, status, full_name, phone, university, program, interview_slot_id, profiles!applications_user_id_fkey(full_name, email)";

export const BATCH_EXPORT_ALLOCATION_SELECT =
  "application_id, interview_slot_id, published_at, invitation_sent_at, invitation_delivery_status, response_status";

export const BATCH_EXPORT_INVITEE_SELECT =
  "id, full_name, university, email, whatsapp_phone, programme_of_study, interview_slot_id, published_at, invitation_sent_at, invitation_delivery_status, response_status";

export const BATCH_EXPORT_SLOT_SELECT =
  "id, batch_name, interview_date, interview_time, end_time, status, published_at, invitation_sent_at, capacity, location";

function textOrBlank(value) {
  if (value == null) return "";
  return String(value).trim();
}

/** Ghana interview dates are stored as YYYY-MM-DD local calendar dates — do not shift via UTC. */
export function formatBatchExportDate(value) {
  if (!value) return "";
  const raw = String(value).trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : raw.slice(0, 10);
}

/** Clock times stored as HH:MM[:SS] — keep Ghana local clock strings. */
export function formatBatchExportTime(value) {
  if (!value) return "";
  const raw = String(value).trim();
  const match = raw.match(/^(\d{1,2}:\d{2})/);
  return match ? match[1].padStart(5, "0") : raw.slice(0, 5);
}

export function sanitizeBatchSheetName(name, fallback = "Batch") {
  const cleaned = String(name || fallback)
    .replace(/[\\/*?[\]:]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 31);
  return cleaned || fallback;
}

export function slugifyBatchFilenamePart(name) {
  const cleaned = String(name || "Batch")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return cleaned || "Batch";
}

export function singleBatchExportFilename(slot, now = new Date()) {
  const date = formatBatchExportDate(slot?.interview_date) || formatBatchExportDate(now.toISOString());
  return `KSP_${slugifyBatchFilenamePart(slot?.batch_name || "Batch")}_${date}.xlsx`;
}

export function allBatchesExportFilename(now = new Date()) {
  const year = String(now.getFullYear());
  return `KSP_All_Interview_Batches_${year}.xlsx`;
}

export function parseBatchExportOptions(input = {}) {
  const scope = String(input.scope || "").toLowerCase() === "single" ? "single" : "all";
  const batchId = String(input.batch_id || input.batchId || "").trim() || null;
  const draftOnly = input.draft_only === true || input.draftOnly === true;
  const includeDraft =
    draftOnly || input.include_draft === true || input.includeDraft === true;
  const includeCancelled =
    input.include_cancelled === true || input.includeCancelled === true;
  return { scope, batchId, includeDraft, includeCancelled, draftOnly };
}

export function slotIsCancelled(slot) {
  return (slot?.status || "scheduled") === "cancelled";
}

export function slotIsExportable(slot, { includeDraft = false, includeCancelled = false } = {}) {
  if (!slot?.id) return false;
  if (slotIsCancelled(slot) && !includeCancelled) return false;
  if (slotIsCancelled(slot) && includeCancelled) return true;
  if (isInterviewSlotPublished(slot) || slot.status === "completed") return true;
  if (includeDraft && (slot.status || "scheduled") === "scheduled") return true;
  return false;
}

function invitationDeliveryLabel(row = {}) {
  const status = textOrBlank(row.invitation_delivery_status);
  if (status) return status;
  if (row.invitation_sent_at) return "sent";
  if (row.published_at) return "pending";
  return "";
}

function assignmentStateLabel({ slotPublished, rowPublished }) {
  if (slotPublished || rowPublished) return "published";
  return "draft";
}

export function buildApplicantBatchExportRecord({ app, allocation, slot }) {
  const slotPublished = isInterviewSlotPublished(slot) || slot?.status === "completed";
  const rowPublished = Boolean(allocation?.published_at || app?.interview_slot_id === slot?.id);
  return {
    batch_id: slot?.id || "",
    batch_name: textOrBlank(slot?.batch_name),
    interview_date: formatBatchExportDate(slot?.interview_date),
    start_time: formatBatchExportTime(slot?.interview_time),
    end_time: formatBatchExportTime(slot?.end_time),
    candidate_type: BATCH_EXPORT_CANDIDATE_TYPES.APPLICANT,
    application_id: app?.id || "",
    special_invitee_id: "",
    full_name: textOrBlank(app?.full_name || app?.profiles?.full_name),
    institution: textOrBlank(app?.university),
    programme: textOrBlank(app?.program),
    email: textOrBlank(app?.profiles?.email || app?.email),
    phone: textOrBlank(app?.phone),
    invitation_delivery_status: invitationDeliveryLabel(allocation || {}),
    response_status: textOrBlank(allocation?.response_status),
    assignment_state: assignmentStateLabel({
      slotPublished,
      rowPublished,
    }),
    sort_key: `a:${app?.id || ""}`,
  };
}

export function buildInviteeBatchExportRecord({ invitee, slot }) {
  const slotPublished = isInterviewSlotPublished(slot) || slot?.status === "completed";
  const rowPublished = Boolean(invitee?.published_at || invitee?.invitation_sent_at);
  return {
    batch_id: slot?.id || "",
    batch_name: textOrBlank(slot?.batch_name),
    interview_date: formatBatchExportDate(slot?.interview_date),
    start_time: formatBatchExportTime(slot?.interview_time),
    end_time: formatBatchExportTime(slot?.end_time),
    candidate_type: BATCH_EXPORT_CANDIDATE_TYPES.SPECIAL_INVITEE,
    application_id: "",
    special_invitee_id: invitee?.id || "",
    full_name: textOrBlank(invitee?.full_name),
    institution: textOrBlank(invitee?.university),
    programme: textOrBlank(invitee?.programme_of_study),
    email: textOrBlank(invitee?.email),
    phone: textOrBlank(invitee?.whatsapp_phone),
    invitation_delivery_status: invitationDeliveryLabel(invitee || {}),
    response_status: textOrBlank(invitee?.response_status),
    assignment_state: assignmentStateLabel({
      slotPublished,
      rowPublished,
    }),
    sort_key: `i:${invitee?.id || ""}`,
  };
}

/**
 * Collect unique occupants for a batch.
 * Applicants: allocation.interview_slot_id OR applications.interview_slot_id.
 * Invitees: interview_special_invitees.interview_slot_id.
 * Dedupes by candidate type + id.
 */
export function collectBatchExportRows({
  slot,
  applications = [],
  allocationsByApplicationId = {},
  invitees = [],
  includeDraft = false,
} = {}) {
  // Caller selects which slots are exportable. Here we only collect occupants of this slot.
  if (!slot?.id) return [];
  if (!includeDraft && !isInterviewSlotPublished(slot) && slot.status !== "completed") {
    return [];
  }

  const rows = [];
  const seen = new Set();

  for (const app of applications || []) {
    if (!app?.id) continue;
    const allocation = allocationsByApplicationId[app.id] || null;
    const assignedSlotId = allocation?.interview_slot_id || null;
    const appSlotId = app.interview_slot_id || null;
    const onBatch = assignedSlotId === slot.id || appSlotId === slot.id;
    if (!onBatch) continue;

    const key = `a:${app.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(buildApplicantBatchExportRecord({ app, allocation, slot }));
  }

  for (const invitee of invitees || []) {
    if (!invitee?.id) continue;
    if (invitee.interview_slot_id !== slot.id) continue;

    const key = `i:${invitee.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(buildInviteeBatchExportRecord({ invitee, slot }));
  }

  rows.sort((a, b) => {
    const name = String(a.full_name || "").localeCompare(String(b.full_name || ""), undefined, {
      sensitivity: "base",
    });
    if (name) return name;
    return String(a.sort_key).localeCompare(String(b.sort_key));
  });
  return rows;
}

export function selectBatchesForExport(
  slots = [],
  { batchId = null, includeDraft = false, includeCancelled = false, draftOnly = false } = {}
) {
  let list = [...(slots || [])];
  if (batchId) list = list.filter((slot) => slot.id === batchId);
  list = list.filter((slot) => slotIsExportable(slot, { includeDraft, includeCancelled }));
  if (draftOnly) {
    list = list.filter(
      (slot) =>
        !isInterviewSlotPublished(slot) &&
        slot.status !== "completed" &&
        (slot.status || "scheduled") === "scheduled"
    );
  }
  list.sort((a, b) => {
    const dateCmp = String(a.interview_date || "").localeCompare(String(b.interview_date || ""));
    if (dateCmp) return dateCmp;
    const timeCmp = String(a.interview_time || "").localeCompare(String(b.interview_time || ""));
    if (timeCmp) return timeCmp;
    return String(a.batch_name || "").localeCompare(String(b.batch_name || ""), undefined, {
      sensitivity: "base",
    });
  });
  return list;
}

export function buildBatchSummaryRecord(slot, candidateRows = []) {
  const invitations = { sent: 0, pending: 0, failed: 0, skipped: 0 };
  let attendanceConfirmed = 0;
  let applicants = 0;
  let invitees = 0;
  for (const row of candidateRows) {
    if (row.candidate_type === BATCH_EXPORT_CANDIDATE_TYPES.APPLICANT) applicants += 1;
    if (row.candidate_type === BATCH_EXPORT_CANDIDATE_TYPES.SPECIAL_INVITEE) invitees += 1;
    const delivery = String(row.invitation_delivery_status || "").toLowerCase();
    if (delivery === "sent") invitations.sent += 1;
    else if (delivery === "failed") invitations.failed += 1;
    else if (delivery === "skipped") invitations.skipped += 1;
    else if (delivery === "pending") invitations.pending += 1;
    if (String(row.response_status || "") === "attendance_confirmed") attendanceConfirmed += 1;
  }
  const published = isInterviewSlotPublished(slot) || slot?.status === "completed";
  return {
    batch_id: slot?.id || "",
    batch_name: textOrBlank(slot?.batch_name),
    interview_date: formatBatchExportDate(slot?.interview_date),
    start_time: formatBatchExportTime(slot?.interview_time),
    end_time: formatBatchExportTime(slot?.end_time),
    batch_status: textOrBlank(slot?.status || "scheduled"),
    publication: published ? "published" : "draft",
    assigned_total: candidateRows.length,
    applicant_count: applicants,
    invitee_count: invitees,
    invitations_sent: invitations.sent,
    invitations_pending: invitations.pending,
    invitations_failed: invitations.failed,
    attendance_confirmed: attendanceConfirmed,
  };
}

function addSheet(workbook, name, columns, records) {
  const sheet = workbook.addWorksheet(sanitizeBatchSheetName(name));
  sheet.columns = columns.map((column) => ({
    header: column.header,
    key: column.key,
    width: column.width || 18,
  }));
  for (const record of records || []) {
    const safe = {};
    for (const column of columns) {
      safe[column.key] = sanitizeSpreadsheetCell(record?.[column.key]);
    }
    const added = sheet.addRow(safe);
    added.eachCell((cell) => {
      if (typeof cell.value === "string") cell.value = String(cell.value);
    });
  }
  sheet.getRow(1).font = { bold: true };
  return sheet;
}

/**
 * Build export rows + workbook for selected batches.
 */
export async function buildInterviewBatchExportWorkbook({
  slots = [],
  applications = [],
  allocationsByApplicationId = {},
  invitees = [],
  options = {},
} = {}) {
  const parsed = parseBatchExportOptions(options);
  const selectedSlots = selectBatchesForExport(slots, parsed);

  if (parsed.scope === "single" && !parsed.batchId) {
    return { ok: false, error: "batch_id is required for single-batch export." };
  }
  if (parsed.scope === "single" && parsed.batchId && selectedSlots.length === 0) {
    const raw = (slots || []).find((s) => s.id === parsed.batchId);
    if (!raw) return { ok: false, error: "Batch not found.", code: "NOT_FOUND" };
    if (slotIsCancelled(raw) && !parsed.includeCancelled) {
      return {
        ok: false,
        error: "Cancelled batches are excluded by default. Enable include_cancelled to export them.",
        code: "CANCELLED_EXCLUDED",
      };
    }
    if (!parsed.includeDraft && !isInterviewSlotPublished(raw) && raw.status !== "completed") {
      return {
        ok: false,
        error: "Draft batches are excluded by default. Enable include_draft to export draft assignments.",
        code: "DRAFT_EXCLUDED",
      };
    }
    return { ok: false, error: "Batch is not available for export.", code: "NOT_EXPORTABLE" };
  }

  const batchPayloads = selectedSlots.map((slot) => {
    const rows = collectBatchExportRows({
      slot,
      applications,
      allocationsByApplicationId,
      invitees,
      includeDraft: parsed.includeDraft,
    });
    return {
      slot,
      rows,
      summary: buildBatchSummaryRecord(slot, rows),
    };
  });

  const masterRows = batchPayloads.flatMap((payload) => payload.rows);
  const summaryRows = batchPayloads.map((payload) => payload.summary);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Kufuor Scholars Program";
  workbook.created = new Date();

  if (parsed.scope === "all") {
    addSheet(workbook, "Summary", BATCH_SUMMARY_COLUMNS, summaryRows);
    addSheet(workbook, "All candidates", BATCH_EXPORT_COLUMNS, masterRows);
    const usedNames = new Set(["Summary", "All candidates"]);
    for (const payload of batchPayloads) {
      let name = sanitizeBatchSheetName(payload.slot.batch_name || "Batch");
      let n = 2;
      while (usedNames.has(name)) {
        const suffix = ` (${n})`;
        name = sanitizeBatchSheetName(
          `${String(payload.slot.batch_name || "Batch").slice(0, 31 - suffix.length)}${suffix}`
        );
        n += 1;
      }
      usedNames.add(name);
      addSheet(workbook, name, BATCH_EXPORT_COLUMNS, payload.rows);
    }
  } else {
    const slot = selectedSlots[0];
    addSheet(workbook, "Summary", BATCH_SUMMARY_COLUMNS, summaryRows);
    addSheet(
      workbook,
      sanitizeBatchSheetName(slot?.batch_name || "Batch"),
      BATCH_EXPORT_COLUMNS,
      masterRows
    );
  }

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const filename =
    parsed.scope === "single"
      ? singleBatchExportFilename(selectedSlots[0])
      : allBatchesExportFilename();

  return {
    ok: true,
    buffer,
    filename,
    count: masterRows.length,
    batch_count: selectedSlots.length,
    summary_rows: summaryRows,
    records: masterRows,
    options: parsed,
  };
}
