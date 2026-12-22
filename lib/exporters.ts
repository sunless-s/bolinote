/**
 * Meeting document exporters.
 *
 * Turns a processed meeting into a shareable document that can be sent to
 * people who were not in the room:
 *   - `buildMeetingDocument` → a standalone, print-ready HTML file (one click,
 *     no dependencies, opens in any browser and prints to PDF cleanly).
 *   - `buildMeetingDocx`     → a real OOXML `.docx` file, built byte-by-byte in
 *     the browser. No external library: ZIP container is written locally with
 *     `CompressionStream` (with a standards-compliant uncompressed fallback).
 *
 * Both renderers share one block model so the HTML and Word documents can never
 * drift out of sync. Pure functions only — testable in Node.
 */

import { formatDuration } from "./format";
import {
  LANGUAGE_MODE_META,
  type MeetingAnalysis,
  type OutputLanguage,
} from "./types";

/* ------------------------------------------------------------------ */
/* Input                                                               */
/* ------------------------------------------------------------------ */

export interface MeetingDocumentInput {
  /** Document title, e.g. "बैठक विवरण — Dec 4, 2026". */
  title: string;
  /** Meeting timestamp (ms). */
  createdAt: number;
  languageModeName: string;
  languageModeHint: string;
  outputLanguage?: OutputLanguage;
  sourceLabel: string;
  durationLabel?: string;
  analysis: MeetingAnalysis;
}

/* ------------------------------------------------------------------ */
/* Block model                                                         */
/* ------------------------------------------------------------------ */

export type DocBlock =
  | { kind: "title"; text: string }
  | { kind: "meta"; pairs: { label: string; value: string }[] }
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "bullets"; items: string[]; ordered?: boolean }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "divider" };

/** Section headings used by the shared document layout. */
export const DOC_SECTIONS = {
  summary: "1. Meeting summary",
  keyPoints: "2. Main discussion points",
  actions: "3. Action items / decisions",
  minutes: "4. Formal meeting minutes (बैठक पुस्तिका)",
  transcript: "5. Dialogue transcript",
} as const;

const NEPALI_DOC_SECTIONS = {
  summary: "१. बैठकको सारांश",
  keyPoints: "२. छलफलका मुख्य बुँदाहरू",
  actions: "३. कार्यसूची र जिम्मेवारीहरू",
  minutes: "४. औपचारिक बैठक पुस्तिका",
  transcript: "५. संवादात्मक प्रतिलिपि",
} as const;

/** Normalise any user/provider string into safe single-line text. */
function clean(value: unknown, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.replace(/\r\n/g, "\n").trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/** Split a free-text blob into non-empty lines for bullet rendering. */
function toLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*[-*•\d]+[.)]?\s+/, "").trim())
    .filter((line) => line.length > 0);
}

/**
 * Build the ordered block list for a meeting document.
 * Empty sections are omitted rather than rendered as blank headings.
 */
