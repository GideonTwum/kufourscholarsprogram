/**
 * Runs the real update-status route handler against in-memory mocks.
 * No network, database or email access.
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { mapAcceptanceError } from "../lib/application-acceptance.js";
import { getDirectorStageActions } from "../lib/director-stage-actions.js";
import { canTransitionStatus } from "../lib/application-status-transition.mjs";

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "next/server": stub(
    "export const NextResponse = { json: (b, i) => Response.json(b, i) };"
  ),
  "@/lib/director-auth": stub(
    "export const requireActiveDirector = async () => globalThis.__ksp.gate;"
  ),
  "@/lib/supabase/server": stub("export const createClient = async () => globalThis.__ksp.client;"),
  "@/lib/supabase/admin": stub(
    "export const createAdminClient = () => { if (globalThis.__ksp.noAdmin) throw new Error('no key'); return globalThis.__ksp.client; };"
  ),
  "@/lib/email/notify": stub(
    "const h = () => ''; export { h as rejectionEmailHtml, h as acceptanceEmailHtml, h as interviewInviteHtml };"
  ),
  "@/lib/email/send": stub("export const sendKspEmail = (m) => globalThis.__ksp.sendEmail(m);"),
  "@/lib/audit/director-audit": stub(
    "export const recordDirectorAudit = async (e) => { globalThis.__ksp.audits.push(e); return globalThis.__ksp.auditResult; };"
  ),
};
const ROOT = pathToFileURL(`${resolve(".")}/`).href;
register(
  stub(`
    const stubs = ${JSON.stringify(STUBS)};
    export async function resolve(specifier, context, next) {
      if (stubs[specifier]) return { url: stubs[specifier], shortCircuit: true };
      if (specifier.startsWith("@/")) {
        const path = specifier.slice(2);
        return next(${JSON.stringify(ROOT)} + (/\\.m?js$/.test(path) ? path : path + ".js"), context);
      }
      return next(specifier, context);
    }
  `)
);
const { POST } = await import(
  pathToFileURL(resolve("app/api/applications/[id]/update-status/route.js")).href
);

const APP_ID = "app-1";
let s;

/** Minimal supabase-js double; filters and updates apply to the in-memory rows. */
function createClientDouble(state) {
  return {
    async rpc(name, args) {
      state.rpcs.push({ name, args });
      if (state.rpcError) return { error: state.rpcError };
      const app = state.tables.applications[0];
      if (app.status === "accepted") return { error: { code: "KSP01" } };
      if (app.status !== "interview") return { error: { code: "KSP02" } };
      app.status = "accepted";
      Object.assign(state.tables.profiles[0], { role: "scholar", class_name: args.p_class_name });
      return { error: null };
    },
    from(table) {
      const filters = [];
      let patch = null;
      let inserted = null;
      const run = () => {
        if (inserted) {
          if (state.notificationThrows) throw new Error("network down");
          state.notifications.push(inserted);
          return { data: null, error: null };
        }
        const rows = state.tables[table].filter((r) => filters.every(([k, v]) => r[k] === v));
        if (patch) {
          if (state.updateError) return { data: null, error: state.updateError };
          rows.forEach((r) => Object.assign(r, patch));
        }
        return { data: rows.map((r) => ({ ...r })), error: null };
      };
      const query = {
        select: () => query,
        eq: (k, v) => (filters.push([k, v]), query),
        update: (p) => ((patch = p), query),
        insert: (r) => ((inserted = r), query),
        single: async () => {
          const { data, error } = run();
          if (state.afterRead && table === "applications") {
            const hook = state.afterRead;
            state.afterRead = null;
            hook();
          }
          return { data: data?.[0] ?? null, error };
        },
        then: (ok, fail) => Promise.resolve().then(run).then(ok, fail),
      };
      return query;
    },
  };
}

