import { NextResponse } from "next/server";
import { requireActiveDirector } from "@/lib/director-auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { rejectionEmailHtml, acceptanceEmailHtml, interviewInviteHtml } from "@/lib/email/notify";
import { sendKspEmail } from "@/lib/email/send";
import { validateStatusUpdateInput, assertStatusTransition } from "@/lib/application-status-transition.mjs";
import { recordDirectorAudit } from "@/lib/audit/director-audit";
import { mapAcceptanceError } from "@/lib/application-acceptance";

function esc(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Email is best-effort: it must never turn a committed status change into an error. */
async function sendEmailSafely(message) {
  try {
    return await sendKspEmail(message);
  } catch (e) {
    console.error(`[update-status] email failed (${message.event}):`, e?.message ?? e);
    return { ok: false };
  }
}

export async function POST(request, { params }) {
  const gate = await requireActiveDirector();
  if (gate.error) return gate.error;

  const { id } = await params;
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { status, director_notes, class_name, rejection_reason, interview } = body;

  const validationError = validateStatusUpdateInput(body);
  if (validationError) {
    return NextResponse.json({ error: validationError }, { status: 400 });
  }

  let db;
  let hasAdminClient = true;
  try {
    db = createAdminClient();
  } catch {
    hasAdminClient = false;
    db = await createClient();
  }

  if (status === "accepted" && !hasAdminClient) {
    console.error("[update-status] acceptance requires SUPABASE_SERVICE_ROLE_KEY");
    return NextResponse.json({ error: "Server misconfiguration" }, { status: 500 });
  }

  const { data: currentApp, error: currentErr } = await db
    .from("applications")
    .select("id, status")
    .eq("id", id)
    .single();

  if (currentErr || !currentApp) {
    return NextResponse.json({ error: "Application not found" }, { status: 404 });
  }

  const oldStatus = currentApp.status;
  const isInterviewReschedule =
    oldStatus === "called_for_interview" &&
    status === "called_for_interview" &&
    interview?.interview_date &&
    interview?.interview_time?.trim?.() &&
    interview?.interview_location?.trim?.();

  if (!isInterviewReschedule) {
    const transitionError = assertStatusTransition(oldStatus, status);
    if (transitionError) {
      return NextResponse.json({ error: transitionError }, { status: 409 });
    }
  }

  const nowIso = new Date().toISOString();
  const updatePayload = {
    status,
    updated_at: nowIso,
  };

  if (director_notes !== undefined) {
    updatePayload.director_notes = director_notes;
  }

  if (status === "rejected" && rejection_reason !== undefined) {
    updatePayload.rejection_reason = rejection_reason || null;
  }

  if (["accepted", "stage_1_approved", "stage_2_approved"].includes(status)) {
    updatePayload.rejection_reason = null;
  }

  if (status === "stage_1_approved") {
    updatePayload.stage_1_approved_at = nowIso;
  }
  if (status === "stage_2_approved") {
    updatePayload.stage_2_approved_at = nowIso;
  }

  const isShortlist =
    status === "interview_review_pending" &&
    (oldStatus === "stage_2_approved" || oldStatus === "stage_2_submitted" || oldStatus === "stage_2_review_pending");

  if (isShortlist) {
    updatePayload.interview_shortlisted_at = nowIso;
  }

  if (status === "stage_2_approved" && oldStatus === "interview_review_pending") {
    updatePayload.interview_shortlisted_at = null;
    updatePayload.interview_slot_id = null;
  }

  if (status === "called_for_interview") {
    const d = interview?.interview_date;
    const loc = interview?.interview_location?.trim?.() ?? "";
    const tim = interview?.interview_time?.trim?.() ?? "";
    const instr = interview?.interview_instructions?.trim?.() ?? "";
    updatePayload.interview_date = d;
    updatePayload.interview_time = tim;
    updatePayload.interview_location = loc;
    updatePayload.interview_instructions = instr || null;
  }

  if (status === "accepted") {
    // service_role only: profiles.role/class_name are locked to every other JWT.
    const { error } = await db.rpc("director_accept_application", {
      p_actor_id: gate.profile.id,
      p_application_id: id,
      p_class_name: class_name.trim(),
      p_notes: director_notes ?? null,
    });
    if (error) {
      console.error("[update-status] acceptance failed:", id, error.code, error.message);
      const mapped = mapAcceptanceError(error);
      return NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.httpStatus }
      );
    }
  } else {
    // Only update if the status is still the one validated above, so a stale
    // request cannot overwrite a concurrent acceptance.
    const { data: updatedRows, error } = await db
      .from("applications")
      .update(updatePayload)
      .eq("id", id)
      .eq("status", oldStatus)
      .select("id");
    if (error) {
      console.error("[update-status] update failed:", id, error.code, error.message);
      return NextResponse.json({ error: "Failed to update application status" }, { status: 500 });
    }
    if (!updatedRows?.length) {
      return NextResponse.json(
        {
          error: "This application was changed by another request. Refresh the page and try again.",
          code: "STATUS_CONFLICT",
        },
        { status: 409 }
      );
    }
  }

  const audit = await recordDirectorAudit({
    actor: gate.profile,
    action: isShortlist ? "application.shortlisted_for_interview" : "application.status_changed",
    entityType: "application",
    entityId: id,
    oldValue: { status: oldStatus },
    newValue: { status, class_name: class_name || null },
    metadata: {
      rejection_reason: rejection_reason || null,
      shortlisted: isShortlist || null,
    },
    request,
    critical: true,
  });

  const { data: appRow } = await db
    .from("applications")
    .select("full_name, user_id, interview_date, interview_time, interview_location, interview_instructions")
    .eq("id", id)
    .single();

  let applicantEmail = null;
  let applicantUserId = appRow?.user_id;
  let profName = null;
  if (appRow?.user_id) {
    const { data: prof } = await gate.supabase
      .from("profiles")
      .select("email, full_name")
      .eq("id", appRow.user_id)
      .single();
    applicantEmail = prof?.email ?? null;
    profName = prof?.full_name ?? null;
  }
  const nm = appRow?.full_name || profName || "Applicant";

  async function notifyPlatform(title, message, type = "info") {
    if (!applicantUserId) return;
    try {
      const { error } = await gate.supabase.from("notifications").insert({
        user_id: applicantUserId,
        title,
        message,
        type,
      });
      if (error) console.error("[update-status] notification failed:", id, error.message);
    } catch (e) {
      console.error("[update-status] notification failed:", id, e?.message ?? e);
    }
  }

  const emailResults = [];

  if (status === "stage_1_approved" && applicantUserId) {
    await notifyPlatform(
      "Stage 1 approved",
      "Congratulations — your Stage 1 application has been approved. You may now proceed to Stage 2.",
      "success"
    );
    if (applicantEmail) {
      emailResults.push(
        await sendEmailSafely({
          event: "stage_1_approved",
          to: applicantEmail,
          subject: "Kufuor Scholars — Stage 1 approved",
          html: `<p>Dear ${esc(nm)},</p><p>Congratulations, your Stage 1 application has been approved. You may now proceed to the next stage.</p><p>Best,<br/>The Kufuor Scholars Program Team</p>`,
          text: `Congratulations — your Stage 1 application has been approved. You may proceed to the next stage.`,
          template: "stage1_approved",
          meta: { applicantName: nm },
        })
      );
    }
  }

  if (status === "stage_2_approved" && applicantUserId) {
    await notifyPlatform(
      "Stage 2 approved",
      "Congratulations — your Stage 2 application has been approved. Please await interview scheduling.",
      "success"
    );
    if (applicantEmail) {
      emailResults.push(
        await sendEmailSafely({
          event: "stage_2_approved",
          to: applicantEmail,
          subject: "Kufuor Scholars — Stage 2 approved",
          html: `<p>Dear ${esc(nm)},</p><p>Congratulations, your Stage 2 application has been approved. Please check your dashboard for the next step.</p><p>Best,<br/>The Kufuor Scholars Program Team</p>`,
          text: `Congratulations — your Stage 2 application has been approved. Check your dashboard for next steps.`,
          template: "stage2_approved",
          meta: { applicantName: nm },
        })
      );
    }
  }

  if (isShortlist && applicantUserId) {
    await notifyPlatform(
      "Shortlisted for interview",
      "You have progressed to the interview stage. The program team will schedule your interview date and time soon.",
      "info"
    );
  }

  if (status === "called_for_interview" && applicantUserId) {
    await notifyPlatform(
      "Interview invitation",
      `You have been called for an interview on ${appRow.interview_date} at ${appRow.interview_time}. Check your email for details.`,
      "info"
    );
    if (applicantEmail) {
      emailResults.push(
        await sendEmailSafely({
          event: "called_for_interview",
          to: applicantEmail,
          subject: "Kufuor Scholars — Interview invitation",
          html: interviewInviteHtml({
            name: nm,
            interviewDate: String(appRow.interview_date ?? ""),
            interviewTime: String(appRow.interview_time ?? ""),
            interviewLocation: String(appRow.interview_location ?? ""),
            interviewInstructions: String(appRow.interview_instructions ?? ""),
          }),
          text: `Interview: ${String(appRow.interview_date ?? "")} at ${String(appRow.interview_time ?? "")}. ${String(appRow.interview_location ?? "")}.`,
          template: "interview_invite",
          meta: {
            applicantName: nm,
            interviewDate: String(appRow.interview_date ?? ""),
            interviewTime: String(appRow.interview_time ?? ""),
            interviewLocation: String(appRow.interview_location ?? ""),
            interviewInstructions: String(appRow.interview_instructions ?? ""),
          },
        })
      );
    }
  }

  if (status === "rejected" && applicantEmail) {
    await notifyPlatform("Application update", "Your application status has been updated.", "warning");
    emailResults.push(
      await sendEmailSafely({
        event: "rejected",
        to: applicantEmail,
        subject: "Kufuor Scholars Program — application update",
        html: rejectionEmailHtml(nm, rejection_reason),
        text: `Your application update. ${rejection_reason || ""}`,
        template: "rejected",
        meta: { applicantName: nm, reason: rejection_reason || "" },
      })
    );
  }

  if (status === "accepted" && applicantEmail) {
    await notifyPlatform(
      "Accepted to the program",
      "Congratulations — you have been accepted to the Kufuor Scholars Program.",
      "success"
    );
    emailResults.push(
      await sendEmailSafely({
        event: "accepted",
        to: applicantEmail,
        subject: "Congratulations — Kufuor Scholars Program",
        html: acceptanceEmailHtml(nm),
        text: `Congratulations ${nm}, your application has been accepted.`,
        template: "accepted",
        meta: { applicantName: nm },
      })
    );
  }

  return NextResponse.json({
    success: true,
    old_status: oldStatus,
    status,
    audit_logged: audit.ok,
    audit_warning: audit.ok ? null : audit.error,
    email_sent: emailResults.some((r) => r?.ok),
  });
}
