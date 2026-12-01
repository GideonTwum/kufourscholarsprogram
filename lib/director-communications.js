/**
 * Director → applicant communications: audiences, templates, personalization,
 * and recipient resolution helpers.
 *
 * Audiences reuse Director operational scope + workflow classifier.
 * Recipients are always resolved server-side — never from client email lists.
 */

import {
  DIRECTOR_PENDING_STATUSES,
  applyDirectorOperationalScope,
} from "./director-application-scope.js";
import {
  classifyDirectorApplications,
  DIRECTOR_WORKFLOW_LABELS,
} from "./director-application-workflow.js";
import { loadDirectorAssignmentWorkflowMeta } from "./director-assignment-workflow-meta.js";
import { escapeHtmlWithBreaks } from "./email/escape.js";
import {
  INTERVIEW_INVITEES_TABLE,
  UNIVERSITY_INVITEE_LABEL,
  UNIVERSITY_INVITEE_SOURCE,
  isMissingInviteeRelation,
} from "./director-interview-invitees.js";
import { INTERVIEW_SLOTS_TABLE } from "./director-interview-batches.js";
import { formatAssignedBatchLabel } from "./director-interview-assignment.js";

/** Max emails sent in a single HTTP request (progressive batching for larger audiences). */
export const COMMUNICATION_BATCH_SIZE = 15;

/** Soft preview page size for Director UI. */
export const COMMUNICATION_PREVIEW_LIMIT = 50;

export const MAX_SUBJECT_LENGTH = 200;
export const MAX_BODY_LENGTH = 12000;

export const COMMUNICATION_AUDIENCES = [
  "all_submitted",
  "pending",
  "stage_1_approved",
  "unassigned",
  "assigned",
  "assessed",
  "interview_panel",
  "interview_review_pending",
  "called_for_interview",
  "university_special_invitees",
  "all_interview_participants",
  "accepted",
  "rejected",
  "individual",
  "custom_selection",
];

/**
 * Exact status-membership audiences (not workflow classifier buckets).
 * pending uses DIRECTOR_PENDING_STATUSES; accepted/rejected are exact matches.
 */
export const COMMUNICATION_STATUS_AUDIENCES = [
  "pending",
  "stage_1_approved",
  "interview_review_pending",
  "called_for_interview",
  "accepted",
  "rejected",
];

/** Audiences that load university special invitees (not applications). */
export const COMMUNICATION_INVITEE_AUDIENCES = [
  "university_special_invitees",
  "all_interview_participants",
];

export const COMMUNICATION_AUDIENCE_LABELS = {
  all_submitted: "All Submitted",
  pending: "Pending",
  stage_1_approved: "Awaiting Stage 2 Submission",
  unassigned: "Unassigned",
  assigned: "Assigned",
  assessed: "Assessed",
  interview_panel: "Interview Pipeline",
  interview_review_pending: "Shortlisted (Unscheduled)",
  called_for_interview: "Called for Interview",
  university_special_invitees: "University Special Invitees",
  all_interview_participants: "All Interview Participants",
  accepted: "Accepted",
  rejected: "Rejected",
  individual: "Individual Applicant",
  custom_selection: "Select Multiple Applicants",
};

/** Guidance shown in Compose UI — helps Directors avoid wrong templates. */
export const COMMUNICATION_AUDIENCE_HINTS = {
  pending:
    "Matches Director Applications → Pending: every operational application that is not accepted or rejected (includes interview stages).",
  stage_1_approved:
    "Exact status stage_1_approved only — applicants approved for Stage 1 who have not yet submitted Stage 2. Prefer this for Stage 2 deadline reminders.",
  interview_panel:
    "Interview pipeline: interview_review_pending + called_for_interview + interview. Use for neutral pipeline updates — not for “congratulations, you are shortlisted” wording.",
  interview_review_pending:
    "Only applicants with status interview_review_pending (shortlisted / unscheduled). Prefer the Shortlisted template here.",
  called_for_interview:
    "Only regular applicants with status called_for_interview (scheduled). Does not include university special invitees. Prefer Interview Details — not a first-time shortlist announcement.",
  university_special_invitees:
    "Director-registered university invitees from interview_special_invitees. Not applications. Sending this email does not publish batches or change applicant statuses.",
  all_interview_participants:
    "Combines Called for Interview applicants with University Special Invitees. Deduplicates by email. Does not include shortlisted-unscheduled applicants unless they are already called_for_interview.",
  accepted: "Exact status accepted only. Not based on assessor recommendations.",
  rejected: "Exact status rejected only. Not based on assessor recommendations.",
  custom_selection:
    "Manually choose regular applicants and university special invitees. Draft applications are excluded. Sending does not accept, enrol, or change application statuses.",
};

