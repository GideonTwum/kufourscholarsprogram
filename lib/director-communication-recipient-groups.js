/**
 * Saved recipient groups for Director Communications.
 * Stores stable candidate IDs (application_id / invitee_id), never passwords/tokens.
 */

import {
  applicantSelectionKey,
  inviteeSelectionKey,
  parseSelectionKeys,
  isMissingInviteeRelation,
} from "./director-interview-invitees.js";
import {
  normalizeSelectionKeys,
  resolveCustomSelection,
} from "./director-communication-custom-selection.js";

export const RECIPIENT_GROUPS_TABLE = "director_communication_recipient_groups";
export const RECIPIENT_GROUP_MEMBERS_TABLE = "director_communication_recipient_group_members";
export const MAX_GROUP_NAME_LENGTH = 120;
export const MAX_GROUP_MEMBERS = 500;

export function isMissingRecipientGroupsRelation(error) {
  const text = `${error?.code || ""} ${error?.message || ""} ${error?.details || ""}`;
  return (
    /42P01|PGRST205|does not exist|schema cache/i.test(text) ||
    /director_communication_recipient_group/i.test(text)
  );
}

export function validateRecipientGroupName(raw) {
  const name = String(raw || "").trim().replace(/\s+/g, " ");
  if (name.length < 2) return { ok: false, error: "Group name must be at least 2 characters." };
  if (name.length > MAX_GROUP_NAME_LENGTH) {
    return { ok: false, error: `Group name must be at most ${MAX_GROUP_NAME_LENGTH} characters.` };
  }
  return { ok: true, name };
}

export function presentRecipientGroup(row, memberCount = 0) {
  return {
    id: row.id,
    name: row.name,
    member_count: Number(memberCount) || 0,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
    created_by: row.created_by || null,
  };
}

export async function listRecipientGroups(admin) {
  const { data, error } = await admin
    .from(RECIPIENT_GROUPS_TABLE)
    .select("id, name, created_by, created_at, updated_at")
    .order("updated_at", { ascending: false });
  if (error) {
    if (isMissingRecipientGroupsRelation(error)) {
      return { ok: true, groups: [], unavailable: true };
    }
    return { ok: false, error: error.message || "Could not load recipient groups.", groups: [] };
  }

  const groups = data || [];
  const counts = {};
  if (groups.length) {
    const { data: members, error: memberErr } = await admin
      .from(RECIPIENT_GROUP_MEMBERS_TABLE)
      .select("group_id")
      .in(
        "group_id",
        groups.map((g) => g.id)
      );
    if (!memberErr) {
      for (const row of members || []) {
        counts[row.group_id] = (counts[row.group_id] || 0) + 1;
      }
    }
  }

  return {
    ok: true,
    unavailable: false,
    groups: groups.map((row) => presentRecipientGroup(row, counts[row.id] || 0)),
  };
}

export async function loadRecipientGroupSelectionKeys(admin, groupId) {
  const { data, error } = await admin
    .from(RECIPIENT_GROUP_MEMBERS_TABLE)
    .select("application_id, invitee_id")
    .eq("group_id", groupId);
  if (error) {
    if (isMissingRecipientGroupsRelation(error)) {
      return { ok: false, unavailable: true, error: "Recipient groups are not available yet.", keys: [] };
    }
    return { ok: false, error: error.message || "Could not load group members.", keys: [] };
  }
  const keys = normalizeSelectionKeys(
    (data || []).map((row) =>
      row.application_id
        ? applicantSelectionKey(row.application_id)
        : inviteeSelectionKey(row.invitee_id)
    )
  );
  return { ok: true, keys, unavailable: false };
}

