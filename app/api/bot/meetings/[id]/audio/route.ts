import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import {
  audioPath,
  deleteServerAudio,
  isSafeMeetingId,
  readRecord,
  recordServerAudioChoice,
  type BotMeetingRecord,
} from "@/lib/meeting-store";
import { isSameSiteMutation, workspaceIdFromRequest } from "@/lib/workspace-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function jsonError(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ ok: false as const, error: { code, message } }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function ownedAudio(req: Request, id: string) {
  const workspaceId = workspaceIdFromRequest(req);
  if (!workspaceId) return { workspaceId: null, record: null };
  const record = await readRecord(id);
  return record?.ownerId === workspaceId ? { workspaceId, record } : { workspaceId, record: null };
}

function downloadResponse(record: BotMeetingRecord, filePath: string, fileBytes: number): Response {
  const audio = record.audio;
  if (!audio) throw new Error("Server audio metadata disappeared before download.");
  const extension = audio.filename.slice(audio.filename.lastIndexOf(".") + 1);
  const stream = createReadStream(filePath);
  stream.once("end", () => {
    void (async () => {
      const latest = await readRecord(record.id);
      if (!latest || latest.ownerId !== record.ownerId || latest.audio?.filename !== audio.filename) return;
      if (!(await recordServerAudioChoice(latest, "save"))) return;
      const afterChoice = await readRecord(record.id);
      if (!afterChoice) return;
      if (
        afterChoice.ownerId === record.ownerId
        && afterChoice.audio?.filename === audio.filename
        && ["ready", "failed"].includes(afterChoice.status)
      ) {
        await deleteServerAudio(afterChoice, "saved");
      }
    })().catch((error: unknown) => {
      const name = error instanceof Error ? error.name : "UnknownError";
      console.error("[bolinote:audio-download-cleanup]", name);
    });
  });

  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="BoliNote-${record.id}.${extension}"`,
      "Content-Length": String(fileBytes),
      "Content-Type": audio.contentType || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function checkedAudioFile(record: BotMeetingRecord): Promise<
  | { ok: true; filePath: string; bytes: number }
  | { ok: false; response: NextResponse }
> {
  if (record.audioExpiresAt && record.audioExpiresAt <= Date.now()) {
    await deleteServerAudio(record, "retention_expired").catch(() => undefined);
    return {
      ok: false,
      response: jsonError(410, "AUDIO_EXPIRED", "The temporary server audio has expired. The transcript and documents remain available."),
    };
  }
  if (!record.audio || record.audioStorage === "companion") {
    return { ok: false, response: jsonError(410, "AUDIO_UNAVAILABLE", "The server audio is no longer available.") };
  }

  let filePath: string;
  try {
    filePath = audioPath(record.id, record.audio.filename);
  } catch {
    return { ok: false, response: jsonError(410, "AUDIO_UNAVAILABLE", "The server audio is no longer available.") };
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size <= 0) {
      await deleteServerAudio(record, "missing").catch(() => undefined);
      return { ok: false, response: jsonError(410, "AUDIO_UNAVAILABLE", "The server audio file is empty or unavailable.") };
    }
    return { ok: true, filePath, bytes: info.size };
  } catch {
    await deleteServerAudio(record, "missing").catch(() => undefined);
    return { ok: false, response: jsonError(410, "AUDIO_UNAVAILABLE", "The server audio file is missing or unavailable.") };
  }
}

/** Explicit user choice to save a local copy; delete the server copy after the stream completes. */
export async function POST(req: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  if (!isSafeMeetingId(id)) return jsonError(400, "INVALID_REQUEST", "Invalid meeting id.");
  const { workspaceId, record } = await ownedAudio(req, id);
  if (!workspaceId) return jsonError(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  if (!isSameSiteMutation(req)) return jsonError(403, "CROSS_SITE_REQUEST", "Cross-site requests are not accepted.");
  if (!record) return jsonError(404, "NOT_FOUND", "Meeting not found.");
  if (!["ready", "failed"].includes(record.status)) {
    return jsonError(409, "MEETING_ACTIVE", "The original audio can be downloaded after processing finishes.");
  }
  if (record.audioChoice === "decline") {
    return jsonError(410, "AUDIO_DECLINED", "You chose not to keep a copy; the server audio is no longer available for download.");
  }

  const form = await req.formData().catch(() => null);
  if (form?.get("choice") !== "save") {
    return jsonError(400, "INVALID_REQUEST", "Choose Save original audio from the meeting panel.");
  }

  const checked = await checkedAudioFile(record);
  if (!checked.ok) return checked.response;
  try {
    return downloadResponse(record, checked.filePath, checked.bytes);
  } catch {
    return jsonError(500, "INTERNAL_ERROR", "Could not prepare the original audio download.");
  }
}

/** Explicit decline choice; immediately remove only the original audio. */
export async function DELETE(req: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  if (!isSafeMeetingId(id)) return jsonError(400, "INVALID_REQUEST", "Invalid meeting id.");
  const { workspaceId, record } = await ownedAudio(req, id);
  if (!workspaceId) return jsonError(401, "WORKSPACE_REQUIRED", "Refresh BoliNote to establish your private workspace.");
  if (!isSameSiteMutation(req)) return jsonError(403, "CROSS_SITE_REQUEST", "Cross-site requests are not accepted.");
  if (!record) return jsonError(404, "NOT_FOUND", "Meeting not found.");
  if (!["ready", "failed"].includes(record.status)) {
    return jsonError(409, "MEETING_ACTIVE", "Choose whether to keep the original audio after recording and processing finish.");
  }
  if (!record.audio || record.audioStorage === "companion") {
    return jsonError(410, "AUDIO_UNAVAILABLE", "The server audio is already deleted or unavailable.");
  }

  try {
    if (!(await recordServerAudioChoice(record, "decline"))) {
      await deleteServerAudio(record, "retention_expired").catch(() => undefined);
      return jsonError(410, "AUDIO_EXPIRED", "The temporary server audio has expired or is no longer available.");
    }
    await deleteServerAudio(record, "declined");
    return NextResponse.json({ ok: true as const, data: { id, audioDeletedAt: record.audioDeletedAt } }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return jsonError(500, "INTERNAL_ERROR", "Could not delete the server audio file.");
  }
}
