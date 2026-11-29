import type { Category, FindingDetail, FindingEvent, FindingStatus, Severity } from "@shared/types";
import { categoryLabel, severityLabel, statusLabel } from "@/lib/format";

export interface HistoryLine {
  id: string;
  at: string;
  actor: string;
  /** One-line summary, e.g. "Status changed from Open to Repaired". */
  summary: string;
  /** Longer text that belongs with the event (a note's body, new details). */
  body?: string;
}

const status = (v: string | null) => (v ? statusLabel[v as FindingStatus] ?? v : "");
const severity = (v: string | null) => (v ? severityLabel[v as Severity] ?? v : "");
const category = (v: string | null) => (v ? categoryLabel(v as Category) : "");

function change(label: string, from: string, to: string) {
  return from ? `${label} changed from ${from} to ${to}` : `${label} set to ${to}`;
}

/** Turns a finding's raw events into readable lines, oldest first. */
export function historyLines(d: FindingDetail): HistoryLine[] {
  const photoNo = new Map(d.photos.map((p, i) => [p.id, i + 1]));
  return d.events.map((e: FindingEvent) => {
    const base = { id: e.id, at: e.created_at, actor: e.actor };
    switch (e.type) {
      case "created":
        return { ...base, summary: `Finding logged${e.to_value ? ` with ${severity(e.to_value)} severity` : ""}` };
      case "status":
        return { ...base, summary: e.from_value ? change("Status", status(e.from_value), status(e.to_value)) : `Marked ${status(e.to_value)}` };
      case "severity":
        return { ...base, summary: change("Severity", severity(e.from_value), severity(e.to_value)) };
      case "category":
        return { ...base, summary: change("Type", category(e.from_value), category(e.to_value)) };
      case "title":
        return { ...base, summary: `Title changed from “${e.from_value ?? ""}” to “${e.to_value ?? ""}”` };
      case "description":
        return { ...base, summary: e.to_value ? "Details updated" : "Details cleared", body: e.to_value || undefined };
      case "photo_added": {
        const n = e.to_value ? photoNo.get(e.to_value) : undefined;
        return { ...base, summary: n ? `Photo ${n} added` : "Photo added (since deleted)" };
      }
      case "photo_removed":
        return { ...base, summary: "Photo deleted" };
      case "note_added":
        return { ...base, summary: "Note added", body: e.to_value ?? "" };
      case "note_removed":
        return { ...base, summary: "Note deleted", body: e.from_value ?? "" };
      default:
        return { ...base, summary: String(e.type) };
    }
  });
}
