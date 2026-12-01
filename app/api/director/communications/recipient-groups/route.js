import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireActiveDirector } from "@/lib/director-auth";
import { recordDirectorAudit } from "@/lib/audit/director-audit";
import {
  createRecipientGroup,
  listRecipientGroups,
} from "@/lib/director-communication-recipient-groups";
import { parseSelectionKeysFromBody } from "@/lib/director-communication-custom-selection";

export async function GET() {
  const gate = await requireActiveDirector();
  if (gate.error) return gate.error;
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return NextResponse.json({ error: "Server configuration error." }, { status: 500 });
  }

  const loaded = await listRecipientGroups(admin);
  if (!loaded.ok) {
    return NextResponse.json({ error: loaded.error || "Could not load groups." }, { status: 500 });
  }
  return NextResponse.json({
    ok: true,
    groups: loaded.groups,
    unavailable: loaded.unavailable === true,
  });
}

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

  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return NextResponse.json({ error: "Server configuration error." }, { status: 500 });
  }

  const keys = parseSelectionKeysFromBody(body);
  const created = await createRecipientGroup(admin, {
    name: body.name,
    selectionKeys: keys,
    createdBy: gate.user.id,
  });
  if (!created.ok) {
    const status = created.unavailable ? 503 : 400;
    return NextResponse.json(
      { error: created.error, code: created.unavailable ? "GROUPS_UNAVAILABLE" : null },
      { status }
    );
  }

  await recordDirectorAudit({
    actor: gate.profile,
    action: "communication.recipient_group_created",
    entityType: "director_communication_recipient_groups",
    entityId: created.group.id,
    metadata: {
      name: created.group.name,
      member_count: created.group.member_count,
    },
    request,
  });

  return NextResponse.json({ ok: true, group: created.group, selection_keys: created.selection_keys });
}
