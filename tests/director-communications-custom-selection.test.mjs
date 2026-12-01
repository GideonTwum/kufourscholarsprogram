import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  CUSTOM_SELECTION_AUDIENCE,
  CUSTOM_SELECTION_MAX_RECIPIENTS,
  assertSelectionFingerprintMatch,
  fingerprintRecipientSnapshot,
  fingerprintSelectionKeys,
  isEligibleCommunicationInvitee,
  loadCustomSelectionPicker,
  normalizeSelectionKeys,
  parseCustomSelectionFilters,
  parseSelectionKeysFromBody,
  resolveCustomSelection,
} from "../lib/director-communication-custom-selection.js";
import {
  validateRecipientGroupName,
  isMissingRecipientGroupsRelation,
  presentRecipientGroup,
  MAX_GROUP_MEMBERS,
} from "../lib/director-communication-recipient-groups.js";
import {
  COMMUNICATION_AUDIENCES,
  COMMUNICATION_AUDIENCE_LABELS,
  filterClassifiedByAudience,
  isValidCommunicationAudience,
  resolveCommunicationAudience,
  continueUsesPersistedSnapshotOnly,
} from "../lib/director-communications.js";
import { applicantSelectionKey, inviteeSelectionKey } from "../lib/director-interview-invitees.js";
import { DIRECTOR_AUDIT_ACTIONS } from "../lib/audit/director-audit.js";
import {
  DIRECTOR_COMM_ATTACHMENT_MAX_COUNT,
  validateDirectorCommunicationAttachments,
} from "../lib/director-communication-attachments.js";

function thenableQuery(getResult) {
  let inIds = null;
  const chain = {
    select() {
      return chain;
    },
    neq() {
      return chain;
    },
    eq() {
      return chain;
    },
    in(_col, ids) {
      inIds = ids;
      return chain;
    },
    order() {
      return chain;
    },
    range() {
      return Promise.resolve(getResult(inIds));
    },
    maybeSingle() {
      return Promise.resolve(getResult(inIds));
    },
    insert() {
      return chain;
    },
    update() {
      return chain;
    },
    delete() {
      return chain;
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve(getResult(inIds)).then(onFulfilled, onRejected);
    },
  };
  return chain;
}

function buildApps(count, { prefix = "app", status = "stage_1_submitted", university = "UG" } = {}) {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return {
      id: `${prefix}-${n}`,
      user_id: `u-${prefix}-${n}`,
      status,
      full_name: `Applicant ${String(n).padStart(3, "0")}`,
      university: n % 2 === 0 ? "KNUST" : university,
      program: "BSc Computer Science",
      year_of_study: "Level 300",
      interview_slot_id: n <= 5 ? "slot-1" : null,
      profiles: {
        full_name: `Applicant ${String(n).padStart(3, "0")}`,
        email: `applicant${n}@example.com`,
      },
    };
  });
}

const SLOT = {
  id: "slot-1",
  batch_name: "Batch A",
  interview_date: "2026-12-10",
  interview_time: "09:00",
  end_time: "10:00",
  status: "scheduled",
};

const CANCELLED_SLOT = {
  id: "slot-cancelled",
  batch_name: "Cancelled Batch",
  interview_date: "2026-12-01",
  interview_time: "09:00",
  end_time: "10:00",
  status: "cancelled",
};

const INVITEES = [
  {
    id: "inv-1",
    full_name: "Invitee One",
    university: "Oxford",
    email: "invitee1@oxford.example",
    email_normalized: "invitee1@oxford.example",
    programme_of_study: "MPhil",
    interview_slot_id: "slot-1",
    source_type: "university_invitee",
    published_at: "2026-11-01T00:00:00Z",
    invitation_sent_at: "2026-11-01T00:00:00Z",
  },
  {
    id: "inv-draft",
    full_name: "Unpublished Invitee",
    university: "MIT",
    email: "draft@mit.example",
    programme_of_study: "PhD",
    interview_slot_id: "slot-1",
    source_type: "university_invitee",
    published_at: null,
    invitation_sent_at: null,
  },
  {
    id: "inv-cancelled",
    full_name: "Cancelled Batch Invitee",
    university: "Cambridge",
    email: "cancelled@cam.example",
    programme_of_study: "MSc",
    interview_slot_id: "slot-cancelled",
    source_type: "university_invitee",
    published_at: "2026-11-01T00:00:00Z",
    invitation_sent_at: "2026-11-01T00:00:00Z",
  },
];