export function buildDocumentBlocks(input: MeetingDocumentInput): DocBlock[] {
  const { analysis } = input;
  const blocks: DocBlock[] = [];
  const isNepaliOutput = input.outputLanguage === "nepali";
  const sections = isNepaliOutput ? NEPALI_DOC_SECTIONS : DOC_SECTIONS;
  const metaLabels = isNepaliOutput
    ? { date: "मिति", language: "भाषा", source: "स्रोत", duration: "अवधि" }
    : { date: "Date", language: "Language", source: "Source", duration: "Duration" };
  const actionHeaders = isNepaliOutput
    ? ["#", "कार्य", "जिम्मेवार व्यक्ति", "समयसीमा"]
    : ["#", "Task", "Owner", "Deadline"];

  blocks.push({ kind: "title", text: clean(input.title, "Meeting") });

  const meta: { label: string; value: string }[] = [
    { label: metaLabels.date, value: formatStamp(input.createdAt) },
    { label: metaLabels.language, value: `${input.languageModeName} — ${input.languageModeHint}` },
    { label: metaLabels.source, value: input.sourceLabel },
  ];
  if (input.durationLabel) meta.push({ label: metaLabels.duration, value: input.durationLabel });
  blocks.push({ kind: "meta", pairs: meta });
  blocks.push({ kind: "divider" });

  const summary = clean(analysis?.summary);
  if (summary) {
    blocks.push({ kind: "heading", text: sections.summary });
    blocks.push({ kind: "paragraph", text: summary });
  }

  const keyPoints = Array.isArray(analysis?.keyPoints)
    ? analysis.keyPoints.map((p) => clean(p)).filter(Boolean)
    : [];
  if (keyPoints.length > 0) {
    blocks.push({ kind: "heading", text: sections.keyPoints });
    blocks.push({ kind: "bullets", items: keyPoints });
  }

  const actions = Array.isArray(analysis?.actionItems)
    ? analysis.actionItems
        .map((a) => ({
          task: clean(a?.task),
          owner: clean(a?.owner, "—"),
          deadline: clean(a?.deadline, "—"),
        }))
        .filter((a) => a.task.length > 0)
    : [];
  if (actions.length > 0) {
    blocks.push({ kind: "heading", text: sections.actions });
    blocks.push({
      kind: "table",
      header: actionHeaders,
      rows: actions.map((a, i) => [String(i + 1), a.task, a.owner, a.deadline]),
    });
  }

  const minutes = clean(analysis?.baithakMinutes);
  if (minutes) {
    blocks.push({ kind: "heading", text: sections.minutes });
    for (const line of toLines(minutes)) {
      // Lines that look like headings (short, no trailing punctuation) keep
      // their weight by rendering as bullets; everything else as paragraphs.
      blocks.push({ kind: "paragraph", text: line });
    }
  }

  const transcript = clean(analysis?.cleanedTranscript);
  if (transcript) {
    blocks.push({ kind: "heading", text: sections.transcript });
    blocks.push({ kind: "paragraph", text: transcript });
  }

  return blocks;
}

/** Locale-stable timestamp used inside documents. */
export function formatStamp(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString("en-GB", {
      dateStyle: "long",
      timeStyle: "short",
    });
  } catch {
    return new Date(timestamp).toISOString();
  }
}

/* ------------------------------------------------------------------ */
/* HTML renderer                                                       */
/* ------------------------------------------------------------------ */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function htmlBlocks(blocks: DocBlock[]): string {
  const out: string[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case "title":
        out.push(`<h1 class="doc-title">${escapeHtml(block.text)}</h1>`);
        break;
      case "meta":
        out.push(
          `<dl class="doc-meta">${block.pairs
            .map(
              (p) =>
                `<div class="doc-meta__row"><dt>${escapeHtml(p.label)}</dt><dd>${escapeHtml(
                  p.value,
                )}</dd></div>`,
            )
            .join("")}</dl>`,
        );
        break;
      case "heading":
        out.push(`<h2>${escapeHtml(block.text)}</h2>`);
        break;
      case "paragraph":
        out.push(`<p>${escapeHtml(block.text)}</p>`);
        break;
      case "bullets": {
        const tag = block.ordered ? "ol" : "ul";
        out.push(
          `<${tag}>${block.items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</${tag}>`,
        );
        break;
      }
      case "table":
        out.push(
          `<table><thead><tr>${block.header
            .map((h) => `<th>${escapeHtml(h)}</th>`)
            .join("")}</tr></thead><tbody>${block.rows
            .map(
              (row) =>
                `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`,
            )
            .join("")}</tbody></table>`,
        );
        break;
      case "divider":
        out.push('<hr class="doc-divider" />');
        break;
    }
  }
  return out.join("\n");
}

/**
 * Render a complete, standalone HTML document (styles inlined, no network
 * requests) that can be emailed, hosted, opened offline, or printed to PDF.
 */
export function buildMeetingDocument(input: MeetingDocumentInput): string {
  return buildMeetingDocumentFromBlocks(
    buildDocumentBlocks(input),
    clean(input.title, "Meeting"),
    input.outputLanguage === "english" ? "en" : "ne",
  );
}

