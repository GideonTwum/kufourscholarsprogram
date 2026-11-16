"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  GraduationCap,
  Loader2,
  User,
} from "lucide-react";
import {
  INTERVIEW_CRITERIA,
  SCORE_OPTIONS,
  computeWeightedInterviewScore,
} from "@/lib/panel-interview-evaluation";
import { PANEL_CANDIDATE_TYPE_LABELS } from "@/lib/panel-candidates";

function Section({ title, icon: Icon, children }) {
  return (
    <div className="min-w-0 rounded-xl border border-gray-100 bg-white p-6 shadow-sm">
      <h3 className="mb-4 flex min-w-0 items-center gap-2 text-sm font-bold text-gray-900">
        <Icon size={16} className="shrink-0 text-royal" />
        <span className="min-w-0 break-words">{title}</span>
      </h3>
      {children}
    </div>
  );
}

function Field({ label, value }) {
  return (
    <div className="min-w-0 py-2">
      <dt className="text-xs font-medium text-gray-500">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-gray-900">{value || "—"}</dd>
    </div>
  );
}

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

function PanelInviteeDetailInner() {
  const { id } = useParams();
  const searchParams = useSearchParams();
  const backHref = searchParams.get("from") || "/panel";

  const [invitee, setInvitee] = useState(null);
  const [evaluation, setEvaluation] = useState(null);
  const [scores, setScores] = useState({});
  const [evalNotes, setEvalNotes] = useState("");
  const [loading, setLoading] = useState(true);
  const [savingEval, setSavingEval] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [schemaReady, setSchemaReady] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(`/api/panel/invitees/${id}`);
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(json.error || "Failed to load special invitee.");
          setInvitee(null);
          setLoading(false);
          return;
        }
        setInvitee(json.invitee || null);
        setSchemaReady(json.invitee_evaluations_ready !== false);
        const evalRow = json.evaluation || null;
        setEvaluation(evalRow);
        const nextScores = {};
        INTERVIEW_CRITERIA.forEach((c) => {
          nextScores[c.key] = evalRow?.scores?.[c.key] ?? null;
        });
        setScores(nextScores);
        setEvalNotes(evalRow?.notes || "");
        setLoading(false);
      } catch {
        if (!cancelled) {
          setLoadError("Network error while loading special invitee.");
          setLoading(false);
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const weightedTotal = useMemo(() => computeWeightedInterviewScore(scores), [scores]);

  async function saveEvaluation() {
    setSavingEval(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/panel/invitees/${id}/evaluation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scores, notes: evalNotes }),
      });
      const json = await res.json();
      if (!res.ok) {
        setSaveError(json.error || "Could not save evaluation.");
        setSavingEval(false);
        return;
      }
      setEvaluation(json.evaluation);
      setSavingEval(false);
    } catch {
      setSaveError("Network error while saving evaluation.");
      setSavingEval(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <Loader2 size={24} className="animate-spin text-royal" />
      </div>
    );
  }

  if (loadError || !invitee) {
    return (
      <div className="rounded-xl border border-gray-100 bg-white p-8 text-center">
        <p className="font-medium text-gray-900">
          {loadError ? "Could not load candidate" : "Candidate not found"}
        </p>
        <p className="mt-2 text-sm text-gray-500">
          {loadError ||
            "This university special invitee is not published for panel review or you do not have access."}
        </p>
        <Link href={backHref} className="mt-4 inline-block text-sm text-royal">
          Back to Interview Candidates
        </Link>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-8">
        <Link
          href={backHref}
          className="mb-4 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-royal"
        >
          <ArrowLeft size={14} /> Back to Interview Candidates
        </Link>
        <div className="flex min-w-0 items-center gap-4">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-royal text-lg font-bold text-gold">
            {initialsFromName(invitee.full_name)}
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold text-gray-900">{invitee.full_name}</h1>
            <p className="mt-0.5 text-xs font-semibold uppercase tracking-wide text-violet-700">
              {invitee.candidate_type_label || PANEL_CANDIDATE_TYPE_LABELS.special_invitee}
            </p>
            <p className="truncate text-sm text-gray-500">
              {[invitee.university, invitee.email].filter(Boolean).join(" · ")}
            </p>
          </div>
        </div>
      </div>

      {!schemaReady ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Special invitee scoring requires the pending panel evaluation migration before scores can
          be saved.
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Candidate details" icon={User}>
          <dl className="divide-y divide-gray-50">
            <Field label="Full name" value={invitee.full_name} />
            <Field label="University / institution" value={invitee.university} />
            <Field label="Programme" value={invitee.programme_of_study} />
            <Field label="Nationality" value={invitee.nationality} />
            <Field label="Email" value={invitee.email} />
            <Field
              label="Candidate type"
              value={PANEL_CANDIDATE_TYPE_LABELS.special_invitee}
            />
          </dl>
        </Section>

        <Section title="Interview schedule" icon={GraduationCap}>
          <dl className="divide-y divide-gray-50">
            <Field label="Interview batch" value={invitee.interview_batch_label} />
            <Field
              label="Format"
              value={
                invitee.interview_format === "virtual" ? "Virtual" : "In person"
              }
            />
            <Field label="Location" value={invitee.interview_location} />
          </dl>
          <p className="mt-3 text-xs text-gray-500">
            University special invitees do not have application documents. Score from the interview
            only — do not invent missing academic data.
          </p>
        </Section>
      </div>

      <div className="mt-6">
        <Section title="Interview scoring" icon={ClipboardList}>
          {evaluation?.total_weighted_score != null ? (
            <div className="mb-4 flex items-center gap-2 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">
              <CheckCircle2 size={16} />
              Saved score: {evaluation.total_weighted_score}%
            </div>
          ) : null}

          <div className="space-y-4">
            {INTERVIEW_CRITERIA.map((c) => (
              <div
                key={c.key}
                className="flex flex-col gap-2 border-b border-gray-50 pb-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-900">{c.label}</p>
                  <p className="text-xs text-gray-400">Weight {c.weight}%</p>
                </div>
                <select
                  value={scores[c.key] ?? ""}
                  onChange={(e) =>
                    setScores((prev) => ({
                      ...prev,
                      [c.key]: e.target.value === "" ? null : Number(e.target.value),
                    }))
                  }
                  className="rounded-lg border border-gray-200 px-3 py-2 text-sm"
                >
                  <option value="">Select</option>
                  {SCORE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          <div className="mt-4">
            <label className="text-xs font-medium text-gray-500">Notes</label>
            <textarea
              value={evalNotes}
              onChange={(e) => setEvalNotes(e.target.value)}
              rows={4}
              className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
              placeholder="Optional notes for directors"
            />
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-semibold text-gray-900">
              Weighted total: {weightedTotal.toFixed(2)}%
            </p>
            <button
              type="button"
              disabled={savingEval || !schemaReady}
              onClick={saveEvaluation}
              className="rounded-lg bg-royal px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {savingEval ? "Saving…" : evaluation?.id ? "Update Evaluation" : "Save Evaluation"}
            </button>
          </div>
          {saveError ? <p className="mt-2 text-sm text-red-700">{saveError}</p> : null}
        </Section>
      </div>
    </div>
  );
}

export default function PanelInviteeDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[400px] items-center justify-center">
          <Loader2 size={24} className="animate-spin text-royal" />
        </div>
      }
    >
      <PanelInviteeDetailInner />
    </Suspense>
  );
}