function makeAdmin({ apps = buildApps(60), invitees = INVITEES, slots = [SLOT, CANCELLED_SLOT] } = {}) {
  return {
    from(table) {
      if (table === "applications") {
        return thenableQuery((inIds) => {
          let rows = apps.filter((a) => a.status !== "draft");
          if (Array.isArray(inIds) && inIds.length) {
            const set = new Set(inIds.map(String));
            rows = rows.filter((a) => set.has(String(a.id)));
          }
          return { data: rows, error: null };
        });
      }
      if (table === "interview_special_invitees") {
        return thenableQuery((inIds) => {
          let rows = invitees;
          if (Array.isArray(inIds) && inIds.length) {
            const set = new Set(inIds.map(String));
            rows = rows.filter((r) => set.has(String(r.id)));
          }
          return { data: rows, error: null };
        });
      }
      if (table === "interview_slots") {
        return thenableQuery(() => ({ data: slots, error: null }));
      }
      if (table === "assessor_assignments" || table === "application_assessments") {
        return thenableQuery(() => ({ data: [], error: null }));
      }
      if (
        table === "director_communication_recipient_groups" ||
        table === "director_communication_recipient_group_members"
      ) {
        return thenableQuery(() => ({
          data: null,
          error: { code: "42P01", message: "relation does not exist" },
        }));
      }
      return thenableQuery(() => ({ data: [], error: null }));
    },
  };
}

test("custom_selection is allowlisted and labeled", () => {
  assert.equal(isValidCommunicationAudience(CUSTOM_SELECTION_AUDIENCE), true);
  assert.ok(COMMUNICATION_AUDIENCES.includes("custom_selection"));
  assert.equal(COMMUNICATION_AUDIENCE_LABELS.custom_selection, "Select Multiple Applicants");
  assert.equal(filterClassifiedByAudience([{ app: { id: "1" } }], "custom_selection").length, 0);
});

test("normalizeSelectionKeys dedupes and sorts a:/i: keys", () => {
  const keys = normalizeSelectionKeys([
    "a:b",
    inviteeSelectionKey("inv-1"),
    applicantSelectionKey("b"),
    "a:a",
    "i:inv-1",
    "garbage",
  ]);
  assert.deepEqual(keys, ["a:a", "a:b", "a:garbage", "i:inv-1"]);
  assert.equal(parseSelectionKeysFromBody({ selection_keys: keys }).length, 4);
  assert.deepEqual(
    parseSelectionKeysFromBody({
      application_ids: ["x"],
      invitee_ids: ["y"],
    }),
    ["a:x", "i:y"]
  );
});

test("fingerprint is stable and mismatch is detected", () => {
  const keys = normalizeSelectionKeys(["a:2", "a:1", "i:inv-1"]);
  const fp = fingerprintSelectionKeys(keys);
  assert.equal(fp, fingerprintSelectionKeys(["a:1", "i:inv-1", "a:2"]));

  const sendable = [
    {
      selection_key: "a:1",
      application_id: "1",
      invitee_id: null,
      user_id: "u1",
      source_kind: "applicant",
      email: "One@Example.com",
      full_name: "Ada",
      university: "UG",
    },
  ];
  const snap = fingerprintRecipientSnapshot({
    selectionKeys: keys,
    descriptors: sendable,
    sendable,
    excluded: [],
  });
  assert.equal(
    snap,
    fingerprintRecipientSnapshot({
      selectionKeys: ["a:1", "i:inv-1", "a:2"],
      descriptors: sendable,
      sendable: [{ ...sendable[0], email: "one@example.com" }],
      excluded: [],
    })
  );
  assert.equal(assertSelectionFingerprintMatch({ selection_fingerprint: snap }, snap).ok, true);
  assert.equal(assertSelectionFingerprintMatch({ selection_fingerprint: snap }, "").code, "SELECTION_STALE");
  assert.equal(
    assertSelectionFingerprintMatch({ selection_fingerprint: snap }, "deadbeef").code,
    "SELECTION_STALE"
  );
});

