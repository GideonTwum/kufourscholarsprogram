"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Mail,
  Loader2,
  Send,
  Eye,
  Users,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Search,
  X,
  Paperclip,
} from "lucide-react";
import {
  COMMUNICATION_AUDIENCES,
  COMMUNICATION_AUDIENCE_LABELS,
  COMMUNICATION_AUDIENCE_HINTS,
  COMMUNICATION_APPLICANT_SEARCH_MIN_CHARS,
  COMMUNICATION_TEMPLATES,
  getCommunicationTemplate,
  buildPersonalizedEmail,
} from "@/lib/director-communications";
import DirectorCommunicationCustomRecipients from "@/components/director/DirectorCommunicationCustomRecipients";
import {
  DIRECTOR_COMM_ATTACHMENT_MAX_BYTES,
  DIRECTOR_COMM_ATTACHMENT_MAX_COUNT,
  DIRECTOR_COMM_ATTACHMENT_MAX_TOTAL_BYTES,
  DIRECTOR_COMM_VIDEO_EXTENSIONS,
  fileExtensionFromName,
  formatAttachmentBytes,
  sanitizeAttachmentFilename,
  validateDirectorCommunicationAttachment,
  validateDirectorCommunicationAttachments,
} from "@/lib/director-communication-attachments";

const BULK_AUDIENCES = COMMUNICATION_AUDIENCES.filter((a) => a !== "individual");

function statusBadgeClass(status) {
  if (status === "completed") return "bg-green-50 text-green-700";
  if (status === "partial_failure") return "bg-amber-50 text-amber-800";
  if (status === "failed") return "bg-red-50 text-red-700";
  if (status === "processing" || status === "queued") return "bg-blue-50 text-blue-700";
  return "bg-gray-100 text-gray-600";
}

function formatApplicationStatus(status) {
  if (!status) return "";
  return String(status).replace(/_/g, " ");
}

function formatCampaignStatus(status) {
  if (status === "completed") return "Sent";
  if (status === "partial_failure") return "Sent with issues";
  if (status === "failed") return "Failed";
  if (status === "processing" || status === "queued") return "Sending";
  if (status === "draft") return "Draft";
  return status ? String(status).replace(/_/g, " ") : "";
}

