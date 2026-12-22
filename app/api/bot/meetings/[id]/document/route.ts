/**
 * GET /api/bot/meetings/[id]/document?type=docx|html
 *
 * Streams the generated document from the meeting folder on disk so the
 * browser can download it. The path is resolved from the stored record and
 * re-validated (no user-supplied paths reach the filesystem).
 */

import { readFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { isSafeMeetingId, readRecord, resolveDocument } from "@/lib/meeting-store";
import { workspaceIdFromRequest } from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const safeLog = (scope: string, e: unknown): void => {
  console.error(`[bolinote:${scope}]`, e instanceof Error ? e.name : "UnknownError");
};

interface RouteContext {
  params: Promise<{ id: string }>;
}

const MIME: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  html: "text/html; charset=utf-8",
};

export async function GET(req: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  if (!isSafeMeetingId(id)) {
    return NextResponse.json({ ok: false, error: { code: "INVALID_REQUEST", message: "Invalid meeting id." } }, { status: 400 });
  }

  const type = new URL(req.url).searchParams.get("type") ?? "docx";
  if (type !== "docx" && type !== "html") {
    return NextResponse.json(
      { ok: false, error: { code: "INVALID_REQUEST", message: "type must be docx or html." } },
      { status: 400 },
    );
  }

  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) {
    return NextResponse.json({ ok: false, error: { code: "WORKSPACE_REQUIRED", message: "Refresh BoliNote to establish your private workspace." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const record = await readRecord(id);
  if (!record || record.ownerId !== workspaceId) {
    return NextResponse.json({ ok: false, error: { code: "NOT_FOUND", message: "Meeting not found." } }, { status: 404 });
  }

  const relative = type === "docx" ? record.documents.docx : record.documents.html;
  if (!relative) {
    return NextResponse.json(
      { ok: false, error: { code: "NOT_FOUND", message: `No ${type} document has been generated for this meeting yet.` } },
      { status: 404 },
    );
  }

  const absolute = resolveDocument(id, relative);
  if (!absolute) {
    return NextResponse.json({ ok: false, error: { code: "NOT_FOUND", message: "Document path is invalid." } }, { status: 404 });
  }

  try {
    const data = await readFile(absolute);
    const filename = relative.split("/").pop() ?? `bolinote-meeting.${type}`;
    return new Response(new Uint8Array(data), {
      status: 200,
      headers: {
        "Content-Type": MIME[type],
        "Content-Length": String(data.byteLength),
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    safeLog("bot-document/read", e);
    return NextResponse.json(
      { ok: false, error: { code: "NOT_FOUND", message: "The document file is missing from disk." } },
      { status: 404 },
    );
  }
}
