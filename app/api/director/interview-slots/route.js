import { NextResponse } from "next/server";
import { requireActiveDirector, getAdminOrError } from "@/lib/director-auth";
import { INTERVIEW_ALLOCATION_TABLE } from "@/lib/director-interview-allocation";
import { summarizeBatchOccupancy } from "@/lib/director-interview-batches";
import { summarizeInvitationDelivery } from "@/lib/director-interview-capacity";
import {
  attachInviteePanelEvaluations,
  fetchInterviewInvitees,
  occupancyIncludingInvitees,
  summarizeInviteeCounts,
} from "@/lib/director-interview-invitees";
import {
  attachLocationConfirmations,
  fetchInterviewLocationConfirmationsMap,
} from "@/lib/director-interview-location";
import {
  STUDY_LOCATION_UNCONFIRMED_LABEL,
  hasLocationConfirmation,
  studyInstitutionDisplay,
  studyRegionLabel,
  studyTownDisplay,
} from "@/lib/director-location-filter";
import {
  presentApplicantAssignment,
  summarizeAssignmentCounts,
} from "@/lib/director-interview-assignment";

const INTERVIEW_APP_STATUSES = [
  "stage_2_approved",
  "interview_review_pending",
  "called_for_interview",
  "interview",
];

export async function GET() {
  const gate = await requireActiveDirector();
  if (gate.error) return gate.error;

  const adminGate = await getAdminOrError();
  if (adminGate.error) return adminGate.error;
  const admin = adminGate.admin;

  const { data: slots, error: slotsError } = await admin
    .from("interview_slots")
    .select("*")
    .order("interview_date", { ascending: true });

  if (slotsError) {
    return NextResponse.json({ error: "Failed to load interview slots" }, { status: 500 });
  }

  let applications = [];
  const { data: appsJoined, error: appsError } = await admin
    .from("applications")
    .select(
      "id, status, full_name, university, submitted_at, interview_slot_id, interview_shortlisted_at, interview_date, interview_time, interview_location, updated_at, profiles!applications_user_id_fkey(full_name, email)"
    )
    .in("status", INTERVIEW_APP_STATUSES)
    .order("updated_at", { ascending: false });

  if (appsError) {
    const { data: appsFallback } = await admin
      .from("applications")
      .select(
        "id, status, full_name, university, submitted_at, interview_slot_id, interview_shortlisted_at, interview_date, interview_time, interview_location, updated_at"
      )
      .in("status", INTERVIEW_APP_STATUSES);
    applications = appsFallback || [];
  } else {
    applications = appsJoined || [];
  }

  const appIds = applications.map((a) => a.id);
  const assessmentByApp = {};
  if (appIds.length) {
    const { data: assessments } = await admin
      .from("application_assessments")
      .select(
        "application_id, recommendation, overall_score, submitted_at, assessor_name_snapshot"
      )
      .in("application_id", appIds)
      .order("submitted_at", { ascending: false });

    for (const row of assessments || []) {
      if (!assessmentByApp[row.application_id]) {
        assessmentByApp[row.application_id] = {
          recommendation: row.recommendation || null,
          overall_score: row.overall_score ?? null,
          submitted_at: row.submitted_at || null,
          assessor_name: row.assessor_name_snapshot || null,
        };
      }
    }
  }

  const confirmationsById = await fetchInterviewLocationConfirmationsMap(admin, appIds);
  const confirmations = confirmationsById.__error ? {} : confirmationsById;
  const withLocations = attachLocationConfirmations(
    applications.map((app) => ({ id: app.id, app, location_confirmation: confirmations[app.id] || null })),
    confirmations
  );
  const confirmationByAppId = Object.fromEntries(
    withLocations.map((row) => [row.id || row.app?.id, row.location_confirmation])
  );

  const slotIds = (slots || []).map((s) => s.id);
  const slotsById = Object.fromEntries((slots || []).map((slot) => [slot.id, slot]));
  let allocs = [];
  if (appIds.length) {
    const allocResult = await admin
      .from(INTERVIEW_ALLOCATION_TABLE)
      .select(
        "application_id, interview_slot_id, published_at, invitation_sent_at, invitation_delivery_status, invitation_last_error, response_status"
      )
      .in("application_id", appIds);
    if (!allocResult.error) allocs = allocResult.data || [];
    else {
      const fallback = await admin
        .from(INTERVIEW_ALLOCATION_TABLE)
        .select("application_id, interview_slot_id, published_at, invitation_sent_at, response_status")
        .in("application_id", appIds);
      if (!fallback.error) allocs = fallback.data || [];
    }
  }
  if (!allocs.length && slotIds.length) {
    const bySlot = await admin
      .from(INTERVIEW_ALLOCATION_TABLE)
      .select("application_id, interview_slot_id, published_at, invitation_sent_at, response_status")
      .in("interview_slot_id", slotIds);
    if (!bySlot.error) allocs = bySlot.data || [];
  }
  const allocByApp = {};
  for (const row of allocs || []) {
    if (row?.application_id) allocByApp[row.application_id] = row;
  }

  const enriched = applications.map((app) => {
    const wrapped = { location_confirmation: confirmationByAppId[app.id] || null };
    const confirmed = hasLocationConfirmation(wrapped);
    const assignment = presentApplicantAssignment(app, allocByApp[app.id] || null, slotsById);
    return {
      ...app,
      location_confirmation: wrapped.location_confirmation,
      location_confirmed: confirmed,
      study_region: confirmed ? studyRegionLabel(wrapped) : STUDY_LOCATION_UNCONFIRMED_LABEL,
      study_town: confirmed ? studyTownDisplay(wrapped) : STUDY_LOCATION_UNCONFIRMED_LABEL,
      study_institution: confirmed ? studyInstitutionDisplay(wrapped) : STUDY_LOCATION_UNCONFIRMED_LABEL,
      applicant_name: app.full_name || app.profiles?.full_name || null,
      email: app.profiles?.email || null,
      latest_assessment: assessmentByApp[app.id] || null,
      ...assignment,
    };
  });

  const shortlisted = enriched.filter(
    (a) =>
      a.status === "interview_review_pending" ||
      a.status === "called_for_interview" ||
      a.assigned_slot_id
  );
  const unscheduled = shortlisted.filter((a) => !a.assigned_slot_id && a.status === "interview_review_pending");
  const readyToShortlist = enriched.filter(
    (a) => a.status === "stage_2_approved" && !a.interview_slot_id && !a.assigned_slot_id
  );
  const scheduled = enriched.filter(
    (a) => a.status === "called_for_interview" || (a.interview_slot_id && a.status !== "interview")
  );
  const completedApps = enriched.filter((a) => a.status === "interview");
  const assignmentSummary = summarizeAssignmentCounts(shortlisted);
  const loadedInvitees = await fetchInterviewInvitees(admin, { slotsById });
  const withEvals = await attachInviteePanelEvaluations(admin, loadedInvitees.invitees || []);
  const invitees = withEvals.invitees || [];
  const bookedBySlot = occupancyIncludingInvitees(
    [
      ...(allocs || []),
      ...enriched.map((app) => ({ id: app.id, interview_slot_id: app.assigned_slot_id || app.interview_slot_id })),
    ],
    invitees
  );
  const presentedSlots = summarizeBatchOccupancy(slots || [], bookedBySlot).map((slot) => {
    const slotAllocs = (allocs || []).filter((row) => row.interview_slot_id === slot.id);
    const slotInvitees = invitees.filter((row) => (row.assigned_slot_id || row.interview_slot_id) === slot.id);
    return {
      ...slot,
      assigned_ids: [
        ...new Set(
          slotAllocs
            .map((row) => row.application_id)
            .concat(
              enriched
                .filter((app) => (app.assigned_slot_id || app.interview_slot_id) === slot.id)
                .map((app) => app.id)
            )
        ),
      ],
      assigned_invitee_ids: slotInvitees.map((row) => row.id),
      applicant_booked: Math.max(0, (bookedBySlot[slot.id] || 0) - slotInvitees.length),
      invitee_booked: slotInvitees.length,
      invitation_delivery: summarizeInvitationDelivery([...slotAllocs, ...slotInvitees]),
    };
  });
  const scheduledSlots = presentedSlots.filter((s) => (s.status || "scheduled") === "scheduled");
  const completedSlots = presentedSlots.filter((s) => s.status === "completed");
  const cancelledSlots = presentedSlots.filter((s) => s.status === "cancelled");

  return NextResponse.json({
    slots: presentedSlots,
    applications: enriched,
    queue: {
      shortlisted,
      unscheduled,
      ready_to_shortlist: readyToShortlist,
    },
    assignment_summary: assignmentSummary,
    invitees,
    invitee_summary: summarizeInviteeCounts(invitees),
    invitees_unavailable: loadedInvitees.unavailable === true,
    invitee_evaluations_ready: withEvals.evaluations_ready !== false,
    batches: {
      scheduled: scheduledSlots,
      completed: completedSlots,
      cancelled: cancelledSlots,
    },
    scheduled_applications: scheduled,
    completed_applications: completedApps,
  });
}