test("invitee eligibility excludes unpublished and cancelled-batch invitees", () => {
  const slotsById = { "slot-1": SLOT, "slot-cancelled": CANCELLED_SLOT };
  assert.equal(isEligibleCommunicationInvitee(INVITEES[0], slotsById), true);
  assert.equal(isEligibleCommunicationInvitee(INVITEES[1], slotsById), false);
  assert.equal(isEligibleCommunicationInvitee(INVITEES[2], slotsById), false);
});

test("picker search spans full dataset across pages and keeps selection state", async () => {
  const apps = buildApps(60);
  apps.push({
    id: "draft-1",
    user_id: "u-draft",
    status: "draft",
    full_name: "Draft Person",
    university: "UG",
    profiles: { email: "draft@example.com" },
  });
  const admin = makeAdmin({ apps });
  const page1 = await loadCustomSelectionPicker(admin, { page: 1, page_size: 25 }, []);
  assert.equal(page1.ok, true);
  assert.ok(page1.total >= 60);
  assert.equal(page1.candidates.length, 25);
  assert.ok(!page1.candidates.some((c) => c.status === "draft"));

  const inviteePage = await loadCustomSelectionPicker(admin, {
    page: 1,
    page_size: 25,
    type: "special_invitee",
  });
  assert.equal(inviteePage.ok, true);
  assert.ok(inviteePage.candidates.some((c) => c.candidate_type === "special_invitee"));
  assert.ok(!inviteePage.candidates.some((c) => c.invitee_id === "inv-draft"));
  assert.ok(!inviteePage.candidates.some((c) => c.invitee_id === "inv-cancelled"));

  const selected = page1.candidates.slice(0, 3).map((c) => c.selection_key);
  const page2 = await loadCustomSelectionPicker(
    admin,
    { page: 1, page_size: 25, q: "Applicant 050" },
    selected
  );
  assert.equal(page2.ok, true);
  assert.equal(page2.selected_count, 3);
  assert.ok(page2.total >= 1);
  assert.ok(page2.candidates.every((c) => /050|applicant50/i.test(`${c.full_name} ${c.email}`)));

  const byInstitution = await loadCustomSelectionPicker(admin, {
    page: 1,
    page_size: 50,
    institution: "KNUST",
  });
  assert.ok(byInstitution.candidates.every((c) => /knust/i.test(c.university || "")));

  const selectedOnly = await loadCustomSelectionPicker(
    admin,
    { page: 1, page_size: 25, selected_only: true },
    selected
  );
  assert.equal(selectedOnly.total, 3);
  assert.equal(selectedOnly.candidates.length, 3);
});

test("resolveCustomSelection supports 50+ mixed applicants and invitees without mutating apps", async () => {
  const apps = buildApps(55);
  const admin = makeAdmin({ apps });
  const keys = [
    ...apps.slice(0, 49).map((a) => applicantSelectionKey(a.id)),
    inviteeSelectionKey("inv-1"),
  ];
  assert.equal(keys.length, 50);

  const resolved = await resolveCustomSelection(admin, keys);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.audience, CUSTOM_SELECTION_AUDIENCE);
  assert.equal(resolved.mutates_applications, false);
  assert.equal(resolved.mutates_interview_assignments, false);
  assert.equal(resolved.sendable.length, 50);
  assert.equal(resolved.selection_keys.length, 50);
  assert.ok(resolved.selection_fingerprint);
  assert.equal(resolved.invitee_count, 1);
  assert.equal(resolved.applicant_count, 49);
  assert.ok(resolved.sendable.some((r) => r.source_kind === "invitee"));
  assert.ok(resolved.sendable.every((r) => r.email && r.email.includes("@")));

  const viaAudience = await resolveCommunicationAudience(admin, "custom_selection", null, {
    selection_keys: keys,
  });
  assert.equal(viaAudience.ok, true);
  assert.equal(viaAudience.sendable.length, 50);
  assert.equal(viaAudience.selection_fingerprint, resolved.selection_fingerprint);
});