export const COMMUNICATION_STATUSES = [
  "draft",
  "queued",
  "processing",
  "completed",
  "partial_failure",
  "failed",
];

export const PERSONALIZATION_VARS = ["first_name", "full_name"];

/** Stale sending claims older than this are reclaimed as pending (crashed worker). */
export const SENDING_CLAIM_STALE_MS = 5 * 60 * 1000;

/**
 * Pure helper: resume/continue only attempts pending rows.
 * sent / failed / skipped are never auto-retried.
 */
export function shouldAttemptDelivery(deliveryStatus) {
  return deliveryStatus === "pending";
}

/**
 * Continue/resume operates on director_communication_recipients only —
 * audience membership is never recalculated after campaign creation.
 */
export function continueUsesPersistedSnapshotOnly() {
  return true;
}

export const COMMUNICATION_TEMPLATES = [
  {
    id: "application_update",
    label: "Application Update",
    subject: "Kufuor Scholars Program — Application Update",
    body: `Dear {{first_name}},

Thank you for your interest in the Kufuor Scholars Program.

We are writing with an update regarding your application. Please continue to monitor your applicant portal and email for further guidance.

Warm regards,
Kufuor Scholars Program`,
  },
  {
    id: "assessment_update",
    label: "Assessment Update",
    subject: "Kufuor Scholars Program — Assessment Update",
    body: `Dear {{first_name}},

Thank you for your patience as we review applications for the Kufuor Scholars Program.

We are writing with an update on the assessment stage of your application. Please check your applicant portal for any required next steps.

Warm regards,
Kufuor Scholars Program`,
  },
  {
    id: "shortlisted_interview",
    label: "Shortlisted for Interview",
    subject: "Kufuor Scholars Program — Shortlisted for Interview",
    body: `Dear {{first_name}},

Congratulations. You have been shortlisted for the next stage of the Kufuor Scholars Program recruitment process.

We will share interview details shortly through your applicant portal and email. Please ensure your contact details remain up to date.

Warm regards,
Kufuor Scholars Program`,
  },
  {
    id: "interview_details",
    label: "Interview Details",
    subject: "Kufuor Scholars Program — Interview Details",
    body: `Dear {{first_name}},

Please find your interview details for the Kufuor Scholars Program below.

Date: [insert date]
Time: [insert time]
Location / Format: [insert details]
Instructions: [insert any preparation notes]

If you have any questions, reply to this email or contact the Programme Office through your applicant portal.

Warm regards,
Kufuor Scholars Program`,
  },
  {
    id: "accepted",
    label: "Accepted",
    subject: "Kufuor Scholars Program — Congratulations",
    body: `Dear {{first_name}},

Congratulations. We are delighted to inform you that you have been accepted into the Kufuor Scholars Program.

Further onboarding details will follow. Please watch your email and applicant portal closely.

Warm regards,
Kufuor Scholars Program`,
  },
  {
    id: "not_selected",
    label: "Not Selected",
    subject: "Kufuor Scholars Program — Application Decision",
    body: `Dear {{first_name}},

Thank you for applying to the Kufuor Scholars Program and for the time and care you invested in your application.

After careful review, we are unable to offer you a place in this Class. This decision does not diminish the strength of your leadership potential, and we encourage you to continue pursuing opportunities for growth and service.

Warm regards,
Kufuor Scholars Program`,
  },
  {
    id: "missing_information",
    label: "Missing Information",
    subject: "Kufuor Scholars Program — Information Needed",
    body: `Dear {{first_name}},

We are reviewing your application to the Kufuor Scholars Program and need additional information or a document from you.

Please log in to your applicant portal and respond as soon as possible. If you have already provided the requested material, you may disregard this message.

Warm regards,
Kufuor Scholars Program`,
  },
  {
    id: "custom",
    label: "Custom Message",
    subject: "",
    body: `Dear {{first_name}},

`,
  },
];

export function isValidCommunicationAudience(audience) {
  return COMMUNICATION_AUDIENCES.includes(audience);
}

