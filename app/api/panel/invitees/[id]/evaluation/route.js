import { NextResponse } from "next/server";
import { requireActivePanelUser, getAdminOrError } from "@/lib/director-auth";
import {
  INTERVIEW_INVITEES_TABLE,
  isMissingInviteeRelation,
} from "@/lib/director-interview-invitees";
import { INTERVIEW_SLOTS_TABLE } from "@/lib/director-interview-batches";
import { isSpecialInviteeEligibleForPanel } from "@/lib/panel-candidates";
import {
  INTERVIEW_CRITERIA,
  isMissingEvaluationInviteeColumn,
  presentPanelEvaluation,
  validateInterviewScorePayload,
} from "@/lib/panel-interview-evaluation";

async function loadEligibleInvitee(admin, id) {
  const { data, error } = await admin
    .from(INTERVIEW_INVITEES_TABLE)
    .select("id, interview_slot_id, published_at")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return { invitee: data, slot: null, error };
  let slot = null;
  if (data.interview_slot_id) {
    const { data: slotRow } = await admin
      .from(INTERVIEW_SLOTS_TABLE)
      .select("id, status")
      .eq("id", data.interview_slot_id)
      .maybeSingle();
    slot = slotRow || null;
  }
  return { invitee: data, slot, error: null };
}

/**
 * POST — create or update the signed-in panel member's evaluation for a
 * published university special invitee. Does not create application rows.
 */
export async function POST(request, { params }) {
  const gate = await requireActivePanelUser();
  if (gate.error) return gate.error;

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: "Missing id" }, { status: 400 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const validated = validateInterviewScorePayload(body);
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 });
  }

  try {
    const adminGate = await getAdminOrError();
    if (adminGate.error) return adminGate.error;
    const admin = adminGate.admin;

    const { invitee, slot, error: loadError } = await loadEligibleInvitee(admin, id);
    if (loadError) {
      if (isMissingInviteeRelation(loadError)) {
        return NextResponse.json(
          {
            error:
              "University special invitee storage is not available until the pending migration is applied.",
            code: "INVITEES_TABLE_MISSING",
          },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: loadError.message || "Failed to load invitee" }, { status: 500 });
    }
    if (!invitee || !isSpecialInviteeEligibleForPanel(invitee, slot)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const { data: myProfile } = await admin
      .from("profiles")
      .select("full_name, email")
      .eq("id", gate.user.id)
      .maybeSingle();

    const payload = {
      application_id: null,
      special_invitee_id: id,
      evaluator_id: gate.user.id,
      notes: validated.notes,
      total_weighted_score: validated.total_weighted_score,
      updated_at: new Date().toISOString(),
      evaluator_name_snapshot: myProfile?.full_name || myProfile?.email || null,
      evaluator_email_snapshot: myProfile?.email || null,
    };
    for (const c of INTERVIEW_CRITERIA) {
      if (validated.scores[c.key] != null) payload[c.key] = validated.scores[c.key];
    }

    const existing = await admin
      .from("interview_evaluations")
      .select("id")
      .eq("special_invitee_id", id)
      .eq("evaluator_id", gate.user.id)
      .maybeSingle();

    if (existing.error && isMissingEvaluationInviteeColumn(existing.error)) {
      return NextResponse.json(
        {
          error:
            "Special invitee evaluations require the pending panel evaluation migration to be applied.",
          code: "INVITEE_EVAL_SCHEMA_MISSING",
        },
        { status: 503 }
      );
    }
    if (existing.error) {
      return NextResponse.json({ error: existing.error.message }, { status: 500 });
    }

    let saved;
    if (existing.data?.id) {
      const { data, error } = await admin
        .from("interview_evaluations")
        .update(payload)
        .eq("id", existing.data.id)
        .eq("evaluator_id", gate.user.id)
        .select("*")
        .single();
      if (error) {
        return NextResponse.json({ error: error.message || "Could not update evaluation" }, { status: 500 });
      }
      saved = data;
    } else {
      const { data, error } = await admin
        .from("interview_evaluations")
        .insert(payload)
        .select("*")
        .single();
      if (error) {
        if (isMissingEvaluationInviteeColumn(error)) {
          return NextResponse.json(
            {
              error:
                "Special invitee evaluations require the pending panel evaluation migration to be applied.",
              code: "INVITEE_EVAL_SCHEMA_MISSING",
            },
            { status: 503 }
          );
        }
        if (/unique|duplicate/i.test(error.message || "")) {
          return NextResponse.json(
            { error: "You already submitted an evaluation for this candidate.", code: "DUPLICATE_EVALUATION" },
            { status: 409 }
          );
        }
        return NextResponse.json({ error: error.message || "Could not save evaluation" }, { status: 500 });
      }
      saved = data;
    }

    return NextResponse.json({
      ok: true,
      evaluation: presentPanelEvaluation(saved),
    });
  } catch (e) {
    console.error("[panel/invitees/evaluation] server error:", e.message);
    return NextResponse.json(
      { error: e.message || "Server configuration error" },
      { status: 500 }
    );
  }
}