export async function createRecipientGroup(admin, { name, selectionKeys, createdBy }) {
  const named = validateRecipientGroupName(name);
  if (!named.ok) return named;
  const keys = normalizeSelectionKeys(selectionKeys);
  if (!keys.length) return { ok: false, error: "Select at least one recipient before saving a group." };
  if (keys.length > MAX_GROUP_MEMBERS) {
    return { ok: false, error: `Groups can contain at most ${MAX_GROUP_MEMBERS} recipients.` };
  }

  // Ensure IDs still resolve (authorization + draft exclusion)
  const resolved = await resolveCustomSelection(admin, keys);
  if (!resolved.ok) return { ok: false, error: resolved.error || "Could not validate recipients." };

  const { data: group, error } = await admin
    .from(RECIPIENT_GROUPS_TABLE)
    .insert({
      name: named.name,
      created_by: createdBy || null,
      updated_at: new Date().toISOString(),
    })
    .select("id, name, created_by, created_at, updated_at")
    .maybeSingle();
  if (error) {
    if (isMissingRecipientGroupsRelation(error)) {
      return {
        ok: false,
        unavailable: true,
        error: "Recipient groups require the pending communications recipient-groups migration.",
      };
    }
    if (/unique|duplicate/i.test(error.message || "")) {
      return { ok: false, error: "A group with this name already exists." };
    }
    return { ok: false, error: error.message || "Could not create group." };
  }

  const { application_ids, invitee_ids } = parseSelectionKeys(resolved.selection_keys);
  const members = [
    ...application_ids.map((id) => ({
      group_id: group.id,
      application_id: id,
      invitee_id: null,
    })),
    ...invitee_ids.map((id) => ({
      group_id: group.id,
      application_id: null,
      invitee_id: id,
    })),
  ];
  if (members.length) {
    const { error: memberErr } = await admin.from(RECIPIENT_GROUP_MEMBERS_TABLE).insert(members);
    if (memberErr) {
      await admin.from(RECIPIENT_GROUPS_TABLE).delete().eq("id", group.id);
      return { ok: false, error: memberErr.message || "Could not save group members." };
    }
  }

  return {
    ok: true,
    group: presentRecipientGroup(group, members.length),
    selection_keys: resolved.selection_keys,
  };
}

export async function renameRecipientGroup(admin, groupId, name) {
  const named = validateRecipientGroupName(name);
  if (!named.ok) return named;
  const { data, error } = await admin
    .from(RECIPIENT_GROUPS_TABLE)
    .update({ name: named.name, updated_at: new Date().toISOString() })
    .eq("id", groupId)
    .select("id, name, created_by, created_at, updated_at")
    .maybeSingle();
  if (error) {
    if (isMissingRecipientGroupsRelation(error)) {
      return { ok: false, unavailable: true, error: "Recipient groups are not available yet." };
    }
    return { ok: false, error: error.message || "Could not rename group." };
  }
  if (!data) return { ok: false, error: "Group not found." };
  return { ok: true, group: presentRecipientGroup(data) };
}

export async function replaceRecipientGroupMembers(admin, groupId, selectionKeys) {
  const keys = normalizeSelectionKeys(selectionKeys);
  if (keys.length > MAX_GROUP_MEMBERS) {
    return { ok: false, error: `Groups can contain at most ${MAX_GROUP_MEMBERS} recipients.` };
  }
  const resolved = await resolveCustomSelection(admin, keys);
  if (!resolved.ok) return { ok: false, error: resolved.error || "Could not validate recipients." };

  const { error: delErr } = await admin
    .from(RECIPIENT_GROUP_MEMBERS_TABLE)
    .delete()
    .eq("group_id", groupId);
  if (delErr) {
    if (isMissingRecipientGroupsRelation(delErr)) {
      return { ok: false, unavailable: true, error: "Recipient groups are not available yet." };
    }
    return { ok: false, error: delErr.message || "Could not update group members." };
  }

  const { application_ids, invitee_ids } = parseSelectionKeys(resolved.selection_keys);
  const members = [
    ...application_ids.map((id) => ({ group_id: groupId, application_id: id, invitee_id: null })),
    ...invitee_ids.map((id) => ({ group_id: groupId, application_id: null, invitee_id: id })),
  ];
  if (members.length) {
    const { error: insErr } = await admin.from(RECIPIENT_GROUP_MEMBERS_TABLE).insert(members);
    if (insErr) return { ok: false, error: insErr.message || "Could not save group members." };
  }

  await admin
    .from(RECIPIENT_GROUPS_TABLE)
    .update({ updated_at: new Date().toISOString() })
    .eq("id", groupId);

  return { ok: true, selection_keys: resolved.selection_keys, member_count: members.length };
}

export async function deleteRecipientGroup(admin, groupId) {
  const { error } = await admin.from(RECIPIENT_GROUPS_TABLE).delete().eq("id", groupId);
  if (error) {
    if (isMissingRecipientGroupsRelation(error)) {
      return { ok: false, unavailable: true, error: "Recipient groups are not available yet." };
    }
    return { ok: false, error: error.message || "Could not delete group." };
  }
  return { ok: true };
}