test("duplicate emails and missing emails are excluded; snapshot fingerprint covers outcomes", async () => {
  const apps = [
    {
      id: "dup-1",
      user_id: "u1",
      status: "stage_1_submitted",
      full_name: "Dup One",
      university: "UG",
      profiles: { email: "shared@example.com" },
    },
    {
      id: "dup-2",
      user_id: "u2",
      status: "stage_1_submitted",
      full_name: "Dup Two",
      university: "UG",
      profiles: { email: "shared@example.com" },
    },
    {
      id: "bad-1",
      user_id: "u3",
      status: "stage_1_submitted",
      full_name: "No Email",
      university: "UG",
      profiles: { email: "" },
    },
    {
      id: "ok-1",
      user_id: "u4",
      status: "stage_1_submitted",
      full_name: "Ok Person",
      university: "UG",
      profiles: { email: "ok@example.com" },
    },
  ];
  const admin = makeAdmin({ apps, invitees: [] });
  const keys = apps.map((a) => applicantSelectionKey(a.id));
  const resolved = await resolveCustomSelection(admin, keys);
  assert.equal(resolved.ok, true);
  // Deduping collapses duplicate emails before exclusion reporting; missing email is excluded.
  assert.equal(resolved.sendable.length, 2);
  assert.equal(resolved.excluded.length, 1);
  assert.equal(resolved.excluded[0].full_name, "No Email");
  assert.deepEqual(
    resolved.sendable.map((r) => r.email).sort(),
    ["ok@example.com", "shared@example.com"]
  );
  assert.equal(resolved.selection_keys.length, 4);
  assert.equal(assertSelectionFingerprintMatch(resolved, resolved.selection_fingerprint).ok, true);
  // Keys-only fingerprint must not validate a full snapshot fingerprint.
  assert.equal(
    assertSelectionFingerprintMatch(resolved, fingerprintSelectionKeys(keys)).ok,
    false
  );
  assert.equal(
    assertSelectionFingerprintMatch(resolved, fingerprintSelectionKeys(keys)).code,
    "SELECTION_STALE"
  );
});

test("stale selection and recipient changes after preview require refresh", async () => {
  const apps = buildApps(3);
  const admin = makeAdmin({ apps });
  const keys = [applicantSelectionKey("app-1"), applicantSelectionKey("missing-id")];
  const stale = await resolveCustomSelection(admin, keys);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "SELECTION_STALE");

  const goodKeys = [applicantSelectionKey("app-1"), applicantSelectionKey("app-2")];
  const preview = await resolveCustomSelection(admin, goodKeys);
  assert.equal(preview.ok, true);
  const changed = assertSelectionFingerprintMatch(
    {
      ...preview,
      selection_keys: [...goodKeys, applicantSelectionKey("app-3")],
      selection_fingerprint: null,
    },
    preview.selection_fingerprint
  );
  assert.equal(changed.ok, false);
  assert.equal(changed.code, "SELECTION_STALE");

  const ineligibleInvitee = await resolveCustomSelection(admin, [
    inviteeSelectionKey("inv-draft"),
  ]);
  assert.equal(ineligibleInvitee.ok, false);
  assert.equal(ineligibleInvitee.code, "SELECTION_STALE");
});

