"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  ChevronRight,
  Loader2,
  AlertCircle,
  Search,
  Video,
  X,
} from "lucide-react";
import {
  PANEL_CANDIDATE_TYPE_LABELS,
  buildPanelListHref,
  panelEmptyStateMessage,
  parsePanelCandidateFilters,
} from "@/lib/panel-candidates";

function initialsFromName(name) {
  const cleaned = String(name || "").trim();
  if (!cleaned) return "?";
  return (
    cleaned
      .split(/\s+/)
      .map((part) => part[0])
      .join("")
      .toUpperCase()
      .slice(0, 2) || "?"
  );
}

function PanelDashboardInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const filters = useMemo(
    () =>
      parsePanelCandidateFilters({
        q: searchParams.get("q"),
        type: searchParams.get("type"),
        eval: searchParams.get("eval"),
        batch: searchParams.get("batch"),
        page: searchParams.get("page"),
      }),
    [searchParams]
  );

  const [candidates, setCandidates] = useState([]);
  const [batches, setBatches] = useState([]);
  const [counts, setCounts] = useState(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [searchDraft, setSearchDraft] = useState(filters.q || "");

  useEffect(() => {
    setSearchDraft(filters.q || "");
  }, [filters.q]);

  const replaceFilters = useCallback(
    (next) => {
      const href = buildPanelListHref({
        q: next.q ?? filters.q,
        type: next.candidateType ?? next.type ?? filters.candidateType,
        eval: next.evaluation ?? next.eval ?? filters.evaluation,
        batch: next.batchId ?? next.batch ?? filters.batchId,
        page: next.page ?? 1,
      });
      router.replace(href);
    },
    [filters, router]
  );

  useEffect(() => {
    const handle = setTimeout(() => {
      const nextQ = String(searchDraft || "").trim();
      if (nextQ === (filters.q || "")) return;
      replaceFilters({ q: nextQ, page: 1 });
    }, 250);
    return () => clearTimeout(handle);
  }, [searchDraft, filters.q, replaceFilters]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setLoadError(null);
      const params = new URLSearchParams();
      if (filters.q) params.set("q", filters.q);
      if (filters.candidateType !== "all") params.set("type", filters.candidateType);
      if (filters.evaluation !== "all") params.set("eval", filters.evaluation);
      if (filters.batchId) params.set("batch", filters.batchId);
      if (filters.page > 1) params.set("page", String(filters.page));
      params.set("page_size", "50");

      try {
        const res = await fetch(`/api/panel/candidates?${params.toString()}`);
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(json.error || "Failed to load interview candidates.");
          setCandidates([]);
          setCounts(null);
          setTotal(0);
          setLoading(false);
          return;
        }
        setCandidates(json.candidates || []);
        setBatches(json.batches || []);
        setCounts(json.counts || null);
        setTotal(Number(json.total) || 0);
        setLoading(false);
      } catch {
        if (!cancelled) {
          setLoadError("Network error while loading candidates.");
          setCandidates([]);
          setLoading(false);
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [filters.q, filters.candidateType, filters.evaluation, filters.batchId, filters.page]);

  const hasActiveFilters =
    Boolean(filters.q) ||
    filters.candidateType !== "all" ||
    filters.evaluation !== "all" ||
    Boolean(filters.batchId);

  const empty = panelEmptyStateMessage(filters, counts?.all ?? 0);
  const backHref = buildPanelListHref(filters);

  if (loading && candidates.length === 0 && !loadError) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <Loader2 size={24} className="animate-spin text-royal" />
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Interview Candidates</h1>
        <p className="mt-1 text-sm text-gray-500">
          Search and evaluate regular applicants and university special invitees scheduled for
          interview.
        </p>
      </div>

      <div className="mb-4 space-y-3 rounded-xl border border-gray-100 bg-white p-4 shadow-sm">
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder="Search by name, application ID, university, or email"
            className="w-full rounded-lg border border-gray-200 py-2.5 pl-9 pr-9 text-sm outline-none focus:border-royal"
            aria-label="Search candidates"
          />
          {searchDraft ? (
            <button
              type="button"
              onClick={() => {
                setSearchDraft("");
                replaceFilters({ q: "", page: 1 });
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:bg-gray-50 hover:text-gray-700"
              aria-label="Clear search"
            >
              <X size={14} />
            </button>
          ) : null}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-xs font-medium text-gray-500">
            Candidate type
            <select
              value={filters.candidateType}
              onChange={(e) => replaceFilters({ type: e.target.value, page: 1 })}
              className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-900"
            >
              <option value="all">All Candidates</option>
              <option value="applicant">Regular Applicants</option>
              <option value="special_invitee">University Special Invitees</option>
            </select>
          </label>

          <label className="block text-xs font-medium text-gray-500">
            Evaluation status
            <select
              value={filters.evaluation}
              onChange={(e) => replaceFilters({ eval: e.target.value, page: 1 })}
              className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-900"
            >
              <option value="all">All Evaluations</option>
              <option value="pending">Pending Evaluation</option>
              <option value="evaluated">Evaluated</option>
            </select>
          </label>

          <label className="block text-xs font-medium text-gray-500">
            Interview batch
            <select
              value={filters.batchId || ""}
              onChange={(e) => replaceFilters({ batch: e.target.value || null, page: 1 })}
              className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-900"
            >
              <option value="">All Batches</option>
              {batches.map((batch) => (
                <option key={batch.id} value={batch.id}>
                  {batch.label}
                </option>
              ))}
            </select>
          </label>

          <div className="flex items-end">
            <button
              type="button"
              disabled={!hasActiveFilters}
              onClick={() => {
                setSearchDraft("");
                router.replace("/panel");
              }}
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 disabled:opacity-40"
            >
              Clear Filters
            </button>
          </div>
        </div>

        <p className="text-xs text-gray-500">
          Showing <span className="font-semibold text-gray-800">{total}</span> of{" "}
          <span className="font-semibold text-gray-800">{counts?.all ?? 0}</span> authorized
          candidates
          {counts ? (
            <>
              {" "}
              · {counts.applicants} applicants · {counts.special_invitees} special invitees ·{" "}
              {counts.pending} pending
            </>
          ) : null}
        </p>
      </div>

      {loadError && (
        <div className="mb-6 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <AlertCircle size={20} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-semibold">Could not load candidates</p>
            <p className="mt-1">{loadError}</p>
          </div>
        </div>
      )}

      {!loadError && candidates.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-200 bg-white p-12 text-center">
          <Video size={32} className="mx-auto text-gray-300" />
          <p className="mt-3 text-sm font-medium text-gray-700">{empty.title}</p>
          <p className="mt-1 text-xs text-gray-400">{empty.detail}</p>
          {hasActiveFilters ? (
            <button
              type="button"
              onClick={() => {
                setSearchDraft("");
                router.replace("/panel");
              }}
              className="mt-4 text-sm font-medium text-royal"
            >
              Clear Filters
            </button>
          ) : null}
        </div>
      ) : !loadError ? (
        <div className="space-y-3">
          {candidates.map((row) => {
            const href = `${row.href}?from=${encodeURIComponent(backHref)}`;
            return (
              <Link
                key={`${row.candidate_type}:${row.id}`}
                href={href}
                className="group flex min-w-0 flex-col gap-3 rounded-xl border border-gray-100 bg-white p-4 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md sm:flex-row sm:items-center sm:gap-4"
              >
                <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-royal text-xs font-bold text-gold">
                  {initialsFromName(row.full_name)}
                </div>
                <div className="min-w-0 flex-1 overflow-hidden">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate font-semibold text-gray-900">{row.full_name}</p>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                        row.candidate_type === "special_invitee"
                          ? "bg-violet-50 text-violet-700"
                          : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      {row.candidate_type_label ||
                        PANEL_CANDIDATE_TYPE_LABELS[row.candidate_type] ||
                        "Candidate"}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-gray-500">
                    {[row.university, row.programme_of_study, row.email].filter(Boolean).join(" · ") ||
                      "—"}
                  </p>
                  {row.interview_batch_label ? (
                    <p className="mt-0.5 truncate text-xs text-gray-400">{row.interview_batch_label}</p>
                  ) : null}
                  {row.application_id ? (
                    <p className="mt-0.5 truncate font-mono text-[10px] text-gray-400">
                      {row.application_id}
                    </p>
                  ) : null}
                </div>
                {row.evaluated ? (
                  <span className="flex items-center gap-1 rounded-full bg-green-50 px-2.5 py-1 text-[11px] font-semibold text-green-700">
                    <CheckCircle2 size={12} />
                    Scored: {row.evaluation_score}%
                  </span>
                ) : (
                  <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700">
                    Pending
                  </span>
                )}
                <ChevronRight
                  size={16}
                  className="hidden text-gray-300 transition-colors group-hover:text-royal sm:block"
                />
              </Link>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export default function PanelDashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[400px] items-center justify-center">
          <Loader2 size={24} className="animate-spin text-royal" />
        </div>
      }
    >
      <PanelDashboardInner />
    </Suspense>
  );
}
