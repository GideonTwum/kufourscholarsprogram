/**
 * Maps director_accept_application() database errors to safe API responses.
 * Codes are defined in supabase/migrations/202612020001_director_accept_application.sql.
 */
const ACCEPTANCE_ERRORS = {
  42501: {
    httpStatus: 403,
    code: "FORBIDDEN",
    error: "Only an active director can accept applicants.",
  },
  22023: {
    httpStatus: 400,
    code: "CLASS_REQUIRED",
    error: "class_name is required when accepting an applicant",
  },
  P0002: { httpStatus: 404, code: "NOT_FOUND", error: "Application not found" },
  KSP01: {
    httpStatus: 409,
    code: "ALREADY_ACCEPTED",
    error: "This applicant has already been accepted. Refresh the page to see the current status.",
  },
  KSP02: {
    httpStatus: 409,
    code: "INTERVIEW_NOT_COMPLETE",
    error: "The interview must be marked complete before this applicant can be accepted.",
  },
  KSP03: {
    httpStatus: 409,
    code: "PROFILE_NOT_ELIGIBLE",
    error: "This applicant's account profile is missing or cannot become a scholar. No changes were made.",
  },
  // PostgREST: function not in the schema (migration not applied yet).
  PGRST202: {
    httpStatus: 503,
    code: "ACCEPTANCE_UNAVAILABLE",
    error: "Acceptance is unavailable until a pending database update is applied. No changes were made.",
  },
};

export function mapAcceptanceError(dbError) {
  return (
    ACCEPTANCE_ERRORS[dbError?.code] || {
      httpStatus: 500,
      code: "ACCEPTANCE_FAILED",
      error:
        "The acceptance could not be confirmed. Refresh the page to check the applicant's status before trying again.",
    }
  );
}