test("email or personalization changes after preview return SELECTION_STALE before send", async () => {
  const apps = [
    {
      id: "app-1",
      user_id: "u1",
      status: "stage_1_submitted",
      full_name: "Ama Mensah",
      university: "UG",
      profiles: { email: "ama@example.com", full_name: "Ama Mensah" },
    },
    {
      id: "app-2",
      user_id: "u2",
      status: "stage_1_submitted",
      full_name: "Kofi Boateng",
      university: "KNUST",
      profiles: { email: "kofi@example.com", full_name: "Kofi Boateng" },
    },
  ];
  const admin = makeAdmin({ apps, invitees: [] });
  const keys = apps.map((a) => applicantSelectionKey(a.id));
  const preview = await resolveCustomSelection(admin, keys);
  assert.equal(preview.ok, true);
  assert.equal(assertSelectionFingerprintMatch(preview, preview.selection_fingerprint).ok, true);

  const emailChanged = {
    ...preview,
    selection_fingerprint: null,
    sendable: preview.sendable.map((row, i) =>
      i === 0 ? { ...row, email: "ama.changed@example.com" } : row
    ),
  };
  const emailCheck = assertSelectionFingerprintMatch(
    emailChanged,
    preview.selection_fingerprint
  );
  assert.equal(emailCheck.ok, false);
  assert.equal(emailCheck.code, "SELECTION_STALE");

  const nameChanged = {
    ...preview,
    selection_fingerprint: null,
    sendable: preview.sendable.map((row, i) =>
      i === 0 ? { ...row, full_name: "Ama Renamed" } : row
    ),
    snapshot_descriptors: preview.snapshot_descriptors.map((row, i) =>
      i === 0 ? { ...row, full_name: "Ama Renamed" } : row
    ),
  };
  const nameCheck = assertSelectionFingerprintMatch(nameChanged, preview.selection_fingerprint);
  assert.equal(nameCheck.ok, false);
  assert.equal(nameCheck.code, "SELECTION_STALE");

  // Re-resolve after mutating authoritative email → new fingerprint, old preview rejected.
  apps[0].profiles.email = "ama.new@example.com";
  const reResolved = await resolveCustomSelection(admin, keys);
  assert.equal(reResolved.ok, true);
  assert.notEqual(reResolved.selection_fingerprint, preview.selection_fingerprint);
  const staleSend = assertSelectionFingerprintMatch(reResolved, preview.selection_fingerprint);
  assert.equal(staleSend.ok, false);
  assert.equal(staleSend.code, "SELECTION_STALE");
});

