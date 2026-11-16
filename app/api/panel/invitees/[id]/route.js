import { NextResponse } from "next/server";
import { requireActivePanelUser, getAdminOrError } from "@/lib/director-auth";
import {
  INTERVIEW_INVITEES_TABLE,
  isMissingInviteeRelation,
} from "@/lib/director-interview-invitees";
import { INTERVIEW_SLOTS_TABLE } from "@/lib/director-interview-batches";
import { isSpecialInviteeEligibleForPanel } from "@/lib/panel-candidates";
import { formatAssignedBatchLabel } from "@/lib/director-interview-assignment";
import {
  isMissingEvaluationInviteeColumn,
  presentPanelEvaluation,
} from "@/lib/panel-interview-evaluation";
import { PANEL_CANDIDATE_TYPE_LABELS } from "@/lib/panel-candidates";

const PANEL_SAFE_INVITEE_SELECT =
  "id, full_name, university, email, nationality, programme_of_study, interview_slot_id, interview_format, published_at";

export async function GET(_request, { params }) {
  const gate = await requireActivePanelUser();
  if (gate.error) return gate.error;

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "Missing id" }, { status: 400 });
  }

  try {
    const adminGate = await getAdminOrError();
    if (adminGate.error) return adminGate.error;
    const admin = adminGate.admin;

    const { data: invitee, error } = await admin
      .from(INTERVIEW_INVITEES_TABLE)
      .select(PANEL_SAFE_INVITEE_SELECT)
      .eq("id", id)
      .maybeSingle();

    if (error) {
      if (isMissingInviteeRelation(error)) {
        return NextResponse.json(
          {
            error:
              "University special invitee storage is not available until the pending migration is applied.",
            code: "INVITEES_TABLE_MISSING",
          },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: error.message || "Failed to load invitee" }, { status: 500 });
    }

    let slot = null;
    if (invitee?.interview_slot_id) {
      const { data: slotRow } = await admin
        .from(INTERVIEW_SLOTS_TABLE)
        .select("id, batch_name, interview_date, interview_time, end_time, location, status")
        .eq("id", invitee.interview_slot_id)
        .maybeSingle();
      slot = slotRow || null;
    }

    if (!invitee || !isSpecialInviteeEligibleForPanel(invitee, slot)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    let evaluation = null;
    let inviteeEvaluationsReady = true;
    const { data: evalRow, error: evalError } = await admin
      .from("interview_evaluations")
      .select("*")
      .eq("special_invitee_id", id)
      .eq("evaluator_id", gate.user.id)
      .maybeSingle();

    if (evalError) {
      if (isMissingEvaluationInviteeColumn(evalError)) {
        inviteeEvaluationsReady = false;
      } else {
        console.error("[panel/invitees] evaluation load failed:", evalError.message);
      }
    } else {
      evaluation = presentPanelEvaluation(evalRow);
    }

    return NextResponse.json({
      invitee: {
        id: invitee.id,
        candidate_type: "special_invitee",
        candidate_type_label: PANEL_CANDIDATE_TYPE_LABELS.special_invitee,
        full_name: invitee.full_name,
        university: invitee.university,
        email: invitee.email,
        nationality: invitee.nationality || null,
        programme_of_study: invitee.programme_of_study || null,
        interview_format: invitee.interview_format || "in_person",
        interview_slot_id: invitee.interview_slot_id,
        interview_batch_label: formatAssignedBatchLabel(slot) || null,
        interview_location: slot?.location || null,
        published_at: invitee.published_at,
      },
      evaluation,
      invitee_evaluations_ready: inviteeEvaluationsReady,
    });
  } catch (e) {
    console.error("[panel/invitees/[id]] server error:", e.message);
    return NextResponse.json(
      { error: e.message || "Server configuration error" },
      { status: 500 }
    );
  }
}
