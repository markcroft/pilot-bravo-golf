import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { getModel } from "@shared/models";
import type { FindingDetail, Inspection, Vehicle } from "@shared/types";
import { api } from "@/lib/api";
import {
  categoryLabel, fmtDate, fmtDateTime, REPAIRED_COLOR, SEVERITY_COLOR, severityLabel, statusLabel,
} from "@/lib/format";
import { historyLines } from "@/lib/history";

interface ReportInput {
  finding: FindingDetail;
  vehicle: Vehicle;
  inspection: Inspection | null;
  /** PNG/JPEG data URL of the 3D view showing the pin, if one could be captured. */
  viewSnapshot?: string | null;
  /** AI-generated summary of the finding, if one is available. */
  summary?: string | null;
}

// US Letter, points.
const W = 612;
const H = 792;
const M = 48;
const CW = W - M * 2;
const FOOTER = 36;

const INK = rgb(0.1, 0.11, 0.13);
const MUTED = rgb(0.42, 0.44, 0.48);
const RULE = rgb(0.85, 0.86, 0.88);
const PANEL = rgb(0.96, 0.965, 0.97);

const hex = (h: string): RGB => {
  const n = parseInt(h.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

/** Re-encodes any browser-decodable image as a JPEG (pdf-lib only embeds JPEG/PNG), capped in size. */
async function toJpeg(src: Blob | string, maxSide = 1600): Promise<{ bytes: Uint8Array; w: number; h: number } | null> {
  try {
    const url = typeof src === "string" ? src : URL.createObjectURL(src);
    const img = new Image();
    img.src = url;
    await img.decode();
    if (typeof src !== "string") URL.revokeObjectURL(url);
    const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * s));
    const h = Math.max(1, Math.round(img.naturalHeight * s));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    return blob ? { bytes: new Uint8Array(await blob.arrayBuffer()), w, h } : null;
  } catch {
    return null;
  }
}

class Writer {
  doc: PDFDocument;
  page!: PDFPage;
  y = 0;
  private chars: Set<number>;

  constructor(doc: PDFDocument, public font: PDFFont, public bold: PDFFont, private footer: string) {
    this.doc = doc;
    this.chars = new Set(font.getCharacterSet());
    this.newPage();
  }

  /** Standard PDF fonts only cover Latin-1-ish characters; swap anything else so text never fails to render. */
  clean(s: string) {
    return Array.from(s.normalize("NFC").replace(/\r\n?/g, "\n").replace(/\t/g, "    "))
      .map((ch) => (ch === "\n" || this.chars.has(ch.codePointAt(0)!) ? ch : "?"))
      .join("");
  }

  newPage() {
    this.page = this.doc.addPage([W, H]);
    this.y = H - M;
  }

  /** Starts a new page unless `h` points still fit above the footer. */
  ensure(h: number) {
    if (this.y - h < M + FOOTER) this.newPage();
  }

  wrap(text: string, size: number, width: number, font = this.font): string[] {
    const out: string[] = [];
    for (const para of this.clean(text).split("\n")) {
      if (!para.trim()) { out.push(""); continue; }
      let line = "";
      for (const word of para.split(/ +/)) {
        const next = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
        if (line) out.push(line);
        // Break words longer than the line.
        let w = word;
        while (font.widthOfTextAtSize(w, size) > width) {
          let i = w.length;
          while (i > 1 && font.widthOfTextAtSize(w.slice(0, i), size) > width) i--;
          out.push(w.slice(0, i));
          w = w.slice(i);
        }
        line = w;
      }
      out.push(line);
    }
    return out;
  }

  /** Draws wrapped text at x, flowing onto new pages as needed. */
  text(text: string, opts: { size?: number; font?: PDFFont; color?: RGB; x?: number; width?: number; gap?: number } = {}) {
    const { size = 10, font = this.font, color = INK, x = M, width = CW - (x - M), gap = 1.35 } = opts;
    for (const line of this.wrap(text, size, width, font)) {
      this.ensure(size * gap);
      this.y -= size * gap;
      if (line) this.page.drawText(line, { x, y: this.y + size * (gap - 1) * 0.5, size, font, color });
    }
  }

  /** `keep` is how much of the following content must fit with the heading on the same page. */
  heading(label: string, keep = 20) {
    this.ensure(40 + keep);
    this.y -= 18;
    this.page.drawText(this.clean(label.toUpperCase()), { x: M, y: this.y - 10, size: 9, font: this.bold, color: MUTED });
    this.y -= 16;
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: W - M, y: this.y }, thickness: 0.75, color: RULE });
    this.y -= 6;
  }

  finish() {
    const pages = this.doc.getPages();
    pages.forEach((p, i) => {
      p.drawLine({ start: { x: M, y: M - 4 + 12 }, end: { x: W - M, y: M - 4 + 12 }, thickness: 0.5, color: RULE });
      p.drawText(this.clean(this.footer), { x: M, y: M - 8, size: 8, font: this.font, color: MUTED });
      const n = `Page ${i + 1} of ${pages.length}`;
      p.drawText(n, { x: W - M - this.font.widthOfTextAtSize(n, 8), y: M - 8, size: 8, font: this.font, color: MUTED });
    });
  }
}

