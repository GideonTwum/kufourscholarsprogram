import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireActiveDirector } from "@/lib/director-auth";
import { recordDirectorAudit } from "@/lib/audit/director-audit";
import {
  deleteRecipientGroup,
  loadRecipientGroupSelectionKeys,
  renameRecipientGroup,
  replaceRecipientGroupMembers,
} from "@/lib/director-communication-recipient-groups";
import { parseSelectionKeysFromBody } from "@/lib/director-communication-custom-selection";

async function getAdmin() {
  try {
    return { admin: createAdminClient() };
  } catch {
    return { error: NextResponse.json({ error: "Server configuration error." }, { status: 500 }) };
  }
}

export async function GET(_request, { params }) {
  const gate = await requireActiveDirector();
  if (gate.error) return gate.error;
  const { id } = await params;
  if (!id) return NextResponse.json({ error: "Missing group id" }, { status: 400 });
  const adminGate = await getAdmin();
  if (adminGate.error) return adminGate.error;

  const loaded = await loadRecipientGroupSelectionKeys(adminGate.admin, id);
  if (!loaded.ok) {
    return NextResponse.json(
      { error: loaded.error, code: loaded.unavailable ? "GROUPS_UNAVAILABLE" : null },
      { status: loaded.unavailable ? 503 : 404 }
    );
  }
  return NextResponse.json({
    ok: true,
    group_id: id,
    selection_keys: loaded.keys,
    member_count: loaded.keys.length,
  });
}

export async function PATCH(request, { params }) {
  const gate = await requireActiveDirector();
  if (gate.error) return gate.error;
  const { id } = await params;
  if (!id) return NextResponse.json({ error: "Missing group id" }, { status: 400 });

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

  const adminGate = await getAdmin();
  if (adminGate.error) return adminGate.error;
  const admin = adminGate.admin;

  if (typeof body.name === "string") {
    const renamed = await renameRecipientGroup(admin, id, body.name);
    if (!renamed.ok) {
      return NextResponse.json(
        { error: renamed.error, code: renamed.unavailable ? "GROUPS_UNAVAILABLE" : null },
        { status: renamed.unavailable ? 503 : 400 }
      );
    }
    await recordDirectorAudit({
      actor: gate.profile,
      action: "communication.recipient_group_renamed",
      entityType: "director_communication_recipient_groups",
      entityId: id,
      metadata: { name: renamed.group.name },
      request,
    });
    return NextResponse.json({ ok: true, group: renamed.group });
  }

  if (body.selection_keys != null || body.application_ids != null || body.invitee_ids != null) {
    const keys = parseSelectionKeysFromBody(body);
    const replaced = await replaceRecipientGroupMembers(admin, id, keys);
    if (!replaced.ok) {
      return NextResponse.json(
        { error: replaced.error, code: replaced.unavailable ? "GROUPS_UNAVAILABLE" : null },
        { status: replaced.unavailable ? 503 : 400 }
      );
    }
    await recordDirectorAudit({
      actor: gate.profile,
      action: "communication.recipient_group_updated",
      entityType: "director_communication_recipient_groups",
      entityId: id,
      metadata: { member_count: replaced.member_count },
      request,
    });
    return NextResponse.json({
      ok: true,
      selection_keys: replaced.selection_keys,
      member_count: replaced.member_count,
    });
  }

  return NextResponse.json({ error: "Provide name or selection_keys to update." }, { status: 400 });
}

export async function DELETE(request, { params }) {
  const gate = await requireActiveDirector();
  if (gate.error) return gate.error;
  const { id } = await params;
  if (!id) return NextResponse.json({ error: "Missing group id" }, { status: 400 });
  const adminGate = await getAdmin();
  if (adminGate.error) return adminGate.error;

  const deleted = await deleteRecipientGroup(adminGate.admin, id);
  if (!deleted.ok) {
    return NextResponse.json(
      { error: deleted.error, code: deleted.unavailable ? "GROUPS_UNAVAILABLE" : null },
      { status: deleted.unavailable ? 503 : 400 }
    );
  }

  await recordDirectorAudit({
    actor: gate.profile,
    action: "communication.recipient_group_deleted",
    entityType: "director_communication_recipient_groups",
    entityId: id,
    request,
  });

  return NextResponse.json({ ok: true });
}