beforeEach(() => {
  s = {
    tables: {
      applications: [{ id: APP_ID, user_id: "user-1", status: "interview", full_name: "Test Applicant" }],
      profiles: [{ id: "user-1", email: "fixture@example.test", role: "applicant", class_name: null }],
    },
    rpcs: [],
    notifications: [],
    emails: [],
    audits: [],
    auditResult: { ok: true },
    sendEmail: async (m) => {
      s.emails.push(m);
      return { ok: true };
    },
  };
  s.client = createClientDouble(s);
  s.gate = { profile: { id: "director-1" }, supabase: s.client };
  globalThis.__ksp = s;
});

async function post(body) {
  const request = new Request("http://test.local", { method: "POST", body: JSON.stringify(body) });
  const res = await POST(request, { params: Promise.resolve({ id: APP_ID }) });
  return { status: res.status, body: await res.json() };
}
const accept = () => post({ status: "accepted", class_name: " 11th Class " });

test("accepts an interviewed applicant: status, scholar role, one email, audit", async () => {
  const res = await accept();
  assert.equal(res.status, 200);
  assert.equal(res.body.email_sent, true);
  assert.equal(s.tables.applications[0].status, "accepted");
  assert.equal(s.tables.profiles[0].role, "scholar");
  assert.deepEqual(s.rpcs, [
    {
      name: "director_accept_application",
      args: {
        p_actor_id: "director-1",
        p_application_id: APP_ID,
        p_class_name: "11th Class",
        p_notes: null,
      },
    },
  ]);
  assert.equal(s.emails.length, 1);
  assert.equal(s.notifications.length, 1);
  assert.equal(s.audits.length, 1);
});

test("rejects acceptance before the interview is complete", async () => {
  s.tables.applications[0].status = "called_for_interview";
  assert.equal((await accept()).status, 409);
  assert.equal(s.rpcs.length, 0);
  assert.equal(s.emails.length, 0);
});

test("an already accepted applicant is not accepted or notified again", async () => {
  s.tables.applications[0].status = "accepted";
  assert.equal((await accept()).status, 409);
  assert.equal(s.emails.length, 0);
});

test("concurrent acceptances produce one success and one email", async () => {
  const results = await Promise.all([accept(), accept(), accept()]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal(s.emails.length, 1);
  assert.equal(s.notifications.length, 1);
  assert.equal(s.audits.length, 1);
});

test("database and scholar profile failures return safe errors without side effects", async () => {
  const cases = [
    [{ code: "23514", message: "violates check constraint secret_name" }, 500, "ACCEPTANCE_FAILED"],
    [{ code: "P0001", message: "Changing profile role is not allowed" }, 500, "ACCEPTANCE_FAILED"],
    [{ code: "KSP03", message: "raw db detail" }, 409, "PROFILE_NOT_ELIGIBLE"],
    [{ code: "PGRST202", message: "no function" }, 503, "ACCEPTANCE_UNAVAILABLE"],
    [{ code: "42501", message: "denied" }, 403, "FORBIDDEN"],
  ];
  for (const [error, status, code] of cases) {
    s.rpcError = error;
    const res = await accept();
    assert.equal(res.status, status);
    assert.equal(res.body.code, code);
    assert.ok(!res.body.error.includes(error.message));
  }
  assert.equal(s.emails.length + s.notifications.length + s.audits.length, 0);
  assert.equal(s.tables.applications[0].status, "interview");
});

test("email and notification failures still report a successful acceptance", async () => {
  s.sendEmail = async () => {
    throw new Error("resend down");
  };
  s.notificationThrows = true;
  const res = await accept();
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.email_sent, false);
});

test("audit failure is surfaced without failing the acceptance", async () => {
  s.auditResult = { ok: false, error: "audit down" };
  const res = await accept();
  assert.equal(res.status, 200);
  assert.equal(res.body.audit_logged, false);
});

test("a denied director gate stops the request before any database access", async () => {
  for (const status of [401, 403]) {
    s.gate = { error: Response.json({ error: "Forbidden" }, { status }) };
    assert.equal((await accept()).status, status);
  }
  assert.equal(s.rpcs.length, 0);
});