export async function buildFindingReport({ finding: f, vehicle: v, inspection, viewSnapshot, summary }: ReportInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const generated = new Date().toISOString();
  doc.setTitle(`Finding report: ${f.title}`);
  doc.setSubject(`${v.name}${v.identifier ? ` (${v.identifier})` : ""}`);
  doc.setProducer("Corrosion Tracker");
  doc.setCreationDate(new Date(generated));

  const ref = f.id.slice(0, 8).toUpperCase();
  const w = new Writer(doc, font, bold, `${v.name}${v.identifier ? ` · ${v.identifier}` : ""} · Finding ${ref} · Generated ${fmtDateTime(generated)}`);

  // Fetch and embed images up front, in parallel.
  const [snapshot, ...photos] = await Promise.all([
    viewSnapshot ? toJpeg(viewSnapshot, 1400) : Promise.resolve(null),
    ...f.photos.map(async (p) => {
      try {
        const res = await fetch(api.photoUrl(p.id));
        return res.ok ? await toJpeg(await res.blob()) : null;
      } catch { return null; }
    }),
  ]);
  const embed = async (j: { bytes: Uint8Array } | null): Promise<PDFImage | null> => (j ? doc.embedJpg(j.bytes) : null);

  // ---- Title block ----
  w.page.drawText("FINDING REPORT", { x: M, y: w.y - 9, size: 9, font: bold, color: MUTED });
  const refText = `Ref ${ref}`;
  w.page.drawText(refText, { x: W - M - font.widthOfTextAtSize(refText, 9), y: w.y - 9, size: 9, font, color: MUTED });
  w.y -= 16;
  w.text(f.title, { size: 20, font: bold, gap: 1.25 });
  const model = getModel(v.model_id);
  w.text([v.name, v.identifier, model?.name].filter(Boolean).join("  ·  "), { size: 11, color: MUTED });
  w.y -= 10;

  // ---- Current status panel ----
  const sevColor = hex(f.status === "repaired" ? REPAIRED_COLOR : SEVERITY_COLOR[f.severity]);
  const fields: [string, string][] = [
    ["Status", statusLabel[f.status]],
    ["Severity", severityLabel[f.severity]],
    ["Type", categoryLabel(f.category)],
    ["Found", fmtDateTime(f.created_at)],
    ["Inspection", inspection ? `${fmtDate(inspection.started_at)}${inspection.inspector ? ` · ${inspection.inspector}` : ""}` : "Not part of an inspection"],
    [f.status === "repaired" ? "Repaired" : "Open for", f.status === "repaired" ? fmtDateTime(f.resolved_at) : daysSince(f.created_at)],
  ];
  const colW = CW / 3;
  const rowH = 34;
  const panelH = 16 + rowH * 2;
  w.ensure(panelH + 4);
  const top = w.y;
  w.page.drawRectangle({ x: M, y: top - panelH, width: CW, height: panelH, color: PANEL });
  w.page.drawRectangle({ x: M, y: top - panelH, width: 4, height: panelH, color: sevColor });
  fields.forEach(([label, value], i) => {
    const x = M + 16 + (i % 3) * colW;
    const y = top - 12 - Math.floor(i / 3) * rowH;
    w.page.drawText(label.toUpperCase(), { x, y: y - 8, size: 7.5, font: bold, color: MUTED });
    const val = w.wrap(value, 11, colW - 20, bold)[0] ?? "";
    w.page.drawText(val, { x, y: y - 23, size: 11, font: bold, color: label === "Status" || label === "Severity" ? sevColor : INK });
  });
  w.y = top - panelH;

  // ---- AI summary ----
  if (summary?.trim()) {
    w.heading("AI summary");
    w.text(summary.trim(), { size: 10.5 });
    w.text("Generated by AI from the details and notes below; check them before relying on it.", { size: 8.5, color: MUTED });
  }

  // ---- Details ----
  w.heading("Details");
  w.text(f.description.trim() || "No details recorded.", { size: 10.5, color: f.description.trim() ? INK : MUTED });

  // ---- Location on the vehicle ----
  const snapImg = await embed(snapshot);
  if (snapImg && snapshot) {
    const maxH = 260;
    const s = Math.min(CW / snapshot.w, maxH / snapshot.h);
    const iw = snapshot.w * s;
    const ih = snapshot.h * s;
    w.heading("Location on vehicle", ih + 6);
    w.ensure(ih + 6);
    w.y -= ih + 4;
    w.page.drawImage(snapImg, { x: M + (CW - iw) / 2, y: w.y, width: iw, height: ih });
    w.page.drawRectangle({ x: M + (CW - iw) / 2, y: w.y, width: iw, height: ih, borderColor: RULE, borderWidth: 0.75 });
  }

  // ---- Photos ----
  w.heading(`Photos (${f.photos.length})`, f.photos.length ? 215 : 20);
  if (!f.photos.length) {
    w.text("No photos attached.", { size: 10.5, color: MUTED });
  } else {
    const gap = 12;
    const cell = (CW - gap) / 2;
    const imgH = 190;
    for (let i = 0; i < f.photos.length; i += 2) {
      w.ensure(imgH + 22);
      const rowTop = w.y - 4;
      for (let j = 0; j < 2 && i + j < f.photos.length; j++) {
        const p = f.photos[i + j];
        const jpg = photos[i + j];
        const x = M + j * (cell + gap);
        const img = await embed(jpg);
        if (img && jpg) {
          const s = Math.min(cell / jpg.w, imgH / jpg.h);
          const iw = jpg.w * s;
          const ih = jpg.h * s;
          w.page.drawRectangle({ x, y: rowTop - imgH, width: cell, height: imgH, color: PANEL });
          w.page.drawImage(img, { x: x + (cell - iw) / 2, y: rowTop - imgH + (imgH - ih) / 2, width: iw, height: ih });
        } else {
          w.page.drawRectangle({ x, y: rowTop - imgH, width: cell, height: imgH, color: PANEL });
          w.page.drawText("Photo could not be loaded", { x: x + 12, y: rowTop - imgH / 2, size: 9, font, color: MUTED });
        }
        const cap = w.wrap(`Photo ${i + j + 1} · ${fmtDateTime(p.created_at)}${p.caption ? ` · ${p.caption}` : ""}`, 8.5, cell)[0] ?? "";
        w.page.drawText(cap, { x, y: rowTop - imgH - 12, size: 8.5, font, color: MUTED });
      }
      w.y = rowTop - imgH - 20;
    }
  }

  // ---- Full history ----
  const lines = historyLines(f);
  w.heading(`History (${lines.length} event${lines.length === 1 ? "" : "s"})`, 50);
  if (!lines.length) w.text("No recorded history.", { size: 10.5, color: MUTED });
  const dateW = 118;
  const byW = 110;
  const midX = M + dateW;
  const midW = CW - dateW - byW;
  for (const [idx, l] of lines.entries()) {
    const summary = w.wrap(l.summary, 10, midW - 8, bold);
    const body = l.body ? w.wrap(l.body, 9.5, midW - 8) : [];
    const who = w.wrap(l.actor || "—", 9.5, byW);
    const needed = Math.max(summary.length * 13.5 + body.length * 12.8, who.length * 12.8) + 10;
    // Keep short entries together; long notes may flow across pages.
    w.ensure(Math.min(needed, 120));
    if (idx > 0) w.page.drawLine({ start: { x: M, y: w.y }, end: { x: W - M, y: w.y }, thickness: 0.5, color: RULE });
    const rowTop = w.y;
    const rowPage = w.page;
    w.page.drawText(w.clean(fmtDateTime(l.at)), { x: M, y: rowTop - 15.5, size: 9.5, font, color: MUTED });
    who.forEach((t, k) => w.page.drawText(t, { x: W - M - byW, y: rowTop - 15.5 - k * 12.8, size: 9.5, font, color: MUTED }));
    w.y = rowTop - 4;
    w.text(l.summary, { size: 10, font: bold, x: midX, width: midW - 8, gap: 1.35 });
    if (l.body) w.text(l.body, { size: 9.5, x: midX, width: midW - 8, color: rgb(0.25, 0.27, 0.3) });
    // If a long note flowed onto a new page, rowTop belongs to the previous page.
    w.y = (w.page === rowPage ? Math.min(w.y, rowTop - who.length * 12.8 - 4) : w.y) - 6;
  }

  w.y -= 10;
  w.text(
    `Current status: ${statusLabel[f.status]}${f.status === "repaired" ? ` since ${fmtDateTime(f.resolved_at)}` : ""}. ` +
      `Report generated ${fmtDateTime(generated)}. Names are as entered on each device and are not verified.`,
    { size: 8.5, color: MUTED },
  );

  w.finish();
  return doc.save();
}

function daysSince(iso: string) {
  const d = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
  return d === 0 ? "Less than a day" : `${d} day${d === 1 ? "" : "s"}`;
}

export function reportFileName(f: FindingDetail, v: Vehicle) {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return `${[slug(v.identifier || v.name), slug(f.title), new Date().toISOString().slice(0, 10)].filter(Boolean).join("_")}.pdf`;
}
