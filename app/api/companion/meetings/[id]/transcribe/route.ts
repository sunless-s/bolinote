import { NextResponse } from "next/server";
import { authenticateCompanionRequest } from "@/lib/companion-http";
import { MAX_TRANSCRIBE_CHUNK_BYTES, mapPipelineError, readPipelineConfig } from "@/lib/bot-pipeline";
import { isSafeMeetingId, readRecord, saveRecord } from "@/lib/meeting-store";
import { transcribeAudio } from "@/lib/groq";
import { validateAudioFile } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ ok: false as const, error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request, { params }: RouteContext): Promise<Response> {
  const device = await authenticateCompanionRequest(req);
  if (!device) return errorResponse(401, "DEVICE_UNAUTHORIZED", "This companion is not paired or has been revoked.");
  const { id } = await params;
  if (!isSafeMeetingId(id)) return errorResponse(400, "INVALID_REQUEST", "Invalid job id.");
  const record = await readRecord(id);
  if (!record || record.ownerId !== device.workspaceId || record.assignedDeviceId !== device.id) {
    return errorResponse(404, "NOT_FOUND", "This companion does not own that job.");
  }
  if (record.audioStorage !== "companion" || !record.audio || !record.audioSegmentCount) {
    return errorResponse(409, "AUDIO_NOT_REGISTERED", "Register the local audio archive before uploading transcript segments.");
  }
  if (record.status !== "transcribing") return errorResponse(409, "INVALID_STATE", "This meeting is not in the transcription stage.");

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return errorResponse(400, "INVALID_REQUEST", "Expected multipart/form-data with one audio segment.");
  }
  const indexRaw = form.get("segmentIndex");
  const countRaw = form.get("segmentCount");
  const index = typeof indexRaw === "string" ? Number(indexRaw) : NaN;
  const count = typeof countRaw === "string" ? Number(countRaw) : NaN;
  const file = form.get("audio");
  if (!(file instanceof File)) return errorResponse(400, "INVALID_REQUEST", "Missing audio segment.");
  if (!Number.isInteger(index) || index < 1 || index > record.audioSegmentCount || count !== record.audioSegmentCount) {
    return errorResponse(400, "INVALID_REQUEST", "Segment index/count does not match the registered local archive.");
  }
  if (file.size > MAX_TRANSCRIBE_CHUNK_BYTES) {
    return errorResponse(413, "PAYLOAD_TOO_LARGE", "This audio segment exceeds the safe 24 MiB transcription limit. Reduce the companion segment length and retry.");
  }
  const valid = validateAudioFile(file);
  if (!valid.ok) return errorResponse(valid.code === "PAYLOAD_TOO_LARGE" ? 413 : 415, valid.code, valid.message);

  const existing = record.transcriptionParts?.find((part) => part.index === index);
  if (existing) {
    return NextResponse.json({ ok: true as const, data: { segmentIndex: index, alreadyTranscribed: true } }, { headers: { "Cache-Control": "no-store" } });
  }

  let config;
  try {
    config = readPipelineConfig();
  } catch (error) {
    const [code, message] = mapPipelineError(error);
    return errorResponse(503, code, message);
  }

  try {
    const result = await transcribeAudio({
      apiKey: config.groqApiKey,
      file,
      languageMode: record.languageMode,
    });
    record.transcriptionParts ??= [];
    record.transcriptionParts = record.transcriptionParts.filter((part) => part.index !== index);
    record.transcriptionParts.push({ index, transcript: result.transcript });
    record.transcriptionParts.sort((a, b) => a.index - b.index);
    record.claimedAt = Date.now();
    record.events.push({ at: Date.now(), name: "companion_segment_transcribed", note: `segment ${index}/${count} · ${result.transcript.length} chars` });
    if (record.events.length > 40) record.events = record.events.slice(-40);
    await saveRecord(record);
    return NextResponse.json({ ok: true as const, data: { segmentIndex: index, transcriptChars: result.transcript.length } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const [code, message] = mapPipelineError(error);
    return errorResponse(code === "TIMEOUT" ? 504 : 502, code, message);
  }
}
