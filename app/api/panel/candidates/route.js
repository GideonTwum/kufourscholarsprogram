import { NextResponse } from "next/server";
import { requireActivePanelUser, getAdminOrError } from "@/lib/director-auth";
import { loadPanelCandidates } from "@/lib/panel-candidates-load";
import { parsePanelCandidateFilters } from "@/lib/panel-candidates";

export async function GET(request) {
  const gate = await requireActivePanelUser();
  if (gate.error) return gate.error;

  try {
    const adminGate = await getAdminOrError();
    if (adminGate.error) return adminGate.error;
    const admin = adminGate.admin;

    const url = new URL(request.url);
    const filters = parsePanelCandidateFilters({
      q: url.searchParams.get("q"),
      type: url.searchParams.get("type"),
      eval: url.searchParams.get("eval"),
      batch: url.searchParams.get("batch"),
      page: url.searchParams.get("page"),
      page_size: url.searchParams.get("page_size"),
    });

    const result = await loadPanelCandidates(admin, {
      evaluatorId: gate.user.id,
      filters,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error || "Failed to load candidates" }, { status: 500 });
    }

    return NextResponse.json({
      candidates: result.candidates,
      total: result.total,
      page: result.page,
      page_size: result.page_size,
      total_pages: result.total_pages,
      counts: result.counts,
      filters: result.filters,
      batches: result.batches,
      invitees_unavailable: result.invitees_unavailable === true,
      invitee_evaluations_ready: result.invitee_evaluations_ready !== false,
    });
  } catch (e) {
    console.error("[panel/candidates] server error:", e.message);
    return NextResponse.json(
      { error: e.message || "Server configuration error" },
      { status: 500 }
    );
  }
}
