import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

import {
  PANEL_CANDIDATE_TYPES,
  buildPanelListHref,
  candidateMatchesSearch,
  filterPanelCandidates,
  isSpecialInviteeEligibleForPanel,
  panelEmptyStateMessage,
  parsePanelCandidateFilters,
  presentPanelApplicantCandidate,
  presentPanelInviteeCandidate,
} from "../lib/panel-candidates.js";
import {
  computeWeightedInterviewScore,
  validateInterviewScorePayload,
} from "../lib/panel-interview-evaluation.js";

const slotsById = {
  "slot-1": {
    id: "slot-1",
    batch_name: "Batch A",
    interview_date: "2026-11-20",
    interview_time: "09:00",
    end_time: "10:00",
  },
  "slot-2": {
    id: "slot-2",
    batch_name: "Batch B",
    interview_date: "2026-11-21",
    interview_time: "11:00",
    end_time: "12:00",
  },
};

function sampleCandidates() {
  const applicantA = presentPanelApplicantCandidate(
    {
      id: "app-1111-aaaa-bbbb-cccccccccccc",
      status: "called_for_interview",
      university: "University of Ghana",
      programme_of_study: "Economics",
      interview_slot_id: "slot-1",
      profiles: { full_name: "Ama Mensah", email: "ama@example.com" },
    },
    { slotsById, evaluationScore: 82.5 }
  );
  const applicantB = presentPanelApplicantCandidate(
    {
      id: "app-2222-aaaa-bbbb-cccccccccccc",
      status: "interview",
      university: "KNUST",
      interview_slot_id: "slot-2",
      profiles: { full_name: "Kojo Boateng", email: "kojo@example.com" },
    },
    { slotsById, evaluationScore: null }
  );
  const invitee = presentPanelInviteeCandidate(
    {
      id: "inv-3333-aaaa-bbbb-cccccccccccc",
      full_name: "Adaeze Okonkwo",
      university: "University of Oxford",
      email: "adaeze@oxford.example",
      programme_of_study: "PPE",
      interview_slot_id: "slot-1",
      published_at: "2026-11-10T10:00:00Z",
    },
    { slotsById, evaluationScore: null }
  );
  return [applicantA, applicantB, invitee];
}

test("search by name, application ID, and institution", () => {
  const rows = sampleCandidates();
  assert.equal(candidateMatchesSearch(rows[0], "ama mensah"), true);
  assert.equal(candidateMatchesSearch(rows[0], "app-1111"), true);
  assert.equal(candidateMatchesSearch(rows[0], "university of ghana"), true);
  assert.equal(candidateMatchesSearch(rows[0], "ama@example.com"), true);
  assert.equal(candidateMatchesSearch(rows[2], "oxford"), true);
  assert.equal(candidateMatchesSearch(rows[1], "oxford"), false);
});

test("combined filters and search across full authorized set (not page-local)", () => {
  const rows = sampleCandidates();
  const filtered = filterPanelCandidates(rows, {
    q: "batch a",
    type: "all",
    eval: "pending",
    page: 1,
    page_size: 1,
  });
  // Only Adaeze is pending on Batch A; Ama is evaluated on Batch A.
  assert.equal(filtered.total, 1);
  assert.equal(filtered.candidates.length, 1);
  assert.equal(filtered.candidates[0].candidate_type, PANEL_CANDIDATE_TYPES.SPECIAL_INVITEE);
  assert.equal(filtered.counts.all, 3);
  assert.equal(filtered.counts.filtered, 1);

  const byType = filterPanelCandidates(rows, { type: "applicant", eval: "all" });
  assert.equal(byType.total, 2);
  assert.ok(byType.candidates.every((c) => c.candidate_type === "applicant"));

  const inviteesOnly = filterPanelCandidates(rows, { type: "special_invitee" });
  assert.equal(inviteesOnly.total, 1);

  const evaluated = filterPanelCandidates(rows, { eval: "evaluated" });
  assert.equal(evaluated.total, 1);
  assert.equal(evaluated.candidates[0].full_name, "Ama Mensah");
});

test("pagination still searches complete set then slices", () => {
  const many = [];
  for (let i = 0; i < 30; i += 1) {
    many.push(
      presentPanelApplicantCandidate(
        {
          id: `app-${String(i).padStart(4, "0")}`,
          university: i % 2 === 0 ? "University of Ghana" : "KNUST",
          profiles: { full_name: `Candidate ${String(i).padStart(2, "0")}`, email: `c${i}@ex.com` },
          interview_slot_id: "slot-1",
          status: "called_for_interview",
        },
        { slotsById, evaluationScore: null }
      )
    );
  }
  const page1 = filterPanelCandidates(many, { q: "university of ghana", page: 1, page_size: 5 });
  const page2 = filterPanelCandidates(many, { q: "university of ghana", page: 2, page_size: 5 });
  assert.equal(page1.total, 15);
  assert.equal(page1.candidates.length, 5);
  assert.equal(page2.candidates.length, 5);
  assert.notEqual(page1.candidates[0].id, page2.candidates[0].id);
  assert.ok(page1.candidates.every((c) => c.university === "University of Ghana"));
});

test("regular applicant and special invitee presentation keep distinct IDs and hrefs", () => {
  const [applicant, , invitee] = sampleCandidates();
  assert.equal(applicant.candidate_type, "applicant");
  assert.equal(applicant.href, `/panel/${applicant.application_id}`);
  assert.equal(applicant.special_invitee_id, null);
  assert.equal(invitee.candidate_type, "special_invitee");
  assert.equal(invitee.application_id, null);
  assert.equal(invitee.href, `/panel/invitee/${invitee.special_invitee_id}`);
  assert.match(invitee.candidate_type_label, /University Special Invitee/i);
});

