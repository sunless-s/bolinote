/**
 * Split a long MP3 into smaller, independently-decodable MP3 parts.
 *
 * Why: Groq's Whisper endpoint caps one upload at 25 MB. An hour of
 * meeting audio is bigger than that, so the bot pipeline splits the file
 * along MP3 frame boundaries, transcribes each part, and joins the text.
 *
 * There is no ffmpeg dependency: an MP3 is just a sequence of self-contained
 * frames, each with a 4-byte header describing its own length. Walking those
 * headers gives exact frame offsets, so every part is a valid MP3 that starts
 * on a frame boundary and decodes cleanly.
 *
 * Reference: ISO/IEC 11172-3 (MPEG audio frame header).
 */

/** MPEG audio version IDs from the header (bits 20-19). */
const VERSION_MPEG1 = 3;
const VERSION_MPEG2 = 2;
const VERSION_MPEG25 = 0;

/** Layer bits (18-17): 3 = Layer I, 2 = Layer II, 1 = Layer III. */
const LAYER_III = 1;

/** Bitrate table (kbps) for Layer III, indexed by bitrate index. */
const BITRATE_V1_L3 = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
];
const BITRATE_V2_L3 = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
];

/** Sample rates for MPEG-1 and MPEG-2/2.5, indexed by sample-rate index. */
const SAMPLERATE_V1 = [44100, 48000, 32000, 0];
const SAMPLERATE_V2 = [22050, 24000, 16000, 0];
const SAMPLERATE_V25 = [11025, 12000, 8000, 0];

export interface Mp3Frame {
  /** Byte offset of the frame in the file. */
  offset: number;
  /** Total frame length in bytes (header + payload + padding). */
  length: number;
  /** Decoded sample rate in Hz. */
  sampleRate: number;
  /** Samples per frame (1152 for MPEG-1 Layer III, 576 for MPEG-2 Layer III). */
  samplesPerFrame: number;
}

/** Skip an ID3v2 tag at the start of the file, if present. */
export function skipId3v2(data: Uint8Array): number {
  if (data.length < 10) return 0;
  if (data[0] !== 0x49 || data[1] !== 0x44 || data[2] !== 0x33) return 0; // "ID3"
  const size =
    ((data[6] & 0x7f) << 21) | ((data[7] & 0x7f) << 14) | ((data[8] & 0x7f) << 7) | (data[9] & 0x7f);
  const total = 10 + size;
  return total + ((data[5] & 0x10) !== 0 ? 10 : 0); // optional footer
}

/** Parse a Layer III frame header at `offset`. Returns null if invalid. */
export function parseFrameHeader(data: Uint8Array, offset: number): Mp3Frame | null {
  if (offset + 4 > data.length) return null;

  const b0 = data[offset];
  const b1 = data[offset + 1];
  const b2 = data[offset + 2];
  const b3 = data[offset + 3];

  // 11-bit sync word.
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;

  const versionId = (b1 >> 3) & 0x03;
  const layer = (b1 >> 1) & 0x03;
  if (versionId === 1) return null; // reserved version
  if (layer !== LAYER_III) return null; // splitter is MP3-only

  const bitrateIndex = (b2 >> 4) & 0x0f;
  const sampleRateIndex = (b2 >> 2) & 0x03;
  const padding = (b2 >> 1) & 0x01;

  if (bitrateIndex === 0 || bitrateIndex === 15) return null; // free / invalid
  if (sampleRateIndex === 3) return null; // reserved

  const version =
    versionId === VERSION_MPEG1
      ? 1
      : versionId === VERSION_MPEG2
        ? 2
        : versionId === VERSION_MPEG25
          ? 2.5
          : 2.5;
  const bitrate = (version === 1 ? BITRATE_V1_L3 : BITRATE_V2_L3)[bitrateIndex];
  if (bitrate <= 0) return null;

  const sampleRate =
    version === 1
      ? SAMPLERATE_V1[sampleRateIndex]
      : version === 2
        ? SAMPLERATE_V2[sampleRateIndex]
        : SAMPLERATE_V25[sampleRateIndex];
  if (sampleRate <= 0) return null;

  const samplesPerFrame = version === 1 ? 1152 : 576;
  const frameLength = Math.floor((samplesPerFrame / 8) * (bitrate * 1000) / sampleRate) + padding;
  if (frameLength < 4) return null;

  // b3 is unused for length but confirms the header is in range.
  void b3;

  return { offset, length: frameLength, sampleRate, samplesPerFrame };
}