/**
 * Render a document from an explicit block list. Used by the server-side bot
 * pipeline, which builds blocks from a stored record without a client.
 */
export function buildMeetingDocumentFromBlocks(
  blocks: DocBlock[],
  title: string,
  language: "ne" | "en" = "ne",
): string {
  const heading = escapeHtml(clean(title, "Meeting"));

  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${heading} — BoliNote</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 32px 20px 64px;
    font-family: "Nirmala UI", "Noto Sans Devanagari", -apple-system, BlinkMacSystemFont,
      "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 15px; line-height: 1.75; color: #1e2430; background: #f5f6f8;
  }
  .doc {
    max-width: 820px; margin: 0 auto; background: #fff; padding: 48px 52px 44px;
    border-radius: 10px; box-shadow: 0 1px 3px rgba(16,24,40,.08), 0 12px 32px -12px rgba(16,24,40,.14);
  }
  .doc-title {
    margin: 0 0 18px; font-size: 27px; line-height: 1.3; letter-spacing: -.01em;
    color: #101623; font-weight: 700;
  }
  .doc-meta { display: grid; gap: 4px; margin: 0 0 8px; font-size: 13.5px; }
  .doc-meta__row { display: flex; gap: 10px; }
  .doc-meta dt { flex: 0 0 92px; color: #64707f; margin: 0; }
  .doc-meta dd { margin: 0; color: #26303d; font-weight: 500; }
  .doc-divider { border: 0; border-top: 2px solid #e6e9ee; margin: 22px 0 26px; }
  h2 {
    margin: 30px 0 10px; font-size: 17px; line-height: 1.4; color: #101623;
    font-weight: 700; letter-spacing: -.005em;
  }
  h2:first-of-type { margin-top: 0; }
  p { margin: 0 0 12px; white-space: pre-wrap; }
  ul, ol { margin: 0 0 14px; padding-left: 22px; }
  li { margin-bottom: 7px; }
  li::marker { color: #5b6bff; }
  table { width: 100%; border-collapse: collapse; margin: 4px 0 16px; font-size: 14px; }
  th, td { border: 1px solid #dfe3ea; padding: 9px 11px; text-align: left; vertical-align: top; }
  th { background: #f1f3f8; font-weight: 600; color: #2a3340; }
  th:first-child, td:first-child { width: 34px; color: #64707f; }
  .doc-footer {
    margin-top: 36px; padding-top: 14px; border-top: 1px solid #e6e9ee;
    font-size: 12px; color: #7a8595;
  }
  @media print {
    body { background: #fff; padding: 0; font-size: 11.5pt; }
    .doc { box-shadow: none; border-radius: 0; padding: 0; max-width: none; }
    h2 { break-after: avoid; page-break-after: avoid; }
    table, tr, li { break-inside: avoid; page-break-inside: avoid; }
    @page { margin: 18mm 16mm; }
  }
  @media (max-width: 640px) {
    body { padding: 14px 10px 40px; }
    .doc { padding: 26px 20px 26px; border-radius: 8px; }
    .doc-title { font-size: 21px; }
    .doc-meta__row { flex-direction: column; gap: 0; }
    .doc-meta dt { flex: none; }
    th, td { padding: 7px 8px; }
    th:first-child, td:first-child { width: 26px; }
  }
</style>
</head>
<body>
  <article class="doc">
${htmlBlocks(blocks).replace(/\n/g, "\n    ")}
    <footer class="doc-footer">
      Generated by BoliNote — AI meeting notes for Nepali, Nepanglish and English.
      Verify important details against the original recording.
    </footer>
  </article>
</body>
</html>
`;
}

/* ------------------------------------------------------------------ */
/* DOCX renderer                                                       */
/* ------------------------------------------------------------------ */

const DOCX_FONT = "Nirmala UI";

/** Escape text for XML content and strip characters illegal in XML 1.0. */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // Strip control characters that are illegal in XML 1.0.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

/** A Word run with explicit formatting, preserving Devanagari shaping. */
function run(
  text: string,
  opts: { bold?: boolean; italic?: boolean; size?: number; color?: string } = {},
): string {
  const props: string = ([
    `<w:rFonts w:ascii="${DOCX_FONT}" w:hAnsi="${DOCX_FONT}" w:cs="${DOCX_FONT}" w:eastAsia="${DOCX_FONT}" w:hint="default"/>`,
    opts.bold ? "<w:b/><w:bCs/>" : "",
    opts.italic ? "<w:i/><w:iCs/>" : "",
    opts.color ? `<w:color w:val="${opts.color}"/>` : "",
    opts.size ? `<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>` : "",
    `<w:lang w:val="en-US" w:bidi="ne-NP"/>`,
  ] as string[])
    .filter(Boolean)
    .join("");

  const pieces = text.split("\n");
  const body = pieces
    .map((piece) => `<w:t xml:space="preserve">${escapeXml(piece)}</w:t>`)
    .join("<w:br/>");

  return `<w:r><w:rPr>${props}</w:rPr>${body}</w:r>`;
}

function para(
  content: string,
  opts: {
    before?: number;
    after?: number;
    line?: number;
    align?: "left" | "center" | "right";
    keepNext?: boolean;
  } = {},
): string {
  const pPr =
    `<w:pPr>` +
    `<w:spacing w:before="${opts.before ?? 0}" w:after="${opts.after ?? 140}"` +
    `${opts.line ? ` w:line="${opts.line}" w:lineRule="auto"` : ""}/>` +
    (opts.keepNext ? "<w:keepNext/>" : "") +
    (opts.align && opts.align !== "left" ? `<w:jc w:val="${opts.align}"/>` : "") +
    `</w:pPr>`;
  return `<w:p>${pPr}${content}</w:p>`;
}

function docxBlocks(blocks: DocBlock[]): string {
  const out: string[] = [];

  for (const block of blocks) {
    switch (block.kind) {
      case "title":
        out.push(
          para(run(block.text, { bold: true, size: 40, color: "101623" }), {
            after: 180,
            line: 276,
          }),
        );
        break;

      case "meta": {
        for (const pair of block.pairs) {
          out.push(
            para(
              run(`${pair.label}: `, { bold: true, size: 19, color: "4A5568" }) +
                run(pair.value, { size: 19, color: "26303D" }),
              { after: 20, line: 250 },
            ),
          );
        }
        out.push(para("", { after: 160 }));
        break;
      }

      case "heading":
        out.push(
          para(run(block.text, { bold: true, size: 26, color: "101623" }), {
            before: 260,
            after: 120,
            keepNext: true,
            line: 260,
          }),
        );
        break;

      case "paragraph":
        out.push(para(run(block.text, { size: 21 }), { after: 130, line: 276 }));
        break;

      case "bullets": {
        for (const item of block.items) {
          out.push(
            `<w:p>` +
              `<w:pPr>` +
              `<w:spacing w:before="0" w:after="80" w:line="276" w:lineRule="auto"/>` +
              `<w:ind w:left="340" w:hanging="200"/>` +
              `</w:pPr>` +
              run(`•\u2003${item}`, { size: 21 }) +
              `</w:p>`,
          );
        }
        out.push(para("", { after: 60 }));
        break;
      }

      case "table": {
        const colWidths = [560, 3800, 1600, 1300];
        const border =
          `<w:tblBorders>` +
          ["top", "left", "bottom", "right", "insideH", "insideV"]
            .map(
              (side) =>
                `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="D5DAE3"/>`,
            )
            .join("") +
          `</w:tblBorders>`;

        const cell = (text: string, width: number, header: boolean) =>
          `<w:tc>` +
          `<w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
          (header ? `<w:shd w:val="clear" w:color="auto" w:fill="F1F3F8"/>` : "") +
          `</w:tcPr>` +
          para(run(text, { bold: header, size: 20, color: header ? "2A3340" : "1E2430" }), {
            after: 0,
            line: 260,
          }) +
          `</w:tc>`;

        const headerRow =
          `<w:tr><w:trPr><w:tblHeader/></w:trPr>` +
          block.header.map((h, i) => cell(h, colWidths[i] ?? 1500, true)).join("") +
          `</w:tr>`;

        const bodyRows = block.rows
          .map(
            (row) =>
              `<w:tr>` +
              row.map((c, i) => cell(c, colWidths[i] ?? 1500, false)).join("") +
              `</w:tr>`,
          )
          .join("");

        out.push(
          `<w:tbl><w:tblPr><w:tblStyle w:val="BoliTable"/><w:tblW w:w="0" w:type="auto"/>` +
            `${border}<w:tblLayout w:type="fixed"/></w:tblPr>` +
            `<w:tblGrid>${colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>` +
            headerRow +
            bodyRows +
            `</w:tbl>`,
        );
        out.push(para("", { after: 140 }));
        break;
      }

      case "divider":
        out.push(
          `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="E6E9EE"/></w:pBdr>` +
            `<w:spacing w:before="120" w:after="200"/></w:pPr></w:p>`,
        );
        break;
    }
  }

  return out.join("");
}

const DOCUMENT_XML_HEAD =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"` +
  ` xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
  `<w:body>`;

const SECTION_PROPS =
  `<w:sectPr>` +
  `<w:pgSz w:w="11906" w:h="16838"/>` +
  `<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/>` +
  `</w:sectPr>`;

const STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  `<w:docDefaults><w:rPrDefault><w:rPr>` +
  `<w:rFonts w:ascii="${DOCX_FONT}" w:hAnsi="${DOCX_FONT}" w:cs="${DOCX_FONT}" w:eastAsia="${DOCX_FONT}"/>` +
  `<w:sz w:val="21"/><w:szCs w:val="21"/>` +
  `<w:lang w:val="en-US" w:bidi="ne-NP"/>` +
  `</w:rPr></w:rPrDefault>` +
  `<w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>` +
  `</w:docDefaults>` +
  `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
  `<w:style w:type="table" w:styleId="BoliTable"><w:name w:val="Boli Table"/>` +
  `<w:tblPr><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>` +
  `<w:bottom w:w="60" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
  `</w:style>` +
  `</w:styles>`;

const CONTENT_TYPES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>` +
  `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
  `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
  `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
  `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
  `</Types>`;

const ROOT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
  `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
  `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>` +
  `</Relationships>`;

const DOCUMENT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
  `</Relationships>`;

function coreXml(title: string, createdAt: number): string {
  const iso = new Date(createdAt).toISOString().replace(/\.\d{3}Z$/, "Z");
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"` +
    ` xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"` +
    ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${escapeXml(title)}</dc:title>` +
    `<dc:creator>BoliNote</dc:creator>` +
    `<cp:lastModifiedBy>BoliNote</cp:lastModifiedBy>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified>` +
    `</cp:coreProperties>`
  );
}

const APP_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">` +
  `<Application>BoliNote</Application></Properties>`;

/** Assemble the OOXML parts of the .docx package. */
export function buildDocxParts(input: MeetingDocumentInput): { name: string; xml: string }[] {
  return buildDocxPartsFromBlocks(buildDocumentBlocks(input), input.title, input.createdAt);
}

/** Assemble OOXML parts from an explicit block list (used server-side). */
export function buildDocxPartsFromBlocks(
  blocks: DocBlock[],
  title: string,
  createdAt: number,
): { name: string; xml: string }[] {
  const body = docxBlocks(blocks);
  return [
    { name: "[Content_Types].xml", xml: CONTENT_TYPES_XML },
    { name: "_rels/.rels", xml: ROOT_RELS_XML },
    { name: "word/document.xml", xml: `${DOCUMENT_XML_HEAD}${body}${SECTION_PROPS}</w:body></w:document>` },
    { name: "word/_rels/document.xml.rels", xml: DOCUMENT_RELS_XML },
    { name: "word/styles.xml", xml: STYLES_XML },
    { name: "docProps/core.xml", xml: coreXml(clean(title, "Meeting"), createdAt) },
    { name: "docProps/app.xml", xml: APP_XML },
  ];
}

/* ------------------------------------------------------------------ */
/* ZIP writer (deflate via CompressionStream, stored-block fallback)    */
/* ------------------------------------------------------------------ */

let crcTable: Uint32Array | null = null;
function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  crcTable = table;
  return table;
}

/** CRC-32 of a byte array (RFC 1952). */
export function crc32(bytes: Uint8Array): number {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Raw-deflate a byte array.
 * Uses the platform `CompressionStream` when available; otherwise emits valid
 * stored (uncompressed) deflate blocks, so the archive is always a legal ZIP.
 */
async function deflateRaw(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof CompressionStream !== "undefined") {
    try {
      const source = new Uint8Array(data);
      const stream = new Blob([source])
        .stream()
        .pipeThrough(new CompressionStream("deflate-raw"));
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      /* fall through to stored blocks */
    }
  }
  return storedDeflate(data);
}

/** Minimal stored-block deflate encoder (no compression, valid stream). */
export function storedDeflate(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const MAX = 0xffff;
  const chunks = Math.max(1, Math.ceil(data.length / MAX));
  const out = new Uint8Array(data.length + chunks * 5);
  let src = 0;
  let dst = 0;
  for (let i = 0; i < chunks; i += 1) {
    const len = Math.min(MAX, data.length - src);
    const final = i === chunks - 1 ? 1 : 0;
    out[dst++] = final;
    out[dst++] = len & 0xff;
    out[dst++] = (len >>> 8) & 0xff;
    out[dst++] = ~len & 0xff;
    out[dst++] = (~len >>> 8) & 0xff;
    out.set(data.subarray(src, src + len), dst);
    dst += len;
    src += len;
  }
  return out.subarray(0, dst);
}

function writeU16(view: DataView, offset: number, value: number) {
  view.setUint16(offset, value & 0xffff, true);
}
function writeU32(view: DataView, offset: number, value: number) {
  view.setUint32(offset, value >>> 0, true);
}

/** Pack named UTF-8 entries into a ZIP archive (the .docx container). */
export async function zipEntries(
  entries: { name: string; data: Uint8Array }[],
): Promise<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const compressed = await deflateRaw(entry.data);
    const crc = crc32(entry.data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    writeU32(lv, 0, 0x04034b50); // local file header signature
    writeU16(lv, 4, 20); // version needed
    writeU16(lv, 6, 0x0800); // UTF-8 flag
    writeU16(lv, 8, 8); // method: deflate
    writeU16(lv, 10, 0); // mod time
    writeU16(lv, 12, 0x21); // mod date (1980-01-01)
    writeU32(lv, 14, crc);
    writeU32(lv, 18, compressed.length);
    writeU32(lv, 22, entry.data.length);
    writeU16(lv, 26, nameBytes.length);
    writeU16(lv, 28, 0);
    local.set(nameBytes, 30);

    locals.push(local, compressed);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    writeU32(cv, 0, 0x02014b50); // central directory signature
    writeU16(cv, 4, 20); // version made by
    writeU16(cv, 6, 20); // version needed
    writeU16(cv, 8, 0x0800);
    writeU16(cv, 10, 8);
    writeU16(cv, 12, 0);
    writeU16(cv, 14, 0x21);
    writeU32(cv, 16, crc);
    writeU32(cv, 20, compressed.length);
    writeU32(cv, 24, entry.data.length);
    writeU16(cv, 28, nameBytes.length);
    writeU16(cv, 30, 0);
    writeU16(cv, 32, 0);
    writeU16(cv, 34, 0);
    writeU16(cv, 36, 0);
    writeU32(cv, 38, 0);
    writeU32(cv, 42, offset);
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length + compressed.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  writeU32(ev, 0, 0x06054b50); // end of central directory
  writeU16(ev, 4, 0);
  writeU16(ev, 6, 0);
  writeU16(ev, 8, entries.length);
  writeU16(ev, 10, entries.length);
  writeU32(ev, 12, centralSize);
  writeU32(ev, 16, offset);
  writeU16(ev, 20, 0);

  const total =
    locals.reduce((sum, part) => sum + part.length, 0) + centralSize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of locals) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centrals) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(end, cursor);
  return out;
}

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Pack OOXML parts into the raw .docx bytes. Runs in Node and browsers. */
export async function packDocxParts(
  parts: { name: string; xml: string }[],
): Promise<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder();
  return zipEntries(parts.map((part) => ({ name: part.name, data: encoder.encode(part.xml) })));
}

