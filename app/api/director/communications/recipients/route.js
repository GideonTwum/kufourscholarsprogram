import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireActiveDirector } from "@/lib/director-auth";
import {
  loadCustomSelectionPicker,
  parseSelectionKeysFromBody,
} from "@/lib/director-communication-custom-selection";

/**
 * GET — searchable/paginated pool for custom multi-recipient selection.
 * Query: q, status, institution, batch, type, page, page_size, selected_only, selection_keys
 * selection_keys may be repeated or comma-separated for Show Selected Only.
 */
export async function GET(request) {
  const gate = await requireActiveDirector();
  if (gate.error) return gate.error;

  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return NextResponse.json({ error: "Server configuration error." }, { status: 500 });
  }

  const { searchParams } = new URL(request.url);
  const selectedRaw = [
    ...searchParams.getAll("selection_keys"),
    ...(searchParams.get("selection_keys") || "").split(","),
  ].filter(Boolean);

  const result = await loadCustomSelectionPicker(
    admin,
    {
      q: searchParams.get("q"),
      status: searchParams.get("status"),
      institution: searchParams.get("institution"),
      batch: searchParams.get("batch"),
      type: searchParams.get("type"),
      page: searchParams.get("page"),
      page_size: searchParams.get("page_size"),
      selected_only: searchParams.get("selected_only"),
    },
    selectedRaw
  );

  if (!result.ok) {
    return NextResponse.json({ error: result.error || "Could not load recipients." }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    candidates: result.candidates,
    total: result.total,
    page: result.page,
    page_size: result.page_size,
    total_pages: result.total_pages,
    selected_count: result.selected_count,
    batches: result.batches,
    statuses: result.statuses,
    invitees_unavailable: result.invitees_unavailable === true,
  });
}

/**
 * POST — optional resolve helper for selected keys (preview-friendly).
 * Body: { selection_keys }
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

  // Reject email lists explicitly
  if (body.emails || body.recipients || body.to || body.recipient_emails) {
    return NextResponse.json(
      { error: "Client-provided recipient lists are not allowed." },
      { status: 400 }
    );
  }

  const keys = parseSelectionKeysFromBody(body);
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return NextResponse.json({ error: "Server configuration error." }, { status: 500 });
  }

  const { resolveCustomSelection } = await import(
    "@/lib/director-communication-custom-selection"
  );
  const resolved = await resolveCustomSelection(admin, keys);
  if (!resolved.ok) {
    return NextResponse.json(
      { error: resolved.error, code: resolved.code || null },
      { status: resolved.code === "SELECTION_STALE" ? 409 : 400 }
    );
  }

  return NextResponse.json({
    ok: true,
    selection_keys: resolved.selection_keys,
    selection_fingerprint: resolved.selection_fingerprint,
    recipient_count: resolved.sendable.length,
    excluded_count: resolved.excluded.length,
    sendable: resolved.sendable.map((r) => ({
      selection_key: r.selection_key || null,
      application_id: r.application_id,
      invitee_id: r.invitee_id || null,
      full_name: r.full_name,
      university: r.university,
      email: r.email,
      source_kind: r.source_kind,
      source_label: r.source_label,
      status: r.status,
    })),
    excluded: resolved.excluded.map((r) => ({
      full_name: r.full_name,
      email: r.email || "",
      reason: r.reason || "excluded",
      source_kind: r.source_kind,
    })),
  });
}