export default function CommunicationsClient() {
  const searchParams = useSearchParams();
  const applicantId = searchParams.get("applicant") || "";

  const [tab, setTab] = useState("compose");
  const [audience, setAudience] = useState(applicantId ? "individual" : "all_submitted");
  const [applicationId, setApplicationId] = useState(applicantId);
  const [selectedApplicant, setSelectedApplicant] = useState(null);
  const [applicantQuery, setApplicantQuery] = useState("");
  const [applicantResults, setApplicantResults] = useState([]);
  const [applicantSearchLoading, setApplicantSearchLoading] = useState(false);
  const [applicantSearchMessage, setApplicantSearchMessage] = useState(
    "Type a name or email to search."
  );
  const [applicantLookupLoading, setApplicantLookupLoading] = useState(false);
  const [templateId, setTemplateId] = useState("application_update");
  const [subject, setSubject] = useState(COMMUNICATION_TEMPLATES[0].subject);
  const [body, setBody] = useState(COMMUNICATION_TEMPLATES[0].body);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [lastSendOutcome, setLastSendOutcome] = useState(null);
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [emailPreviewOpen, setEmailPreviewOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [sendProgress, setSendProgress] = useState(null);
  const [resumingId, setResumingId] = useState("");
  const [attachments, setAttachments] = useState([]);
  const [attachmentError, setAttachmentError] = useState("");
  const [selectionKeys, setSelectionKeys] = useState([]);
  const [selectionFingerprint, setSelectionFingerprint] = useState("");

  useEffect(() => {
    if (applicantId) {
      setAudience("individual");
      setApplicationId(applicantId);
      setTab("compose");
    }
  }, [applicantId]);

  // Prefill selected applicant from detail-page deep link (application_id in URL only)
  useEffect(() => {
    if (!applicantId) return;
    let cancelled = false;
    async function loadApplicant() {
      setApplicantLookupLoading(true);
      try {
        const res = await fetch(
          `/api/director/communications/applicants?application_id=${encodeURIComponent(applicantId)}`
        );
        const data = await res.json();
        if (cancelled) return;
        if (res.ok && data.applicant) {
          setSelectedApplicant(data.applicant);
          setApplicationId(data.applicant.application_id);
          setApplicantQuery("");
          setApplicantResults([]);
        } else {
          setError(data.error || "Could not load the selected applicant.");
        }
      } catch {
        if (!cancelled) setError("Could not load the selected applicant.");
      } finally {
        if (!cancelled) setApplicantLookupLoading(false);
      }
    }
    loadApplicant();
    return () => {
      cancelled = true;
    };
  }, [applicantId]);

  // Debounced applicant search
  useEffect(() => {
    if (audience !== "individual" || selectedApplicant) return;
    const q = applicantQuery.trim();
    if (q.length < COMMUNICATION_APPLICANT_SEARCH_MIN_CHARS) {
      setApplicantResults([]);
      setApplicantSearchMessage(
        q.length === 0
          ? "Type a name or email to search."
          : `Type at least ${COMMUNICATION_APPLICANT_SEARCH_MIN_CHARS} characters to search.`
      );
      setApplicantSearchLoading(false);
      return;
    }

    const handle = setTimeout(async () => {
      setApplicantSearchLoading(true);
      setApplicantSearchMessage("Searching...");
      try {
        const res = await fetch(
          `/api/director/communications/applicants?q=${encodeURIComponent(q)}`
        );
        const data = await res.json();
        if (!res.ok) {
          setApplicantResults([]);
          setApplicantSearchMessage(data.error || "Search failed.");
        } else {
          setApplicantResults(data.applicants || []);
          setApplicantSearchMessage(
            data.message ||
              ((data.applicants || []).length === 0
                ? "No submitted applicants found."
                : "")
          );
        }
      } catch {
        setApplicantResults([]);
        setApplicantSearchMessage("Search failed.");
      } finally {
        setApplicantSearchLoading(false);
      }
    }, 300);

    return () => clearTimeout(handle);
  }, [applicantQuery, audience, selectedApplicant]);

  function selectApplicant(applicant) {
    setSelectedApplicant(applicant);
    setApplicationId(applicant.application_id);
    setApplicantQuery("");
    setApplicantResults([]);
    setPreview(null);
  }

  function clearSelectedApplicant() {
    setSelectedApplicant(null);
    setApplicationId("");
    setApplicantQuery("");
    setApplicantResults([]);
    setPreview(null);
    setApplicantSearchMessage("Type a name or email to search.");
  }
  function applyTemplate(id) {
    setTemplateId(id);
    const t = getCommunicationTemplate(id);
    if (!t) return;
    if (t.subject) setSubject(t.subject);
    setBody(t.body);
  }

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setError("");
    try {
      const res = await fetch("/api/director/communications");
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not load history.");
        setHistory([]);
      } else {
        setHistory(data.communications || []);
      }
    } catch {
      setError("Could not load history.");
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === "history") loadHistory();
  }, [tab, loadHistory]);

  async function continueSending(communicationId) {
    let done = false;
    let last = null;
    while (!done) {
      const res = await fetch(`/api/director/communications/${communicationId}/continue`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Continue send failed.");
      }
      last = data;
      setSendProgress(data);
      done = Boolean(data.done);
      if (!done) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    return last;
  }

  async function resumeCampaign(communicationId) {
    setResumingId(communicationId);
    setError("");
    setSuccess("");
    setLastSendOutcome(null);
    setSendProgress(null);
    try {
      const finalResult = await continueSending(communicationId);
      const successful = finalResult.successful_count ?? 0;
      const failed = finalResult.failed_count ?? 0;
      const total = successful + failed;
      setLastSendOutcome({
        kind: "bulk",
        successful,
        failed,
        total,
        name: null,
      });
      if (failed > 0 && successful > 0) {
        setSuccess(`Sending completed with some issues: ${successful} sent successfully · ${failed} could not be sent`);
      } else if (failed > 0 && successful === 0) {
        setSuccess(`Sending failed: ${failed} could not be sent`);
      } else {
        setSuccess(`Emails sent: ${successful} applicant${successful === 1 ? "" : "s"} processed.`);
      }
      loadHistory();
    } catch (e) {
      setError(
        e.message ||
          "Sending was interrupted. Refresh Email History and click Continue Sending — applicants who already received the email will not be emailed again."
      );
      loadHistory();
    } finally {
      setResumingId("");
      setSendProgress(null);
    }
  }

  async function previewRecipients() {
    setPreviewLoading(true);
    setError("");
    setSuccess("");
    setLastSendOutcome(null);
    setPreview(null);
    setSelectionFingerprint("");
    if (audience === "individual" && !applicationId) {
      setError("Select an applicant before previewing.");
      setPreviewLoading(false);
      return;
    }
    if (audience === "custom_selection" && selectionKeys.length === 0) {
      setError("Select at least one recipient before previewing.");
      setPreviewLoading(false);
      return;
    }
    try {
      const res = await fetch("/api/director/communications/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audience,
          application_id: audience === "individual" ? applicationId : undefined,
          selection_keys: audience === "custom_selection" ? selectionKeys : undefined,
          subject,
          body,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Preview failed.");
      } else {
        setPreview(data);
        if (audience === "custom_selection") {
          if (Array.isArray(data.selection_keys)) setSelectionKeys(data.selection_keys);
          setSelectionFingerprint(data.selection_fingerprint || "");
        }
      }
    } catch {
      setError("Preview failed.");
    } finally {
      setPreviewLoading(false);
    }
  }

  const sampleEmail = useMemo(() => {
    const name =
      selectedApplicant?.full_name || preview?.preview?.[0]?.full_name || "Ama Mensah";
    return buildPersonalizedEmail({ subject, body, fullName: name });
  }, [subject, body, preview, selectedApplicant]);

  const isIndividualConfirm =
    audience === "individual" && (preview?.recipient_count === 1 || Boolean(selectedApplicant));
  const isCustomSelectionConfirm = audience === "custom_selection";

  const attachmentTotalBytes = useMemo(
    () => attachments.reduce((sum, row) => sum + (row.file?.size || 0), 0),
    [attachments]
  );

  function addAttachments(fileList) {
    setAttachmentError("");
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    const next = [...attachments];
    for (const file of incoming) {
      const checked = validateDirectorCommunicationAttachment(file);
      if (!checked.ok) {
        setAttachmentError(checked.error);
        continue;
      }
      if (next.some((row) => row.file.name === file.name && row.file.size === file.size)) {
        continue;
      }
      next.push({
        id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        filename: checked.filename,
        label: checked.label,
        contentType: checked.contentType,
      });
    }
    const validated = validateDirectorCommunicationAttachments(next.map((row) => ({ file: row.file })));
    if (!validated.ok) {
      setAttachmentError(validated.error);
      return;
    }
    setAttachments(next.slice(0, DIRECTOR_COMM_ATTACHMENT_MAX_COUNT));
  }

  function removeAttachment(id) {
    setAttachmentError("");
    setAttachments((current) => current.filter((row) => row.id !== id));
  }

  async function confirmAndSend() {
    if (sending) return;
    if (attachments.length > 0) {
      const validated = validateDirectorCommunicationAttachments(
        attachments.map((row) => ({ file: row.file }))
      );
      if (!validated.ok) {
        setError(validated.error);
        setAttachmentError(validated.error);
        return;
      }
    }
    setSending(true);
    setError("");
    setSuccess("");
    setLastSendOutcome(null);
    setSendProgress(null);
    const key = idempotencyKey || `comm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setIdempotencyKey(key);
    const individualName = selectedApplicant?.full_name || null;
    try {
      let res;
      if (attachments.length > 0) {
        const formData = new FormData();
        formData.set("audience", audience);
        if (audience === "individual" && applicationId) {
          formData.set("application_id", applicationId);
        }
        if (audience === "custom_selection") {
          formData.set("selection_keys", JSON.stringify(selectionKeys));
          formData.set("selection_fingerprint", selectionFingerprint || "");
        }
        formData.set("subject", subject);
        formData.set("body", body);
        formData.set("confirm", "true");
        formData.set("idempotency_key", key);
        for (const row of attachments) {
          formData.append("attachments", row.file, row.filename || row.file.name);
        }
        res = await fetch("/api/director/communications", {
          method: "POST",
          body: formData,
        });
      } else {
        res = await fetch("/api/director/communications", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            audience,
            application_id: audience === "individual" ? applicationId : undefined,
            selection_keys: audience === "custom_selection" ? selectionKeys : undefined,
            selection_fingerprint:
              audience === "custom_selection" ? selectionFingerprint || undefined : undefined,
            subject,
            body,
            confirm: true,
            idempotency_key: key,
          }),
        });
      }
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Send failed.");
        setConfirmOpen(false);
        return;
      }

      setSendProgress(data);
      let finalResult = data;
      if (!data.done && data.communication_id) {
        finalResult = await continueSending(data.communication_id);
      }

      setConfirmOpen(false);
      setIdempotencyKey("");
      setAttachments([]);
      setAttachmentError("");
      const successful = finalResult.successful_count ?? 0;
      const failed = finalResult.failed_count ?? 0;
      const total = Math.max(successful + failed, preview?.recipient_count || 0);

      if (audience === "individual" && successful >= 1 && failed === 0) {
        setLastSendOutcome({
          kind: "individual",
          successful,
          failed: 0,
          total: 1,
          name: individualName,
        });
        setSuccess(
          individualName
            ? `Email sent successfully. Your email was sent to ${individualName}.`
            : "Email sent successfully."
        );
        setTab("compose");
      } else {
        setLastSendOutcome({
          kind: "bulk",
          successful,
          failed,
          total,
          name: null,
        });
        if (failed > 0 && successful > 0) {
          setSuccess(
            `Sending completed with some issues: ${successful} sent successfully · ${failed} could not be sent`
          );
        } else if (failed > 0 && successful === 0) {
          setSuccess(`Sending failed: ${failed} could not be sent`);
        } else {
          setSuccess(
            `Emails sent: ${successful} applicant${successful === 1 ? "" : "s"} were processed.`
          );
        }
        setTab("history");
        loadHistory();
      }
    } catch (e) {
      setError(e.message || "Send failed.");
    } finally {
      setSending(false);
      setSendProgress(null);
    }
  }

  function openConfirm() {
    setError("");
    if (audience === "individual" && !applicationId) {
      setError("Select an applicant before sending.");
      return;
    }
    if (audience === "custom_selection" && selectionKeys.length === 0) {
      setError("Select at least one recipient before sending.");
      return;
    }
    if (audience === "custom_selection" && !selectionFingerprint) {
      setError("Preview recipients again before sending so the exact selection can be confirmed.");
      return;
    }
    if (!preview || preview.recipient_count < 1) {
      setError("Preview recipients first and ensure at least one valid email exists.");
      return;
    }
    if (!subject.trim() || !body.trim()) {
      setError("Subject and message are required.");
      return;
    }
    setConfirmOpen(true);
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6">
        <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900">
          <Mail className="text-royal" size={28} />
          Email
        </h1>
        <p className="mt-1 text-sm text-gray-600">
          Send updates and messages to applicants.
        </p>
      </div>

      <div className="mb-6 flex flex-wrap gap-2">
        {[
          { key: "compose", label: "Compose" },
          { key: "templates", label: "Templates" },
          { key: "history", label: "Email History" },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`rounded-lg px-4 py-2 text-sm font-medium ${
              tab === t.key ? "bg-royal text-white" : "bg-white text-gray-700 shadow-sm hover:bg-gray-50"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error ? (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      {success || lastSendOutcome ? (
        <div className="mb-4 rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-900">
          <div className="flex items-start gap-2">
            <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-green-700" />
            <div className="min-w-0">
              {lastSendOutcome?.kind === "individual" ? (
                <>
                  <p className="font-semibold">Email sent successfully</p>
                  <p className="mt-1">
                    Your email was sent to {lastSendOutcome.name || "the selected applicant"}.
                  </p>
                </>
              ) : lastSendOutcome?.kind === "bulk" && lastSendOutcome.failed > 0 && lastSendOutcome.successful === 0 ? (
                <>
                  <p className="font-semibold">Sending failed</p>
                  <p className="mt-1">{lastSendOutcome.failed} could not be sent</p>
                </>
              ) : lastSendOutcome?.kind === "bulk" && lastSendOutcome.failed > 0 ? (
                <>
                  <p className="font-semibold">Sending completed with some issues</p>
                  <p className="mt-1">
                    {lastSendOutcome.successful} sent successfully · {lastSendOutcome.failed} could not
                    be sent
                  </p>
                </>
              ) : lastSendOutcome?.kind === "bulk" ? (
                <>
                  <p className="font-semibold">Emails sent</p>
                  <p className="mt-1">
                    {lastSendOutcome.successful} applicant
                    {lastSendOutcome.successful === 1 ? " was" : "s were"} processed.
                  </p>
                </>
              ) : (
                <p>{success}</p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSuccess("");
                    setLastSendOutcome(null);
                    setTab("compose");
                  }}
                  className="rounded-lg bg-royal px-3 py-1.5 text-xs font-medium text-white hover:bg-royal/90"
                >
                  Send Another Email
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSuccess("");
                    setLastSendOutcome(null);
                    setTab("history");
                    loadHistory();
                  }}
                  className="rounded-lg border border-green-300 bg-white px-3 py-1.5 text-xs font-medium text-green-900 hover:bg-green-50"
                >
                  View History
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {tab === "templates" ? (
        <div className="space-y-3">
          {COMMUNICATION_TEMPLATES.map((t) => (
            <div key={t.id} className="rounded-xl bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold text-gray-900">{t.label}</h2>
                <button
                  type="button"
                  onClick={() => {
                    applyTemplate(t.id);
                    setTab("compose");
                  }}
                  className="rounded-lg bg-royal px-3 py-1.5 text-xs font-medium text-white hover:bg-royal/90"
                >
                  Use template
                </button>
              </div>
              {t.subject ? <p className="mt-1 text-xs text-gray-500">Subject: {t.subject}</p> : null}
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-xs text-gray-700">
                {t.body}
              </pre>
            </div>
          ))}
        </div>
      ) : null}

      {tab === "history" ? (
        <div className="rounded-xl bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-semibold text-gray-900">Email History</h2>
            <button
              type="button"
              onClick={loadHistory}
              className="inline-flex items-center gap-1 text-sm text-royal hover:text-gold"
            >
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
          {historyLoading ? (
            <div className="flex justify-center py-10">
              <Loader2 className="animate-spin text-royal" />
            </div>
          ) : history.length === 0 ? (
            <p className="py-8 text-center text-sm text-gray-500">No emails sent yet.</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {history.map((row) => {
                const canResume = row.status === "processing" || row.status === "queued";
                const total = row.recipient_count || 0;
                return (
                  <li key={row.id} className="py-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-gray-900">{row.subject}</p>
                        <p className="text-xs text-gray-500">
                          {row.audience_label} · {total} recipient{total === 1 ? "" : "s"}
                          {total > 0
                            ? ` · ${row.successful_count ?? 0} sent${
                                (row.failed_count || 0) > 0
                                  ? ` · ${row.failed_count} could not be sent`
                                  : ""
                              }`
                            : ""}
                        </p>
                        <p className="text-xs text-gray-400">
                          {row.created_by_name_snapshot || "Director"} ·{" "}
                          {row.created_at ? new Date(row.created_at).toLocaleString() : ""}
                        </p>
                        {canResume ? (
                          <p className="mt-1 text-xs text-blue-700">
                            This email was interrupted before all recipients were processed.
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-2">
                        <span
                          className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusBadgeClass(row.status)}`}
                        >
                          {formatCampaignStatus(row.status)}
                        </span>
                        {canResume ? (
                          <button
                            type="button"
                            disabled={Boolean(resumingId)}
                            onClick={() => resumeCampaign(row.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-royal px-3 py-1.5 text-xs font-medium text-white hover:bg-royal/90 disabled:opacity-50"
                          >
                            {resumingId === row.id ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <RefreshCw size={12} />
                            )}
                            Continue Sending
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {resumingId === row.id && sendProgress ? (
                      <p className="mt-2 text-sm text-blue-700">
                        Sending emails...{" "}
                        {(sendProgress.successful_count ?? 0) + (sendProgress.failed_count ?? 0)} of{" "}
                        {total || "?"} sent
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      {tab === "compose" ? (
        <div className="space-y-4">
          <div className="rounded-xl bg-white p-5 shadow-sm">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="audience">
                  Who are you emailing?
                </label>
                <select
                  id="audience"
                  value={audience}
                  onChange={(e) => {
                    const next = e.target.value;
                    setAudience(next);
                    setPreview(null);
                    setSelectionFingerprint("");
                    if (next !== "individual") {
                      setSelectedApplicant(null);
                      setApplicationId("");
                      setApplicantQuery("");
                      setApplicantResults([]);
                    }
                    if (next !== "custom_selection") {
                      setSelectionKeys([]);
                    }
                  }}
                  className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                >
                  {(applicantId ? COMMUNICATION_AUDIENCES : BULK_AUDIENCES).map((key) => (
                    <option key={key} value={key}>
                      {COMMUNICATION_AUDIENCE_LABELS[key]}
                    </option>
                  ))}
                  {!applicantId ? (
                    <option value="individual">{COMMUNICATION_AUDIENCE_LABELS.individual}</option>
                  ) : null}
                </select>
                {COMMUNICATION_AUDIENCE_HINTS[audience] ? (
                  <p className="mt-1 text-xs text-amber-800">{COMMUNICATION_AUDIENCE_HINTS[audience]}</p>
                ) : null}
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="template">
                  What do you want to send?
                </label>
                <select
                  id="template"
                  value={templateId}
                  onChange={(e) => applyTemplate(e.target.value)}
                  className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                >
                  {COMMUNICATION_TEMPLATES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {audience === "custom_selection" ? (
              <DirectorCommunicationCustomRecipients
                selectionKeys={selectionKeys}
                setSelectionKeys={(next) => {
                  setSelectionKeys((prev) =>
                    typeof next === "function" ? next(prev) : next
                  );
                  setPreview(null);
                  setSelectionFingerprint("");
                }}
                disabled={sending}
              />
            ) : null}

            {audience === "individual" ? (
              <div className="mt-4">
                <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="applicant-search">
                  Recipient
                </label>
                {applicantLookupLoading ? (
                  <div className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-3 text-sm text-gray-600">
                    <Loader2 size={16} className="animate-spin text-royal" />
                    Loading applicant…
                  </div>
                ) : selectedApplicant ? (
                  <div className="rounded-lg border border-royal/20 bg-royal/5 p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-gray-900">
                          {selectedApplicant.full_name}
                        </p>
                        <p className="truncate text-sm text-gray-600">
                          {selectedApplicant.email || "No email on file"}
                          {selectedApplicant.university
                            ? ` · ${selectedApplicant.university}`
                            : ""}
                        </p>
                        {selectedApplicant.status ? (
                          <span className="mt-2 inline-block rounded-full bg-white px-2 py-0.5 text-xs font-medium capitalize text-gray-700 ring-1 ring-gray-200">
                            {formatApplicationStatus(selectedApplicant.status)}
                          </span>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={clearSelectedApplicant}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                      >
                        <X size={12} />
                        Change
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="relative">
                    <div className="relative">
                      <Search
                        size={16}
                        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                      />
                      <input
                        id="applicant-search"
                        type="search"
                        autoComplete="off"
                        value={applicantQuery}
                        onChange={(e) => {
                          setApplicantQuery(e.target.value);
                          setPreview(null);
                        }}
                        className="w-full rounded-lg border border-gray-200 py-2 pl-9 pr-3 text-sm"
                        placeholder="Search applicant by name or email..."
                      />
                    </div>
                    <p className="mt-1 text-xs text-gray-500">
                      Search for a submitted applicant by name or email.
                    </p>
                    {(applicantSearchLoading ||
                      applicantQuery.trim().length > 0 ||
                      applicantResults.length > 0) && (
                      <div className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-gray-200 bg-white shadow-lg">
                        {applicantSearchLoading ? (
                          <div className="flex items-center gap-2 px-3 py-3 text-sm text-gray-500">
                            <Loader2 size={14} className="animate-spin" />
                            Searching...
                          </div>
                        ) : applicantResults.length === 0 ? (
                          <p className="px-3 py-3 text-sm text-gray-500">{applicantSearchMessage}</p>
                        ) : (
                          <ul className="divide-y divide-gray-50 py-1">
                            {applicantResults.map((row) => (
                              <li key={row.application_id}>
                                <button
                                  type="button"
                                  onClick={() => selectApplicant(row)}
                                  className="flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left hover:bg-royal/5"
                                >
                                  <span className="font-medium text-gray-900">{row.full_name}</span>
                                  <span className="truncate text-xs text-gray-600">
                                    {row.email || "No email"}
                                    {row.university ? ` · ${row.university}` : ""}
                                  </span>
                                  {row.status ? (
                                    <span className="mt-0.5 text-[11px] capitalize text-gray-500">
                                      {formatApplicationStatus(row.status)}
                                    </span>
                                  ) : null}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : null}

            <div className="mt-4">
              <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="subject">
                Subject
              </label>
              <input
                id="subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                maxLength={200}
              />
            </div>

            <div className="mt-4">
              <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="body">
                Message
              </label>
              <textarea
                id="body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={12}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                maxLength={12000}
              />
              <p className="mt-1 text-xs text-gray-500">
                You can personalize with {"{{first_name}}"} or {"{{full_name}}"}. Each applicant
                receives a separate, private email.
              </p>
            </div>

            <div className="mt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-sm font-medium text-gray-700" htmlFor="comm-attachments">
                  Attach Files
                </label>
                <p className="text-xs text-gray-500">
                  Up to {DIRECTOR_COMM_ATTACHMENT_MAX_COUNT} files ·{" "}
                  {formatAttachmentBytes(DIRECTOR_COMM_ATTACHMENT_MAX_BYTES)} each ·{" "}
                  {formatAttachmentBytes(DIRECTOR_COMM_ATTACHMENT_MAX_TOTAL_BYTES)} total
                </p>
              </div>
              <input
                id="comm-attachments"
                type="file"
                multiple
                className="mt-2 block w-full text-sm text-gray-600 file:mr-3 file:rounded-lg file:border-0 file:bg-royal/10 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-royal hover:file:bg-royal/15"
                accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.jpg,.jpeg,.png,.webp,.txt,application/pdf,image/*"
                disabled={sending}
                onChange={(event) => {
                  addAttachments(event.target.files);
                  event.target.value = "";
                }}
              />
              <p className="mt-1 text-xs text-gray-500">
                PDF, Word, Excel, PowerPoint, images, and text are supported. Video files (
                {DIRECTOR_COMM_VIDEO_EXTENSIONS.map((ext) => `.${ext}`).join(", ")}) should be shared
                with a secure link in the message instead of as attachments.
              </p>
              {attachmentError ? (
                <p className="mt-2 text-sm text-red-700" role="alert">
                  {attachmentError}
                </p>
              ) : null}
              {attachments.length > 0 ? (
                <ul className="mt-3 space-y-2">
                  {attachments.map((row) => (
                    <li
                      key={row.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-gray-900">
                          <Paperclip size={14} className="mr-1 inline" />
                          {row.filename || sanitizeAttachmentFilename(row.file.name)}
                        </p>
                        <p className="text-xs text-gray-500">
                          {row.label || fileExtensionFromName(row.file.name).toUpperCase()} ·{" "}
                          {formatAttachmentBytes(row.file.size)}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => removeAttachment(row.id)}
                        className="shrink-0 rounded-md p-1 text-gray-400 hover:bg-white hover:text-gray-700"
                        aria-label={`Remove ${row.filename || row.file.name}`}
                      >
                        <X size={16} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {attachments.length > 0 ? (
                <p className="mt-2 text-xs font-medium text-gray-600">
                  Total attachment size: {formatAttachmentBytes(attachmentTotalBytes)}
                </p>
              ) : null}
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={previewRecipients}
                disabled={previewLoading}
                className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                {previewLoading ? <Loader2 size={16} className="animate-spin" /> : <Users size={16} />}
                Preview Recipients
              </button>
              <button
                type="button"
                onClick={() => setEmailPreviewOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                <Eye size={16} />
                Preview Email
              </button>
              <button
                type="button"
                onClick={openConfirm}
                disabled={sending}
                className="inline-flex items-center gap-2 rounded-lg bg-royal px-4 py-2 text-sm font-medium text-white hover:bg-royal/90 disabled:opacity-50"
              >
                <Send size={16} />
                Send Email
              </button>
            </div>
          </div>

          {preview ? (
            <div className="rounded-xl bg-white p-5 shadow-sm">
              <h2 className="font-semibold text-gray-900">Preview Recipients</h2>
              <p className="mt-1 text-sm text-gray-700">{preview.message}</p>
              {preview.exclusion_message ? (
                <p className="mt-1 text-sm text-amber-700">{preview.exclusion_message}</p>
              ) : null}
              <div className="mt-3 overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead className="border-b text-xs uppercase text-gray-500">
                    <tr>
                      <th className="py-2 pr-3">Name</th>
                      <th className="py-2 pr-3">Institution</th>
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2 pr-3">Status / Batch</th>
                      <th className="py-2">Email</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(preview.preview || []).map((r) => (
                      <tr
                        key={r.invitee_id || r.application_id || r.email}
                        className="border-b border-gray-50"
                      >
                        <td className="py-2 pr-3">{r.full_name}</td>
                        <td className="py-2 pr-3 text-gray-600">{r.university || "—"}</td>
                        <td className="py-2 pr-3 text-gray-600">
                          {r.source_label || (r.source_kind === "invitee" ? "University Invitee" : "Applicant")}
                        </td>
                        <td className="py-2 pr-3 text-gray-600">
                          {r.assigned_batch_label ||
                            (r.status ? String(r.status).replace(/_/g, " ") : "—")}
                        </td>
                        <td className="py-2 text-gray-600">{r.email}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.has_more ? (
                <p className="mt-2 text-xs text-gray-500">
                  Showing first {preview.preview_limit} of {preview.recipient_count}. All matching
                  recipients will be included when you send.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {emailPreviewOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center">
          <div className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-xl bg-white p-5 shadow-xl">
            <h3 className="text-lg font-semibold text-gray-900">Email preview</h3>
            <p className="mt-1 text-xs text-gray-500">Sample personalization for one applicant.</p>
            <p className="mt-3 text-sm">
              <span className="font-medium">Subject:</span> {sampleEmail.subject}
            </p>
            <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-sm text-gray-800">
              {sampleEmail.text}
            </pre>
            {attachments.length > 0 ? (
              <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm">
                <p className="font-medium text-gray-800">Attachments ({attachments.length})</p>
                <ul className="mt-1 space-y-1 text-gray-600">
                  {attachments.map((row) => (
                    <li key={row.id}>
                      {row.filename || row.file.name} · {formatAttachmentBytes(row.file.size)}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="mt-3 text-xs text-gray-500">No attachments.</p>
            )}
            <button
              type="button"
              onClick={() => setEmailPreviewOpen(false)}
              className="mt-4 rounded-lg border border-gray-200 px-4 py-2 text-sm"
            >
              Close
            </button>
          </div>
        </div>
      ) : null}

      {confirmOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center">
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
            {isIndividualConfirm ? (
              <>
                <h3 className="text-lg font-semibold text-gray-900">Send this email?</h3>
                <p className="mt-3 text-sm text-gray-600">You&apos;re about to send an email to:</p>
                <div className="mt-2 rounded-lg bg-gray-50 p-3 text-sm">
                  <p className="font-semibold text-gray-900">
                    {selectedApplicant?.full_name ||
                      preview?.preview?.[0]?.full_name ||
                      "Selected applicant"}
                  </p>
                  <p className="mt-0.5 text-gray-600">
                    {selectedApplicant?.email || preview?.preview?.[0]?.email || ""}
                  </p>
                  {(selectedApplicant?.university || preview?.preview?.[0]?.university) ? (
                    <p className="mt-0.5 text-gray-500">
                      {selectedApplicant?.university || preview?.preview?.[0]?.university}
                    </p>
                  ) : null}
                </div>
                <div className="mt-4 text-sm">
                  <p className="text-gray-500">Subject</p>
                  <p className="font-medium break-words text-gray-900">{subject}</p>
                </div>
                <div className="mt-3 text-sm">
                  <p className="text-gray-500">Attachments</p>
                  {attachments.length > 0 && (
                    <ul className="mt-1 space-y-1 text-gray-800">
                      {attachments.map((row) => (
                        <li key={row.id}>
                          {row.filename || row.file.name} · {formatAttachmentBytes(row.file.size)}
                        </li>
                      ))}
                    </ul>
                  )}
                  {attachments.length === 0 && (
                    <p className="font-medium text-gray-900">None</p>
                  )}
                </div>
                {sending && sendProgress && !sendProgress.done ? (
                  <p className="mt-3 text-sm text-blue-700">Sending email...</p>
                ) : null}
                <div className="mt-5 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => setConfirmOpen(false)}
                    className="rounded-lg border border-gray-200 px-4 py-2 text-sm disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={sending}
                    onClick={confirmAndSend}
                    className="inline-flex items-center gap-2 rounded-lg bg-royal px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                  >
                    {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                    Send Email
                  </button>
                </div>
              </>
            ) : (
              <>
                <h3 className="text-lg font-semibold text-gray-900">
                  Send to {preview?.recipient_count ?? 0} recipients?
                </h3>
                <p className="mt-2 text-sm text-gray-600">
                  Each recipient will receive a separate, private email.
                  {isCustomSelectionConfirm
                    ? " Only the exact previewed selection will be emailed."
                    : ""}
                </p>
                <dl className="mt-4 space-y-3 text-sm text-gray-700">
                  <div>
                    <dt className="text-gray-500">Recipients</dt>
                    <dd className="font-medium">
                      {preview?.recipient_count ?? 0} unique recipient
                      {(preview?.recipient_count ?? 0) === 1 ? "" : "s"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-gray-500">Subject</dt>
                    <dd className="font-medium break-words">{subject}</dd>
                  </div>
                  <div>
                    <dt className="text-gray-500">Attachments</dt>
                    <dd className="font-medium">
                      {attachments.length > 0
                        ? `${attachments.length} file${attachments.length === 1 ? "" : "s"} · ${formatAttachmentBytes(attachmentTotalBytes)}`
                        : "None"}
                    </dd>
                  </div>
                </dl>
                {isCustomSelectionConfirm && (preview?.preview || []).length > 0 ? (
                  <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-lg bg-gray-50 p-3 text-xs text-gray-700">
                    {(preview.preview || []).map((row) => (
                      <li
                        key={
                          row.selection_key ||
                          `${row.source_kind || "recipient"}:${row.invitee_id || row.email || row.full_name}`
                        }
                      >
                        <span className="font-medium">{row.full_name}</span>
                        {" · "}
                        {row.university || "—"}
                        {" · "}
                        {row.email || "no email"}
                        {" · "}
                        {row.candidate_type_label || row.source_label || "Recipient"}
                      </li>
                    ))}
                    {preview.has_more ? (
                      <li className="text-gray-500">…and more in the full send set</li>
                    ) : null}
                  </ul>
                ) : null}
                {isCustomSelectionConfirm && (preview?.excluded_count || 0) > 0 ? (
                  <p className="mt-2 text-xs text-amber-800">
                    {preview.excluded_count} selected contact
                    {preview.excluded_count === 1 ? "" : "s"} excluded (missing/invalid or duplicate
                    email).
                  </p>
                ) : null}
                {attachments.length > 0 && (preview?.recipient_count || 0) > 25 ? (
                  <p className="mt-3 text-xs text-amber-800">
                    Attachments are included on each private email via secure temporary links. Large
                    audiences take longer because Resend does not support attachments on its batch
                    endpoint.
                  </p>
                ) : null}
                <p className="mt-4 text-sm text-gray-600">
                  Emails are sent in small batches. Keep this page open while sending. If sending is
                  interrupted, you can continue from History.
                </p>
                {sending && sendProgress ? (
                  <div className="mt-3 rounded-lg bg-blue-50 p-3 text-sm text-blue-800">
                    <p className="font-semibold">Sending emails...</p>
                    <p className="mt-1">
                      {(sendProgress.successful_count ?? 0) + (sendProgress.failed_count ?? 0)} of{" "}
                      {preview?.recipient_count ?? "?"} sent
                    </p>
                    <p className="mt-1 text-xs text-blue-700">
                      Please keep this page open until sending is complete.
                    </p>
                  </div>
                ) : null}
                <div className="mt-5 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => setConfirmOpen(false)}
                    className="rounded-lg border border-gray-200 px-4 py-2 text-sm disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={sending}
                    onClick={confirmAndSend}
                    className="inline-flex items-center gap-2 rounded-lg bg-royal px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                  >
                    {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                    Send to {preview?.recipient_count ?? 0} Recipients
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      <p className="mt-8 text-xs text-gray-400">
        In-portal announcements remain under{" "}
        <Link href="/director/announcements" className="text-royal hover:underline">
          Announcements
        </Link>
        .
      </p>
    </div>
  );
}
