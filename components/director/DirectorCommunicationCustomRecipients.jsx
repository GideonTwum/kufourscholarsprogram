"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Search, Users, X } from "lucide-react";
import { fetchJson } from "@/lib/read-response-json";

/** Keep in sync with CUSTOM_SELECTION_MAX_RECIPIENTS (server module uses node:crypto). */
const CUSTOM_SELECTION_MAX_RECIPIENTS = 500;

/**
 * Multi-recipient picker for audience = custom_selection.
 * Selection state is owned by the parent (selectionKeys / setSelectionKeys).
 */
export default function DirectorCommunicationCustomRecipients({
  selectionKeys,
  setSelectionKeys,
  disabled = false,
}) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [institution, setInstitution] = useState("");
  const [batch, setBatch] = useState("");
  const [candidateType, setCandidateType] = useState("all");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [candidates, setCandidates] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [batches, setBatches] = useState([]);
  const [statuses, setStatuses] = useState([]);
  const [groups, setGroups] = useState([]);
  const [groupsUnavailable, setGroupsUnavailable] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupMessage, setGroupMessage] = useState("");

  const selectedSet = useMemo(() => new Set(selectionKeys), [selectionKeys]);

  const loadGroups = useCallback(async () => {
    const { ok, data } = await fetchJson("/api/director/communications/recipient-groups");
    if (!ok) return;
    setGroups(data.groups || []);
    setGroupsUnavailable(data.unavailable === true);
  }, []);

  useEffect(() => {
    loadGroups();
  }, [loadGroups]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError("");
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      if (status) params.set("status", status);
      if (institution.trim()) params.set("institution", institution.trim());
      if (batch) params.set("batch", batch);
      if (candidateType !== "all") params.set("type", candidateType);
      if (selectedOnly) params.set("selected_only", "true");
      params.set("page", String(page));
      params.set("page_size", "25");
      for (const key of selectionKeys) params.append("selection_keys", key);

      const { ok, data } = await fetchJson(
        `/api/director/communications/recipients?${params.toString()}`
      );
      if (cancelled) return;
      if (!ok) {
        setError(data.error || "Could not load recipients.");
        setCandidates([]);
        setLoading(false);
        return;
      }
      setCandidates(data.candidates || []);
      setTotal(Number(data.total) || 0);
      setTotalPages(Number(data.total_pages) || 1);
      setBatches(data.batches || []);
      setStatuses(data.statuses || []);
      setLoading(false);
    }
    const handle = setTimeout(load, 200);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [q, status, institution, batch, candidateType, selectedOnly, page, selectionKeys]);

  function toggleKey(key) {
    if (disabled) return;
    setSelectionKeys((prev) => {
      const set = new Set(prev);
      if (set.has(key)) set.delete(key);
      else {
        if (set.size >= CUSTOM_SELECTION_MAX_RECIPIENTS) {
          setError(`You can select at most ${CUSTOM_SELECTION_MAX_RECIPIENTS} recipients.`);
          return prev;
        }
        set.add(key);
      }
      return [...set].sort();
    });
  }

  function selectAllOnPage() {
    if (disabled) return;
    setSelectionKeys((prev) => {
      const set = new Set(prev);
      for (const row of candidates) {
        if (set.size >= CUSTOM_SELECTION_MAX_RECIPIENTS) break;
        set.add(row.selection_key);
      }
      return [...set].sort();
    });
  }

  function clearSelection() {
    if (disabled) return;
    setSelectionKeys([]);
    setSelectedOnly(false);
  }

  async function saveGroup() {
    setGroupBusy(true);
    setGroupMessage("");
    const { ok, data } = await fetchJson("/api/director/communications/recipient-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: groupName, selection_keys: selectionKeys }),
    });
    setGroupBusy(false);
    if (!ok) {
      setGroupMessage(data.error || "Could not save group.");
      return;
    }
    setGroupMessage(`Saved group “${data.group?.name || groupName}”.`);
    setGroupName("");
    await loadGroups();
  }

  async function loadGroup(groupId) {
    setGroupBusy(true);
    setGroupMessage("");
    const { ok, data } = await fetchJson(
      `/api/director/communications/recipient-groups/${groupId}`
    );
    setGroupBusy(false);
    if (!ok) {
      setGroupMessage(data.error || "Could not load group.");
      return;
    }
    setSelectionKeys(data.selection_keys || []);
    setSelectedOnly(true);
    setPage(1);
    setGroupMessage(`Loaded ${data.member_count || 0} recipients from saved group.`);
  }

  async function renameGroup(group) {
    const next = window.prompt("Rename recipient group", group.name);
    if (next == null) return;
    const name = String(next).trim();
    if (!name || name === group.name) return;
    setGroupBusy(true);
    setGroupMessage("");
    const { ok, data } = await fetchJson(
      `/api/director/communications/recipient-groups/${group.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }
    );
    setGroupBusy(false);
    if (!ok) {
      setGroupMessage(data.error || "Could not rename group.");
      return;
    }
    setGroupMessage(`Renamed group to “${data.group?.name || name}”.`);
    await loadGroups();
  }

  async function deleteGroup(groupId) {
    if (!window.confirm("Delete this saved recipient group? Applicants are not deleted.")) return;
    setGroupBusy(true);
    const { ok, data } = await fetchJson(
      `/api/director/communications/recipient-groups/${groupId}`,
      { method: "DELETE" }
    );
    setGroupBusy(false);
    if (!ok) {
      setGroupMessage(data.error || "Could not delete group.");
      return;
    }
    setGroupMessage("Group deleted.");
    await loadGroups();
  }

  return (
    <div className="mt-4 space-y-3 rounded-xl border border-indigo-100 bg-indigo-50/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-gray-900">Select Multiple Applicants</p>
          <p className="text-xs text-gray-600">
            Choose exact recipients. Draft applications are excluded. Selection persists across
            search and pages.
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-xs font-semibold text-indigo-800 shadow-sm">
          <Users size={12} />
          {selectionKeys.length} selected
        </span>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="relative block text-xs font-medium text-gray-600 sm:col-span-2">
          Search
          <Search size={14} className="absolute left-3 top-8 text-gray-400" />
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Name, email, application ID, institution"
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white py-2 pl-9 pr-3 text-sm"
            disabled={disabled}
          />
        </label>
        <label className="block text-xs font-medium text-gray-600">
          Status
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm"
            disabled={disabled}
          >
            <option value="">All statuses</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {s.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs font-medium text-gray-600">
          Candidate type
          <select
            value={candidateType}
            onChange={(e) => {
              setCandidateType(e.target.value);
              setPage(1);
            }}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm"
            disabled={disabled}
          >
            <option value="all">All types</option>
            <option value="applicant">Regular Applicants</option>
            <option value="special_invitee">University Special Invitees</option>
          </select>
        </label>
        <label className="block text-xs font-medium text-gray-600">
          Institution
          <input
            value={institution}
            onChange={(e) => {
              setInstitution(e.target.value);
              setPage(1);
            }}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm"
            disabled={disabled}
          />
        </label>
        <label className="block text-xs font-medium text-gray-600">
          Interview batch
          <select
            value={batch}
            onChange={(e) => {
              setBatch(e.target.value);
              setPage(1);
            }}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm"
            disabled={disabled}
          >
            <option value="">All batches</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled || candidates.length === 0}
          onClick={selectAllOnPage}
          className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
        >
          Select All on Current Page
        </button>
        <button
          type="button"
          disabled={disabled || selectionKeys.length === 0}
          onClick={clearSelection}
          className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
        >
          Clear Selection
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setSelectedOnly((v) => !v);
            setPage(1);
          }}
          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
            selectedOnly
              ? "border-indigo-300 bg-indigo-100 text-indigo-900"
              : "border-gray-200 bg-white"
          }`}
        >
          Show Selected Only
        </button>
      </div>

      {error ? <p className="text-sm text-red-700">{error}</p> : null}

      <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-gray-500">
            <Loader2 size={16} className="animate-spin" /> Loading recipients…
          </div>
        ) : candidates.length === 0 ? (
          <p className="py-10 text-center text-sm text-gray-500">No recipients match these filters.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {candidates.map((row) => {
              const checked = selectedSet.has(row.selection_key);
              return (
                <li key={row.selection_key} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggleKey(row.selection_key)}
                    className="mt-1"
                    aria-label={`Select ${row.full_name}`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium text-gray-900">{row.full_name}</p>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                          row.candidate_type === "special_invitee"
                            ? "bg-violet-50 text-violet-700"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {row.candidate_type_label}
                      </span>
                    </div>
                    <p className="truncate text-xs text-gray-600">
                      {[row.university, row.programme, row.academic_level, row.email]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </p>
                    <p className="truncate text-[11px] text-gray-400">
                      {[row.status?.replace(/_/g, " "), row.interview_batch_label, row.application_id]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  {checked ? (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => toggleKey(row.selection_key)}
                      className="rounded p-1 text-gray-400 hover:bg-gray-50 hover:text-gray-700"
                      aria-label={`Remove ${row.full_name}`}
                    >
                      <X size={14} />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600">
        <span>
          Showing page {page} of {totalPages} · {total} match{total === 1 ? "" : "es"}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded border border-gray-200 bg-white px-2 py-1 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((p) => p + 1)}
            className="rounded border border-gray-200 bg-white px-2 py-1 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-dashed border-indigo-200 bg-white/70 p-3">
        <p className="text-xs font-semibold text-gray-800">Saved recipient groups</p>
        {groupsUnavailable ? (
          <p className="mt-1 text-xs text-amber-800">
            Saving groups requires the pending recipient-groups migration. Multi-select still works
            without it.
          </p>
        ) : (
          <>
            <div className="mt-2 flex flex-wrap gap-2">
              <input
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder='e.g. "11th Class — Availability Confirmation"'
                className="min-w-[220px] flex-1 rounded-lg border border-gray-200 px-3 py-2 text-sm"
                disabled={disabled || groupBusy}
              />
              <button
                type="button"
                disabled={disabled || groupBusy || selectionKeys.length === 0 || !groupName.trim()}
                onClick={saveGroup}
                className="rounded-lg bg-royal px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                Save group
              </button>
            </div>
            {groups.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {groups.map((group) => (
                  <li
                    key={group.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-100 px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-gray-800">
                      {group.name}{" "}
                      <span className="text-gray-500">({group.member_count})</span>
                    </span>
                    <span className="flex gap-2">
                      <button
                        type="button"
                        disabled={disabled || groupBusy}
                        onClick={() => loadGroup(group.id)}
                        className="font-semibold text-royal"
                      >
                        Use
                      </button>
                      <button
                        type="button"
                        disabled={disabled || groupBusy}
                        onClick={() => renameGroup(group)}
                        className="font-semibold text-gray-700"
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        disabled={disabled || groupBusy}
                        onClick={() => deleteGroup(group.id)}
                        className="font-semibold text-red-700"
                      >
                        Delete
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-xs text-gray-500">No saved groups yet.</p>
            )}
          </>
        )}
        {groupMessage ? <p className="mt-2 text-xs text-gray-700">{groupMessage}</p> : null}
      </div>
    </div>
  );
}