/**
 * Walk the whole file and return every frame. Stops at the first offset that
 * does not parse (trailing ID3v1 tag, junk, or truncation).
 */
export function findFrames(data: Uint8Array): Mp3Frame[] {
  const frames: Mp3Frame[] = [];
  let offset = skipId3v2(data);

  while (offset + 4 <= data.length) {
    const frame = parseFrameHeader(data, offset);
    if (!frame) break;
    if (offset + frame.length > data.length) break; // truncated final frame
    frames.push(frame);
    offset += frame.length;
  }
  return frames;
}

export interface Mp3Chunk {
  data: Uint8Array;
  /** Audio duration of this chunk in seconds. */
  durationSec: number;
  /** Offset of the first frame within the original file. */
  startOffset: number;
}

export interface SplitResult {
  chunks: Mp3Chunk[];
  totalDurationSec: number;
  /** True when the file was already small enough and came back as one chunk. */
  unchanged: boolean;
}

/**
 * Split an MP3 byte array into chunks no larger than `maxChunkBytes`.
 *
 * If the file is already small enough, or is not a parseable MP3, it is
 * returned as a single chunk so the caller can still try to transcribe it.
 */
export function splitMp3BySize(data: Uint8Array, maxChunkBytes: number): SplitResult {
  if (data.length <= maxChunkBytes) {
    const frames = findFrames(data);
    return {
      chunks: [{ data, durationSec: framesDuration(frames), startOffset: 0 }],
      totalDurationSec: framesDuration(frames),
      unchanged: true,
    };
  }

  const frames = findFrames(data);
  if (frames.length === 0) {
    // Not a parseable MP3 (or an unusual encoding) — hand it back whole.
    return {
      chunks: [{ data, durationSec: 0, startOffset: 0 }],
      totalDurationSec: 0,
      unchanged: true,
    };
  }

  const chunks: Mp3Chunk[] = [];
  let chunkStart = 0;
  let chunkBytes = 0;
  let chunkDuration = 0;

  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i];
    // A single frame larger than the cap: emit it alone (cannot split further).
    if (chunkBytes > 0 && chunkBytes + frame.length > maxChunkBytes) {
      const first = frames[chunkStart];
      const last = frames[i - 1];
      const start = first.offset;
      const end = last.offset + last.length;
      chunks.push({
        data: data.slice(start, end),
        durationSec: chunkDuration,
        startOffset: start,
      });
      chunkStart = i;
      chunkBytes = 0;
      chunkDuration = 0;
    }
    chunkBytes += frame.length;
    chunkDuration += frame.samplesPerFrame / frame.sampleRate;
  }

  // Trailing chunk.
  if (chunkStart < frames.length) {
    const first = frames[chunkStart];
    const last = frames[frames.length - 1];
    const start = first.offset;
    const end = last.offset + last.length;
    chunks.push({
      data: data.slice(start, end),
      durationSec: chunkDuration,
      startOffset: start,
    });
  }

  return {
    chunks,
    totalDurationSec: framesDuration(frames),
    unchanged: chunks.length <= 1,
  };
}

/** Total duration of a frame list in seconds. */
export function framesDuration(frames: Mp3Frame[]): number {
  return frames.reduce((sum, f) => sum + f.samplesPerFrame / f.sampleRate, 0);
}