/** Build a complete .docx file for a meeting. */
export async function buildMeetingDocx(input: MeetingDocumentInput): Promise<Blob> {
  const bytes = await packDocxParts(buildDocxParts(input));
  return new Blob([bytes], { type: DOCX_MIME });
}

/* ------------------------------------------------------------------ */
/* Download helpers                                                    */
/* ------------------------------------------------------------------ */

/** Trigger a browser download of arbitrary blob content. */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Stable, filesystem-safe base name for a meeting's exported files. */
export function meetingFileBase(createdAt: number): string {
  const d = new Date(createdAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (Number.isNaN(d.getTime())) return "bolinote-meeting";
  return `bolinote-meeting-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(
    d.getHours(),
  )}${pad(d.getMinutes())}`;
}

/* ------------------------------------------------------------------ */
/* Forwardable text brief                                              */
/* ------------------------------------------------------------------ */

/**
 * Short brief the meeting holder can paste straight into WhatsApp, Viber or an
 * email body — no attachment needed. Kept in this pure module so it can be
 * unit-tested and reused outside React.
 */
export function buildShareMessage(meeting: {
  createdAt: number;
  languageMode: keyof typeof LANGUAGE_MODE_META;
  outputLanguage?: OutputLanguage;
  audioDurationSec?: number;
  result: MeetingAnalysis;
}): string {
  const { result } = meeting;
  const english = meeting.outputLanguage === "english";
  const when = new Date(meeting.createdAt).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const lines: string[] = [`📋 ${english ? "Meeting summary" : "बैठक सारांश"} — ${when}`, ""];

  const mode = LANGUAGE_MODE_META[meeting.languageMode];
  lines.push(`🗣 ${mode ? mode.name : "Nepanglish"}`);
  if (meeting.audioDurationSec && meeting.audioDurationSec > 0) {
    lines.push(`⏱ ${formatDuration(meeting.audioDurationSec)}`);
  }
  lines.push("");

  const summary = clean(result?.summary);
  if (summary) lines.push(english ? "【 Summary 】" : "【 सारांश 】", summary, "");

  const keyPoints = Array.isArray(result?.keyPoints)
    ? result.keyPoints.map((p) => clean(p)).filter(Boolean)
    : [];
  if (keyPoints.length > 0) {
    lines.push(english ? "【 Key points 】" : "【 मुख्य बुँदाहरू 】");
    keyPoints.forEach((point, i) => lines.push(`${i + 1}. ${point}`));
    lines.push("");
  }

  const actions = Array.isArray(result?.actionItems)
    ? result.actionItems.filter((a) => clean(a?.task).length > 0)
    : [];
  if (actions.length > 0) {
    lines.push(english ? "【 Action items 】" : "【 कार्य जिम्मेवारी 】");
    actions.forEach((a, i) => {
      lines.push(
        `${i + 1}. ${clean(a.task)} — ${clean(a.owner, "—")} (${clean(a.deadline, "—")})`,
      );
    });
    lines.push("");
  }

  lines.push(english ? "— Prepared with BoliNote" : "— BoliNote बाट तयार गरिएको");
  return lines.join("\n");
}