export function getCommunicationTemplate(id) {
  return COMMUNICATION_TEMPLATES.find((t) => t.id === id) || null;
}

/**
 * Extract first name from a full name (first whitespace-separated token).
 */
export function deriveFirstName(fullName) {
  const raw = typeof fullName === "string" ? fullName.trim() : "";
  if (!raw) return "Applicant";
  return raw.split(/\s+/)[0] || "Applicant";
}

/**
 * Replace allowlisted {{var}} tokens only. Unknown tokens are left unchanged
 * (not evaluated). Values are plain-text substituted — HTML escaping happens
 * when building email HTML.
 */
export function applyPersonalization(template, vars = {}) {
  const source = typeof template === "string" ? template : "";
  const allow = new Set(PERSONALIZATION_VARS);
  return source.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    if (!allow.has(key)) return match;
    const value = vars[key];
    if (value == null || String(value).trim() === "") {
      return key === "first_name" ? "Applicant" : "";
    }
    return String(value);
  });
}

export function buildPersonalizedEmail({ subject, body, fullName }) {
  const full = (fullName || "").trim() || "Applicant";
  const vars = {
    first_name: deriveFirstName(full),
    full_name: full,
  };
  const personalizedSubject = applyPersonalization(subject, vars).trim();
  const personalizedBody = applyPersonalization(body, vars).trim();
  return {
    subject: personalizedSubject,
    text: personalizedBody,
    html: `<div style="font-family: sans-serif; line-height: 1.5;">${escapeHtmlWithBreaks(personalizedBody)}</div>`,
    vars,
  };
}

export function validateCommunicationContent({ subject, body }) {
  const errors = {};
  const subj = typeof subject === "string" ? subject.trim() : "";
  const msg = typeof body === "string" ? body.trim() : "";
  if (!subj) errors.subject = "Subject is required.";
  else if (subj.length > MAX_SUBJECT_LENGTH) {
    errors.subject = `Subject must be at most ${MAX_SUBJECT_LENGTH} characters.`;
  }
  if (!msg) errors.body = "Message is required.";
  else if (msg.length > MAX_BODY_LENGTH) {
    errors.body = `Message must be at most ${MAX_BODY_LENGTH} characters.`;
  }
  return errors;
}

/**
 * Filter classified operational rows by communication audience.
 * @param {Array<{ app: object, workflow: string|null }>} classified
 * @param {string} audience
 * @param {string|null} applicationId — required for individual
 */
export function filterClassifiedByAudience(classified, audience, applicationId = null) {
  const list = Array.isArray(classified) ? classified : [];
  if (!isValidCommunicationAudience(audience)) return [];

  if (audience === "individual") {
    if (!applicationId) return [];
    return list.filter((row) => row.app?.id === applicationId);
  }
  // Custom selection is resolved via selection keys — never from classified lists.
  if (audience === "custom_selection") return [];
  if (audience === "all_submitted") return list;
  if (audience === "pending") {
    return list.filter((row) => DIRECTOR_PENDING_STATUSES.includes(row.app?.status));
  }
  if (audience === "stage_1_approved") {
    return list.filter((row) => row.app?.status === "stage_1_approved");
  }
  if (audience === "accepted") {
    return list.filter((row) => row.app?.status === "accepted");
  }
  if (audience === "rejected") {
    return list.filter((row) => row.app?.status === "rejected");
  }
  if (audience === "interview_review_pending") {
    return list.filter((row) => row.app?.status === "interview_review_pending");
  }
  if (audience === "called_for_interview") {
    return list.filter((row) => row.app?.status === "called_for_interview");
  }
  // Invitee audiences are resolved separately from applications.
  if (COMMUNICATION_INVITEE_AUDIENCES.includes(audience)) {
    return [];
  }
  // Workflow audiences (unassigned / assigned / assessed / interview_panel)
  return list.filter((row) => row.workflow === audience);
}

/**
 * Deduplicate recipients by user_id (preferred), else normalized email.
 * One message per person even if multiple application rows exist.
 */