test("send route validates snapshot fingerprint before persistence", () => {
  const create = readFileSync(resolve("app/api/director/communications/route.js"), "utf8");
  assert.match(create, /assertSelectionFingerprintMatch\(resolved,/);
  assert.match(create, /SELECTION_STALE/);
  const fingerIdx = create.indexOf("assertSelectionFingerprintMatch(resolved");
  const insertIdx = create.indexOf("audience_type: audience");
  const batchIdx = create.indexOf("processCommunicationBatch(admin, created.id");
  assert.ok(fingerIdx > 0 && insertIdx > fingerIdx, "fingerprint must run before campaign insert");
  assert.ok(batchIdx > insertIdx, "send batch must run after persistence");
});

test("empty custom selection and over-max are rejected", async () => {
  const admin = makeAdmin();
  const empty = await resolveCustomSelection(admin, []);
  assert.equal(empty.ok, false);

  const tooMany = Array.from({ length: CUSTOM_SELECTION_MAX_RECIPIENTS + 1 }, (_, i) =>
    applicantSelectionKey(`x-${i}`)
  );
  const over = await resolveCustomSelection(admin, tooMany);
  assert.equal(over.ok, false);
  assert.match(over.error, /at most/i);
});

test("saved recipient group helpers validate names and detect missing migration", () => {
  assert.equal(validateRecipientGroupName("11th Class — Availability Confirmation").ok, true);
  assert.equal(validateRecipientGroupName("x").ok, false);
  assert.equal(MAX_GROUP_MEMBERS, 500);
  assert.equal(
    isMissingRecipientGroupsRelation({ code: "42P01", message: "relation does not exist" }),
    true
  );
  const presented = presentRecipientGroup(
    {
      id: "g1",
      name: "11th Class — Availability Confirmation",
      created_by: "d1",
      created_at: "2026-12-01",
      updated_at: "2026-12-01",
    },
    50
  );
  assert.equal(presented.member_count, 50);
  assert.equal(presented.name, "11th Class — Availability Confirmation");
});

test("filters parse defaults safely", () => {
  const filters = parseCustomSelectionFilters({
    q: " Ama ",
    page: "2",
    page_size: "99",
    type: "special_invitee",
    selected_only: "true",
  });
  assert.equal(filters.q, "Ama");
  assert.equal(filters.page, 2);
  assert.equal(filters.pageSize, 50);
  assert.equal(filters.candidateType, "special_invitee");
  assert.equal(filters.selectedOnly, true);
});

test("custom selection APIs and UI enforce director auth, fingerprint, and no status mutation", () => {
  const preview = readFileSync(resolve("app/api/director/communications/preview/route.js"), "utf8");
  assert.match(preview, /requireActiveDirector/);
  assert.match(preview, /CUSTOM_SELECTION_AUDIENCE|custom_selection/);
  assert.match(preview, /selection_fingerprint/);
  assert.match(preview, /Client-provided recipient lists are not allowed/);

  const create = readFileSync(resolve("app/api/director/communications/route.js"), "utf8");
  assert.match(create, /assertSelectionFingerprintMatch/);
  assert.match(create, /selection_fingerprint/);
  assert.match(create, /invitee_id: r\.invitee_id \|\| null/);
  assert.doesNotMatch(create, /applications\.update|\.from\("applications"\)\.update/);
  assert.doesNotMatch(create, /enrol|accepted|rejected/);

  const recipients = readFileSync(
    resolve("app/api/director/communications/recipients/route.js"),
    "utf8"
  );
  assert.match(recipients, /requireActiveDirector/);
  assert.match(recipients, /loadCustomSelectionPicker/);

  const groups = readFileSync(
    resolve("app/api/director/communications/recipient-groups/route.js"),
    "utf8"
  );
  assert.match(groups, /requireActiveDirector/);
  assert.match(groups, /createRecipientGroup/);

  const groupId = readFileSync(
    resolve("app/api/director/communications/recipient-groups/[id]/route.js"),
    "utf8"
  );
  assert.match(groupId, /renameRecipientGroup/);
  assert.match(groupId, /deleteRecipientGroup/);
  assert.match(groupId, /replaceRecipientGroupMembers/);

  const ui = readFileSync(
    resolve("app/(dashboard)/director/communications/CommunicationsClient.jsx"),
    "utf8"
  );
  assert.match(ui, /custom_selection/);
  assert.match(ui, /selectionFingerprint/);
  assert.match(ui, /DirectorCommunicationCustomRecipients/);
  assert.match(ui, /Only the exact previewed selection will be emailed/);

  const picker = readFileSync(
    resolve("components/director/DirectorCommunicationCustomRecipients.jsx"),
    "utf8"
  );
  assert.match(picker, /Select All on Current Page/);
  assert.match(picker, /Clear Selection/);
  assert.match(picker, /Show Selected Only/);
  assert.match(picker, /University Special Invitee/);
  assert.doesNotMatch(picker, /Select all matching/i);

  for (const action of [
    "communication.recipient_group_created",
    "communication.recipient_group_renamed",
    "communication.recipient_group_updated",
    "communication.recipient_group_deleted",
  ]) {
    assert.ok(DIRECTOR_AUDIT_ACTIONS.includes(action), action);
  }
});

test("recipient-groups migration exists, is additive, and was not applied by this feature path", () => {
  const mig = resolve(
    "supabase/migrations/202612010001_director_communication_recipient_groups.sql"
  );
  assert.equal(existsSync(mig), true);
  const sql = readFileSync(mig, "utf8");
  assert.match(sql, /director_communication_recipient_groups/);
  assert.match(sql, /director_communication_recipient_group_members/);
  assert.match(sql, /invitee_id/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /role = 'director'/);
  assert.doesNotMatch(sql, /DROP TABLE|TRUNCATE|DELETE FROM applications/);
  assert.doesNotMatch(sql, /UPDATE\s+applications\s+SET/i);
  assert.doesNotMatch(sql, /\bCREATE TABLE\s+.*enrol/i);
});

test("continue/retry still uses persisted snapshot only; attachments remain compatible", () => {
  assert.equal(continueUsesPersistedSnapshotOnly(), true);
  const continueRoute = readFileSync(
    resolve("app/api/director/communications/[id]/continue/route.js"),
    "utf8"
  );
  assert.match(continueRoute, /processCommunicationBatch/);
  assert.doesNotMatch(continueRoute, /resolveCommunicationAudience|custom_selection/);

  const files = Array.from({ length: 2 }, (_, i) => ({
    file: { name: `note-${i}.pdf`, size: 1024, type: "application/pdf" },
  }));
  assert.equal(validateDirectorCommunicationAttachments(files).ok, true);
  assert.ok(DIRECTOR_COMM_ATTACHMENT_MAX_COUNT >= 1);
});