test("unpublished, unassigned, or cancelled-batch invitees are not eligible for panel", () => {
  assert.equal(
    isSpecialInviteeEligibleForPanel({
      id: "x",
      interview_slot_id: "slot-1",
      published_at: null,
    }),
    false
  );
  assert.equal(
    isSpecialInviteeEligibleForPanel({
      id: "x",
      interview_slot_id: null,
      published_at: "2026-11-10T10:00:00Z",
    }),
    false
  );
  assert.equal(
    isSpecialInviteeEligibleForPanel({
      id: "x",
      interview_slot_id: "slot-1",
      published_at: "2026-11-10T10:00:00Z",
    }),
    true
  );
  assert.equal(
    isSpecialInviteeEligibleForPanel(
      {
        id: "x",
        interview_slot_id: "slot-cancelled",
        published_at: "2026-11-10T10:00:00Z",
      },
      { id: "slot-cancelled", status: "cancelled" }
    ),
    false
  );
});

test("evaluation validation and weighted score reuse existing rubric", () => {
  const bad = validateInterviewScorePayload({});
  assert.equal(bad.ok, false);
  const ok = validateInterviewScorePayload({
    appearance_personality: 5,
    leadership_qualities: 4,
    writing_skills: 3,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.total_weighted_score, computeWeightedInterviewScore(ok.scores));
  assert.ok(ok.total_weighted_score > 0);
});

test("URL helpers preserve filter state for back-navigation", () => {
  const href = buildPanelListHref({
    q: "oxford",
    type: "special_invitee",
    eval: "pending",
    batch: "slot-1",
  });
  assert.match(href, /q=oxford/);
  assert.match(href, /type=special_invitee/);
  assert.match(href, /eval=pending/);
  assert.match(href, /batch=slot-1/);
  const parsed = parsePanelCandidateFilters({
    q: "oxford",
    type: "special_invitee",
    eval: "pending",
    batch: "slot-1",
  });
  assert.equal(parsed.candidateType, "special_invitee");
  assert.equal(panelEmptyStateMessage(parsed, 3).title, "No candidates match your filters");
});

test("panel UI wires search, filters, invitee routes, and clear filters", () => {
  const list = readFileSync(
    resolve("app/(dashboard)/panel/page.js"),
    "utf8"
  );
  assert.match(list, /\/api\/panel\/candidates/);
  assert.match(list, /Clear Filters/);
  assert.match(list, /University Special Invitees/);
  assert.match(list, /Pending Evaluation/);
  assert.match(list, /buildPanelListHref/);
  assert.match(list, /from=\$\{encodeURIComponent\(backHref\)\}/);

  const inviteePage = readFileSync(
    resolve("app/(dashboard)/panel/invitee/[id]/page.js"),
    "utf8"
  );
  assert.match(inviteePage, /\/api\/panel\/invitees\/\$\{id\}/);
  assert.match(inviteePage, /\/api\/panel\/invitees\/\$\{id\}\/evaluation/);
  assert.match(inviteePage, /University Special Invitee|candidate_type_label/);
  assert.doesNotMatch(inviteePage, /access_token/);
});

test("invitee evaluation API prevents duplicates and requires active panel auth", () => {
  const route = readFileSync(
    resolve("app/api/panel/invitees/[id]/evaluation/route.js"),
    "utf8"
  );
  assert.match(route, /requireActivePanelUser/);
  assert.match(route, /special_invitee_id/);
  assert.match(route, /application_id: null/);
  assert.match(route, /DUPLICATE_EVALUATION|unique|duplicate/i);
  assert.match(route, /isSpecialInviteeEligibleForPanel/);

  const detail = readFileSync(resolve("app/api/panel/invitees/[id]/route.js"), "utf8");
  assert.match(detail, /PANEL_SAFE_INVITEE_SELECT|published_at/);
  assert.doesNotMatch(detail, /access_token_hash/);
  assert.doesNotMatch(detail, /invitation_last_error/);
});

test("migration narrowly adds special_invitee_id without inventing applications", () => {
  const path = resolve("supabase/migrations/202611160001_panel_special_invitee_evaluations.sql");
  assert.equal(existsSync(path), true);
  const sql = readFileSync(path, "utf8");
  assert.match(sql, /special_invitee_id/);
  assert.match(sql, /interview_evaluations_subject_check/);
  assert.match(sql, /ALTER COLUMN application_id DROP NOT NULL/);
  assert.match(sql, /published_at IS NOT NULL/);
  assert.match(sql, /interview_slots/);
  assert.match(sql, /cancelled/);
  assert.doesNotMatch(sql, /INSERT INTO public\.applications/i);
  assert.doesNotMatch(sql, /UPDATE public\.applications/i);
});

test("director invitee reporting surfaces panel evaluations", () => {
  const inviteesLib = readFileSync(resolve("lib/director-interview-invitees.js"), "utf8");
  assert.match(inviteesLib, /attachInviteePanelEvaluations/);
  assert.match(inviteesLib, /panel_evaluation_count/);

  const slotsRoute = readFileSync(resolve("app/api/director/interview-slots/route.js"), "utf8");
  assert.match(slotsRoute, /attachInviteePanelEvaluations/);

  const ui = readFileSync(resolve("components/director/DirectorSpecialInviteesPanel.jsx"), "utf8");
  assert.match(ui, /Panel evaluations/);
  assert.match(ui, /panel_evaluation_count/);
});

test("existing applicant evaluation page still uses application_id path", () => {
  const page = readFileSync(resolve("app/(dashboard)/panel/[id]/page.js"), "utf8");
  assert.match(page, /application_id: id/);
  assert.match(page, /interview_evaluations/);
  assert.match(page, /INTERVIEW_CRITERIA/);
});