test("the director gate rejects inactive directors", () => {
  const src = readFileSync(resolve("lib/director-auth.js"), "utf8");
  assert.match(src, /if \(!isProfileActive\(profile\)\)[\s\S]*?ACCOUNT_DEACTIVATED/);
});

test("acceptance refuses to run without the service role client", async () => {
  s.noAdmin = true;
  assert.equal((await accept()).status, 500);
  assert.equal(s.rpcs.length, 0);
});

test("Keep Pending still works from final review", async () => {
  const res = await post({ status: "interview_review_pending" });
  assert.equal(res.status, 200);
  assert.equal(s.tables.applications[0].status, "interview_review_pending");
  assert.equal(s.emails.length, 0);
});

test("Reject Application still works and emails once", async () => {
  const res = await post({ status: "rejected", rejection_reason: "Capacity" });
  assert.equal(res.status, 200);
  assert.equal(s.tables.applications[0].status, "rejected");
  assert.equal(s.tables.applications[0].rejection_reason, "Capacity");
  assert.equal(s.emails.length, 1);
});

test("a stale rejection cannot overwrite a concurrent acceptance", async () => {
  s.afterRead = () => {
    s.tables.applications[0].status = "accepted";
  };
  const res = await post({ status: "rejected", rejection_reason: "Capacity" });
  assert.equal(res.status, 409);
  assert.equal(res.body.code, "STATUS_CONFLICT");
  assert.equal(s.tables.applications[0].status, "accepted");
  assert.equal(s.emails.length, 0);
});

test("a database failure on a non-acceptance update returns 500 and sends nothing", async () => {
  s.updateError = { code: "23514", message: "constraint" };
  assert.equal((await post({ status: "rejected" })).status, 500);
  assert.equal(s.emails.length, 0);
});

test("frontend accept action and backend transitions agree for every status", () => {
  for (const status of ["stage_2_approved", "interview_review_pending", "called_for_interview", "interview"]) {
    const offered = getDirectorStageActions(status).actions.some((a) => a.type === "accept_modal");
    assert.equal(offered, canTransitionStatus(status, "accepted"), status);
  }
});

test("unknown acceptance errors advise checking status before retrying", () => {
  assert.equal(mapAcceptanceError(undefined).httpStatus, 500);
  assert.match(mapAcceptanceError({ code: "" }).error, /check the applicant's status/);
});

test("applicant dashboard renders the accepted status", () => {
  const src = readFileSync(resolve("app/(applicant)/applicant/page.js"), "utf8");
  assert.match(src, /application\.status === "accepted"/);
});

test("migration is service_role only and leaves the protection trigger alone", () => {
  const path = resolve("supabase/migrations/202612020001_director_accept_application.sql");
  assert.ok(existsSync(path));
  const sql = readFileSync(path, "utf8").replace(/--.*$/gm, "");
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.director_accept_application[^;]*FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.director_accept_application[^;]*TO service_role;/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.accept_application[^;]*FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /FOR UPDATE/);
  assert.match(sql, /IS DISTINCT FROM 'interview'/);
  assert.doesNotMatch(sql, /SECURITY DEFINER|TRIGGER|POLICY|ROW LEVEL SECURITY|protect_profile/i);
});

test("acceptance modal uses the applicant's own class, defaulting to 11th Class", () => {
  const src = readFileSync(resolve("app/(dashboard)/director/applications/[id]/page.js"), "utf8");
  assert.match(src, /setSelectedClass\(resolveApplicationClassName\(app, DEFAULT_APPLICATION_CLASS_NAME\)\)/);
  assert.doesNotMatch(src, /Class of 20\d\d/);
  const lib = readFileSync(resolve("lib/application-class.js"), "utf8");
  assert.match(lib, /DEFAULT_APPLICATION_CLASS_NAME = "11th Class"/);
});
