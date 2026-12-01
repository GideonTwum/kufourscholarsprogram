import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireActiveDirector } from "@/lib/director-auth";
import {
  COMMUNICATION_AUDIENCE_LABELS,
  COMMUNICATION_PREVIEW_LIMIT,
  isValidCommunicationAudience,
  resolveCommunicationAudience,
  validateCommunicationContent,
} from "@/lib/director-communications";
import {
  CUSTOM_SELECTION_AUDIENCE,
  parseSelectionKeysFromBody,
} from "@/lib/director-communication-custom-selection";

/**
 * POST — resolve recipients for an audience (server-side only).
 * Body: { audience, application_id?, selection_keys?, subject?, body?, offset? }
 * Does not send email. Does not trust client recipient lists.
 */
export async function POST(request) {
  const gate = await requireActiveDirector();
  if (gate.error) return gate.error;

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (body.emails || body.recipients || body.to || body.recipient_emails) {
    return NextResponse.json(
      { error: "Client-provided recipient lists are not allowed." },
      { status: 400 }
    );
  }

  const audience = typeof body.audience === "string" ? body.audience.trim() : "";
  if (!isValidCommunicationAudience(audience)) {
    return NextResponse.json({ error: "Invalid audience." }, { status: 400 });
  }

  const applicationId =
    typeof body.application_id === "string" && body.application_id.trim()
      ? body.application_id.trim()
      : null;

  if (audience === "individual" && !applicationId) {
    return NextResponse.json(
      { error: "application_id is required for individual messages." },
      { status: 400 }
    );
  }

  const selectionKeys =
    audience === CUSTOM_SELECTION_AUDIENCE ? parseSelectionKeysFromBody(body) : [];

  if (audience === CUSTOM_SELECTION_AUDIENCE && selectionKeys.length === 0) {
    return NextResponse.json(
      { error: "Select at least one recipient for custom selection." },
      { status: 400 }
    );
  }

  // Optional content validation when previewing a composed message
  if (body.subject != null || body.body != null) {
    const contentErrors = validateCommunicationContent({
      subject: body.subject ?? "Preview",
      body: body.body ?? "Preview",
    });
    if (body.subject != null && contentErrors.subject) {
      return NextResponse.json({ error: contentErrors.subject, field_errors: contentErrors }, { status: 400 });
    }
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return NextResponse.json({ error: "Server configuration error." }, { status: 500 });
  }

  const resolved = await resolveCommunicationAudience(admin, audience, applicationId, {
    selection_keys: selectionKeys,
  });
  if (!resolved.ok) {
    console.error("[director-communications/preview] resolve failed", {
      route: "/api/director/communications/preview",
      audience,
      error: resolved.error || null,
    });
    return NextResponse.json(
      { error: resolved.error || "Could not resolve audience.", code: resolved.code || null },
      { status: resolved.code === "SELECTION_STALE" ? 409 : 400 }
    );
  }

  const offset = Math.max(0, Number(body.offset) || 0);
  const preview = resolved.sendable.slice(offset, offset + COMMUNICATION_PREVIEW_LIMIT).map((r) => ({
    application_id: r.application_id,
    invitee_id: r.invitee_id || null,
    selection_key: r.selection_key || null,
    full_name: r.full_name,
    university: r.university,
    status: r.status,
    email: r.email,
    workflow_label: r.workflow_label,
    source_kind: r.source_kind || "applicant",
    source_label: r.source_label || "Applicant",
    assigned_batch_label: r.assigned_batch_label || null,
    candidate_type_label:
      r.source_kind === "invitee" ? r.source_label || "University Special Invitee" : "Regular Applicant",
  }));

  const recipientWord = resolved.sendable.length === 1 ? "recipient" : "recipients";
  const excludedWord = resolved.excluded.length === 1 ? "recipient" : "recipients";

  return NextResponse.json({
    ok: true,
    audience,
    audience_label: COMMUNICATION_AUDIENCE_LABELS[audience] || audience,
    recipient_count: resolved.sendable.length,
    excluded_count: resolved.excluded.length,
    total_matched: resolved.totalMatched,
    applicant_count: resolved.applicant_count ?? null,
    invitee_count: resolved.invitee_count ?? null,
    selection_keys: resolved.selection_keys || null,
    selection_fingerprint: resolved.selection_fingerprint || null,
    excluded: (resolved.excluded || []).slice(0, 50).map((r) => ({
      full_name: r.full_name,
      email: r.email || "",
      source_kind: r.source_kind || null,
      source_label: r.source_label || null,
    })),
    preview,
    preview_offset: offset,
    preview_limit: COMMUNICATION_PREVIEW_LIMIT,
    has_more: offset + COMMUNICATION_PREVIEW_LIMIT < resolved.sendable.length,
    mutates_applications: false,
    mutates_interview_assignments: false,
    message: `${resolved.sendable.length} ${recipientWord} will receive this message.`,
    exclusion_message:
      resolved.excluded.length > 0
        ? `${resolved.excluded.length} ${excludedWord} excluded because no valid email address was available or the address was a duplicate.`
        : null,
  });
}