export function dedupeCommunicationRecipients(rows) {
  const seenUser = new Set();
  const seenEmail = new Set();
  const out = [];
  for (const row of rows || []) {
    const userId = row.user_id || row.app?.user_id || null;
    const emailRaw =
      row.email ||
      row.profiles?.email ||
      row.app?.profiles?.email ||
      row.app?.email ||
      "";
    const email = typeof emailRaw === "string" ? emailRaw.trim().toLowerCase() : "";
    if (email && seenEmail.has(email)) continue;
    if (userId) {
      if (seenUser.has(userId)) continue;
      seenUser.add(userId);
    } else if (!email) {
      // Keep for exclusion reporting (no email)
    }
    if (email) seenEmail.add(email);
    out.push(row);
  }
  return out;
}

export function isValidRecipientEmail(email) {
  if (typeof email !== "string") return false;
  const e = email.trim();
  if (!e || !e.includes("@") || e.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

/**
 * Map classified application rows into recipient descriptors.
 */
export function buildRecipientDescriptors(classifiedRows) {
  return (classifiedRows || []).map((row) => {
    const app = row.app || {};
    const fullName =
      (typeof app.full_name === "string" && app.full_name.trim()) ||
      (typeof app.profiles?.full_name === "string" && app.profiles.full_name.trim()) ||
      "Applicant";
    const email =
      (typeof app.profiles?.email === "string" && app.profiles.email.trim()) ||
      (typeof app.email === "string" && app.email.trim()) ||
      "";
    return {
      application_id: app.id,
      invitee_id: null,
      user_id: app.user_id || null,
      full_name: fullName,
      university: app.university || "",
      status: app.status || "",
      workflow: row.workflow,
      workflow_label: row.workflow ? DIRECTOR_WORKFLOW_LABELS[row.workflow] : null,
      email,
      source_kind: "applicant",
      source_label: "Applicant",
      assigned_batch_label: null,
    };
  });
}

/**
 * Map university special invitees into recipient descriptors.
 * Does not create applications or change invitee/application status.
 */
export function buildInviteeRecipientDescriptors(invitees = [], slotsById = {}) {
  return (invitees || []).map((row) => {
    const slot = row.interview_slot_id ? slotsById[row.interview_slot_id] || null : null;
    const email =
      (typeof row.email === "string" && row.email.trim()) ||
      (typeof row.email_normalized === "string" && row.email_normalized.trim()) ||
      "";
    return {
      application_id: null,
      invitee_id: row.id,
      user_id: null,
      full_name: (typeof row.full_name === "string" && row.full_name.trim()) || "Invitee",
      university: (typeof row.university === "string" && row.university.trim()) || "",
      status: UNIVERSITY_INVITEE_SOURCE,
      workflow: null,
      workflow_label: null,
      email,
      source_kind: "invitee",
      source_label: UNIVERSITY_INVITEE_LABEL,
      assigned_batch_label: slot ? formatAssignedBatchLabel(slot) : null,
    };
  });
}

const INVITEE_COMMUNICATION_SELECT =
  "id, full_name, university, email, email_normalized, interview_slot_id, source_type";

/**
 * Load special invitees for communications. Missing table → empty list (migration pending).
 */
export async function loadCommunicationInvitees(admin) {
  const { data, error } = await admin
    .from(INTERVIEW_INVITEES_TABLE)
    .select(INVITEE_COMMUNICATION_SELECT)
    .order("full_name", { ascending: true, nullsFirst: false });
  if (error) {
    if (isMissingInviteeRelation(error)) {
      return { invitees: [], unavailable: true, error: null };
    }
    console.error("[director-communications] load invitees failed", {
      code: error.code || null,
      message: error.message || String(error),
    });
    return { invitees: [], unavailable: false, error };
  }
  const invitees = data || [];
  const slotIds = [...new Set(invitees.map((row) => row.interview_slot_id).filter(Boolean))];
  let slotsById = {};
  if (slotIds.length) {
    const { data: slots } = await admin
      .from(INTERVIEW_SLOTS_TABLE)
      .select("id, batch_name, interview_date, interview_time, end_time, status")
      .in("id", slotIds);
    slotsById = Object.fromEntries((slots || []).map((slot) => [slot.id, slot]));
  }
  return {
    invitees,
    descriptors: buildInviteeRecipientDescriptors(invitees, slotsById),
    unavailable: false,
    error: null,
  };
}

/**
 * Finalize descriptors shared by applicant and invitee audiences.
 */
export function finalizeCommunicationRecipients(descriptors) {
  const deduped = dedupeCommunicationRecipients(descriptors);
  const { sendable, excluded } = partitionRecipients(deduped);
  return { deduped, sendable, excluded, totalMatched: deduped.length };
}

/**
 * Split recipients into sendable vs excluded (invalid/missing email).
 */
export function partitionRecipients(descriptors) {
  const sendable = [];
  const excluded = [];
  for (const row of descriptors || []) {
    if (isValidRecipientEmail(row.email)) sendable.push({ ...row, email: row.email.trim() });
    else excluded.push(row);
  }
  return { sendable, excluded };
}

/**
 * Columns used when resolving communication audiences.
 * Email comes from profiles via FK — applications has no email column.
 */
export const COMMUNICATION_APPLICATION_SELECT =
  "id, user_id, status, full_name, university, profiles!applications_user_id_fkey(full_name, email)";

/** Minimum characters before applicant search runs. */
export const COMMUNICATION_APPLICANT_SEARCH_MIN_CHARS = 2;

/** Max search results returned to the Director selector. */
export const COMMUNICATION_APPLICANT_SEARCH_LIMIT = 15;

/** Approved fields for applicant search/preselect responses. */
export const COMMUNICATION_APPLICANT_SEARCH_FIELDS = [
  "application_id",
  "full_name",
  "email",
  "university",
  "status",
];

/**
 * Escape `%` / `_` for PostgREST ilike patterns.
 */
export function escapeIlikePattern(raw) {
  return String(raw ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
}

/**
 * Map an applications row (+ profiles join) to the selector DTO.
 * Never includes documents, phone, address, or assessments.
 */
export function mapApplicationToApplicantSearchResult(app) {
  if (!app?.id || app.status === "draft") return null;
  const fullName =
    (typeof app.full_name === "string" && app.full_name.trim()) ||
    (typeof app.profiles?.full_name === "string" && app.profiles.full_name.trim()) ||
    "Applicant";
  const email =
    typeof app.profiles?.email === "string" ? app.profiles.email.trim() : "";
  return {
    application_id: app.id,
    full_name: fullName,
    email,
    university: typeof app.university === "string" ? app.university.trim() : "",
    status: app.status || "",
  };
}

/**
 * Load one operational application for selector preselect (detail-page deep link).
 */
export async function lookupCommunicationApplicantById(admin, applicationId) {
  const id = typeof applicationId === "string" ? applicationId.trim() : "";
  if (!id) return { ok: false, error: "application_id is required.", applicant: null };

  const { data: app, error } = await admin
    .from("applications")
    .select(COMMUNICATION_APPLICATION_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (error) {
    console.error("[director-communications] applicant lookup failed", {
      route: "lookupCommunicationApplicantById",
      code: error.code || null,
      message: error.message || String(error),
      operation: "applications.select.by_id",
    });
    return { ok: false, error: "Could not load applicant.", applicant: null };
  }
  if (!app || app.status === "draft") {
    return { ok: false, error: "Applicant not found or is still a draft.", applicant: null };
  }
  return { ok: true, applicant: mapApplicationToApplicantSearchResult(app) };
}

/**
 * Server-side applicant search for Individual communications selector.
 * Operational scope only (drafts excluded). Uses profiles.email — never applications.email.
 */
export async function searchCommunicationApplicants(admin, rawQuery) {
  const q = typeof rawQuery === "string" ? rawQuery.trim() : "";
  if (q.length < COMMUNICATION_APPLICANT_SEARCH_MIN_CHARS) {
    return {
      ok: true,
      applicants: [],
      message: `Type at least ${COMMUNICATION_APPLICANT_SEARCH_MIN_CHARS} characters to search.`,
    };
  }

  const pattern = `%${escapeIlikePattern(q)}%`;
  const byId = new Map();

  // Name search on applications (operational)
  let nameQuery = admin
    .from("applications")
    .select(COMMUNICATION_APPLICATION_SELECT)
    .ilike("full_name", pattern)
    .limit(COMMUNICATION_APPLICANT_SEARCH_LIMIT * 2);
  nameQuery = applyDirectorOperationalScope(nameQuery);
  const { data: byName, error: nameErr } = await nameQuery;
  if (nameErr) {
    console.error("[director-communications] applicant search (name) failed", {
      route: "searchCommunicationApplicants",
      code: nameErr.code || null,
      message: nameErr.message || String(nameErr),
      operation: "applications.select.search_name",
    });
    return { ok: false, error: "Could not search applicants.", applicants: [] };
  }
  for (const app of byName || []) {
    const mapped = mapApplicationToApplicantSearchResult(app);
    if (mapped) byId.set(mapped.application_id, mapped);
  }

  // Institution search (helps distinguish duplicate names)
  let uniQuery = admin
    .from("applications")
    .select(COMMUNICATION_APPLICATION_SELECT)
    .ilike("university", pattern)
    .limit(COMMUNICATION_APPLICANT_SEARCH_LIMIT);
  uniQuery = applyDirectorOperationalScope(uniQuery);
  const { data: byUni, error: uniErr } = await uniQuery;
  if (uniErr) {
    console.error("[director-communications] applicant search (university) failed", {
      route: "searchCommunicationApplicants",
      code: uniErr.code || null,
      message: uniErr.message || String(uniErr),
      operation: "applications.select.search_university",
    });
    return { ok: false, error: "Could not search applicants.", applicants: [] };
  }
  for (const app of byUni || []) {
    const mapped = mapApplicationToApplicantSearchResult(app);
    if (mapped) byId.set(mapped.application_id, mapped);
  }

  // Email search via profiles, then operational applications for those users
  const { data: emailProfiles, error: emailErr } = await admin
    .from("profiles")
    .select("id")
    .ilike("email", pattern)
    .limit(COMMUNICATION_APPLICANT_SEARCH_LIMIT * 2);

  if (emailErr) {
    console.error("[director-communications] applicant search (email) failed", {
      route: "searchCommunicationApplicants",
      code: emailErr.code || null,
      message: emailErr.message || String(emailErr),
      operation: "profiles.select.search_email",
    });
    return { ok: false, error: "Could not search applicants.", applicants: [] };
  }

  const userIds = (emailProfiles || []).map((p) => p.id).filter(Boolean);
  if (userIds.length > 0) {
    let emailAppsQuery = admin
      .from("applications")
      .select(COMMUNICATION_APPLICATION_SELECT)
      .in("user_id", userIds)
      .limit(COMMUNICATION_APPLICANT_SEARCH_LIMIT * 2);
    emailAppsQuery = applyDirectorOperationalScope(emailAppsQuery);
    const { data: byEmail, error: emailAppsErr } = await emailAppsQuery;
    if (emailAppsErr) {
      console.error("[director-communications] applicant search (email apps) failed", {
        route: "searchCommunicationApplicants",
        code: emailAppsErr.code || null,
        message: emailAppsErr.message || String(emailAppsErr),
        operation: "applications.select.search_by_user",
      });
      return { ok: false, error: "Could not search applicants.", applicants: [] };
    }
    for (const app of byEmail || []) {
      const mapped = mapApplicationToApplicantSearchResult(app);
      if (mapped) byId.set(mapped.application_id, mapped);
    }
  }

  const applicants = [...byId.values()]
    .sort((a, b) => a.full_name.localeCompare(b.full_name, undefined, { sensitivity: "base" }))
    .slice(0, COMMUNICATION_APPLICANT_SEARCH_LIMIT);

  return {
    ok: true,
    applicants,
    message:
      applicants.length === 0
        ? "No submitted applicants found."
        : `${applicants.length} applicant${applicants.length === 1 ? "" : "s"} found.`,
  };
}

/**
 * Load operational applications + classify for communications (Admin client).
 * University special invitees are loaded only for invitee audiences — never mixed
 * into status-based applicant audiences like called_for_interview.
 * Resolving / sending never mutates applications.status or interview assignments.
 */
export async function resolveCommunicationAudience(
  admin,
  audience,
  applicationId = null,
  options = {}
) {
  if (!isValidCommunicationAudience(audience)) {
    return {
      ok: false,
      error: "Invalid audience.",
      sendable: [],
      excluded: [],
      totalMatched: 0,
    };
  }

  if (audience === "custom_selection") {
    const { resolveCustomSelection } = await import("./director-communication-custom-selection.js");
    return resolveCustomSelection(admin, options.selection_keys || options.selectionKeys || []);
  }

  if (audience === "individual") {
    if (!applicationId) {
      return { ok: false, error: "application_id is required for individual messages.", sendable: [], excluded: [], totalMatched: 0 };
    }
    const { data: app, error } = await admin
      .from("applications")
      .select(COMMUNICATION_APPLICATION_SELECT)
      .eq("id", applicationId)
      .maybeSingle();
    if (error) {
      console.error("[director-communications] load application failed", {
        route: "resolveCommunicationAudience",
        audience,
        code: error.code || null,
        message: error.message || String(error),
        operation: "applications.select.individual",
      });
      return { ok: false, error: "Could not load application.", sendable: [], excluded: [], totalMatched: 0 };
    }
    if (!app || app.status === "draft") {
      return { ok: false, error: "Application not found or is still a draft.", sendable: [], excluded: [], totalMatched: 0 };
    }
    const classified = classifyDirectorApplications([app], {});
    const descriptors = buildRecipientDescriptors(classified);
    const finalized = finalizeCommunicationRecipients(descriptors);
    return {
      ok: true,
      audience,
      audienceLabel: COMMUNICATION_AUDIENCE_LABELS[audience],
      sendable: finalized.sendable,
      excluded: finalized.excluded,
      totalMatched: finalized.totalMatched,
      mutates_applications: false,
      mutates_interview_assignments: false,
    };
  }

  if (audience === "university_special_invitees") {
    const loaded = await loadCommunicationInvitees(admin);
    if (loaded.error) {
      return {
        ok: false,
        error: "Could not load university special invitees.",
        sendable: [],
        excluded: [],
        totalMatched: 0,
      };
    }
    if (loaded.unavailable) {
      return {
        ok: false,
        error:
          "University special invitee storage is not available until the interview_special_invitees migration is applied.",
        sendable: [],
        excluded: [],
        totalMatched: 0,
      };
    }
    const finalized = finalizeCommunicationRecipients(loaded.descriptors || []);
    return {
      ok: true,
      audience,
      audienceLabel: COMMUNICATION_AUDIENCE_LABELS[audience],
      sendable: finalized.sendable,
      excluded: finalized.excluded,
      totalMatched: finalized.totalMatched,
      mutates_applications: false,
      mutates_interview_assignments: false,
    };
  }

  let query = admin.from("applications").select(COMMUNICATION_APPLICATION_SELECT);
  query = applyDirectorOperationalScope(query);
  const { data: applications, error: appErr } = await query;
  if (appErr) {
    console.error("[director-communications] load applications failed", {
      route: "resolveCommunicationAudience",
      audience,
      code: appErr.code || null,
      message: appErr.message || String(appErr),
      operation: "applications.select.operational",
    });
    return { ok: false, error: "Could not load applications.", sendable: [], excluded: [], totalMatched: 0 };
  }

  const apps = applications || [];
  const assignmentMap = await loadDirectorAssignmentWorkflowMeta(admin, apps, {
    logLabel: "director-communications",
  });
  const classified = classifyDirectorApplications(apps, assignmentMap);

  if (audience === "all_interview_participants") {
    const called = filterClassifiedByAudience(classified, "called_for_interview");
    const applicantDescriptors = buildRecipientDescriptors(called);
    const loaded = await loadCommunicationInvitees(admin);
    if (loaded.error) {
      return {
        ok: false,
        error: "Could not load university special invitees.",
        sendable: [],
        excluded: [],
        totalMatched: 0,
      };
    }
    const inviteeDescriptors = loaded.unavailable ? [] : loaded.descriptors || [];
    const finalized = finalizeCommunicationRecipients([
      ...applicantDescriptors,
      ...inviteeDescriptors,
    ]);
    return {
      ok: true,
      audience,
      audienceLabel: COMMUNICATION_AUDIENCE_LABELS[audience],
      sendable: finalized.sendable,
      excluded: finalized.excluded,
      totalMatched: finalized.totalMatched,
      applicant_count: applicantDescriptors.length,
      invitee_count: inviteeDescriptors.length,
      mutates_applications: false,
      mutates_interview_assignments: false,
    };
  }

  const filtered = filterClassifiedByAudience(classified, audience, applicationId);
  const descriptors = buildRecipientDescriptors(filtered);
  const finalized = finalizeCommunicationRecipients(descriptors);

  return {
    ok: true,
    audience,
    audienceLabel: COMMUNICATION_AUDIENCE_LABELS[audience],
    sendable: finalized.sendable,
    excluded: finalized.excluded,
    totalMatched: finalized.totalMatched,
    mutates_applications: false,
    mutates_interview_assignments: false,
  };
}
