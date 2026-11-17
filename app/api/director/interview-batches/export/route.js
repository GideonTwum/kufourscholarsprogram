import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { requireActiveDirector, getAdminOrError } from "@/lib/director-auth";
import { recordDirectorAudit } from "@/lib/audit/director-audit";
import { INTERVIEW_ALLOCATION_TABLE } from "@/lib/director-interview-allocation";
import { INTERVIEW_SLOTS_TABLE } from "@/lib/director-interview-batches";
import { INTERVIEW_INVITEES_TABLE, isMissingInviteeRelation } from "@/lib/director-interview-invitees";
import {
  BATCH_EXPORT_ALLOCATION_SELECT,
  BATCH_EXPORT_APPLICATION_SELECT,
  BATCH_EXPORT_INVITEE_SELECT,
  BATCH_EXPORT_SLOT_SELECT,
  buildInterviewBatchExportWorkbook,
  parseBatchExportOptions,
} from "@/lib/director-interview-batch-export";
import {
  applyDirectorOperationalScope,
  fetchAllApplicationPages,
} from "@/lib/director-application-scope";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const EXPORT_PAGE_OPTS = Object.freeze({ pageSize: 1000, maxRows: 100000, errorOnCeiling: true });

async function loadSlots(admin) {
  const { data, error } = await admin
    .from(INTERVIEW_SLOTS_TABLE)
    .select(BATCH_EXPORT_SLOT_SELECT)
    .order("interview_date", { ascending: true });
  if (error) return { slots: [], error };
  return { slots: data || [], error: null };
}

async function loadApplications(admin) {
  const { data, error } = await fetchAllApplicationPages(() => {
    const query = admin
      .from("applications")
      .select(BATCH_EXPORT_APPLICATION_SELECT)
      .order("full_name", { ascending: true, nullsFirst: false });
    return applyDirectorOperationalScope(query);
  }, EXPORT_PAGE_OPTS);
  if (error) return { applications: [], error };
  return { applications: data || [], error: null };
}

async function loadAllocations(admin) {
  const { data, error } = await fetchAllApplicationPages(
    () =>
      admin
        .from(INTERVIEW_ALLOCATION_TABLE)
        .select(BATCH_EXPORT_ALLOCATION_SELECT)
        .order("application_id", { ascending: true }),
    EXPORT_PAGE_OPTS
  );
  if (error) {
    // Older schemas may omit invitation_delivery_status.
    const fallback = await fetchAllApplicationPages(
      () =>
        admin
          .from(INTERVIEW_ALLOCATION_TABLE)
          .select(
            "application_id, interview_slot_id, published_at, invitation_sent_at, response_status"
          )
          .order("application_id", { ascending: true }),
      EXPORT_PAGE_OPTS
    );
    if (fallback.error) return { allocationsByApplicationId: {}, error: fallback.error };
    const map = {};
    for (const row of fallback.data || []) {
      if (row?.application_id) map[row.application_id] = row;
    }
    return { allocationsByApplicationId: map, error: null };
  }
  const map = {};
  for (const row of data || []) {
    if (row?.application_id) map[row.application_id] = row;
  }
  return { allocationsByApplicationId: map, error: null };
}

async function loadInvitees(admin) {
  const { data, error } = await admin
    .from(INTERVIEW_INVITEES_TABLE)
    .select(BATCH_EXPORT_INVITEE_SELECT)
    .order("full_name", { ascending: true });
  if (error) {
    if (isMissingInviteeRelation(error)) return { invitees: [], unavailable: true, error: null };
    return { invitees: [], unavailable: false, error };
  }
  return { invitees: data || [], unavailable: false, error: null };
}

function xlsxResponse(buffer, filename, meta = {}) {
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": XLSX_TYPE,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Export-Count": String(meta.count ?? 0),
      "X-Export-Batch-Count": String(meta.batch_count ?? 0),
    },
  });
}

export async function POST(request) {
  const gate = await requireActiveDirector();
  if (gate.error) return gate.error;
  const adminGate = await getAdminOrError();
  if (adminGate.error) return adminGate.error;
  const admin = adminGate.admin;

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const options = parseBatchExportOptions(body);
  if (options.scope === "single" && !options.batchId) {
    return NextResponse.json({ error: "batch_id is required for single-batch export." }, { status: 400 });
  }

  const [slotsResult, appsResult, allocResult, inviteesResult] = await Promise.all([
    loadSlots(admin),
    loadApplications(admin),
    loadAllocations(admin),
    loadInvitees(admin),
  ]);

  if (slotsResult.error) {
    return NextResponse.json({ error: "Could not load interview batches." }, { status: 500 });
  }
  if (appsResult.error) {
    return NextResponse.json({ error: "Could not load applications." }, { status: 500 });
  }
  if (allocResult.error) {
    return NextResponse.json({ error: "Could not load interview allocations." }, { status: 500 });
  }
  if (inviteesResult.error) {
    return NextResponse.json({ error: "Could not load university special invitees." }, { status: 500 });
  }

  const workbook = await buildInterviewBatchExportWorkbook({
    slots: slotsResult.slots,
    applications: appsResult.applications,
    allocationsByApplicationId: allocResult.allocationsByApplicationId,
    invitees: inviteesResult.invitees,
    options,
  });

  if (!workbook.ok) {
    const status =
      workbook.code === "NOT_FOUND"
        ? 404
        : workbook.code === "DRAFT_EXCLUDED" || workbook.code === "CANCELLED_EXCLUDED"
          ? 400
          : 400;
    return NextResponse.json(
      { error: workbook.error || "Could not build export.", code: workbook.code || null },
      { status }
    );
  }

  await recordDirectorAudit({
    actor: gate.profile,
    action: "interview.batches_exported",
    entityType: "interview_slots",
    entityId: options.batchId || null,
    metadata: {
      scope: options.scope,
      include_draft: options.includeDraft,
      include_cancelled: options.includeCancelled,
      draft_only: options.draftOnly === true,
      batch_count: workbook.batch_count,
      candidate_count: workbook.count,
      filename: workbook.filename,
    },
    request,
  });

  console.info("[director-interview-batch-export]", {
    scope: options.scope,
    batch_id: options.batchId,
    include_draft: options.includeDraft,
    batch_count: workbook.batch_count,
    count: workbook.count,
  });

  return xlsxResponse(workbook.buffer, workbook.filename, {
    count: workbook.count,
    batch_count: workbook.batch_count,
  });
}
