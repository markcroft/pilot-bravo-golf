import { useEffect, useRef, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import type { FindingSummary } from "@shared/types";
import { fmtDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

interface Props {
  /** Fetches the summary; the server regenerates it when its input has changed. */
  load: () => Promise<FindingSummary>;
  /** Changes whenever something the summary is built from may have changed, to fetch it again. */
  refreshKey: string;
  /** Shown when there's nothing to summarize yet. */
  emptyText: string;
  className?: string;
}

/** An AI-generated summary that refreshes itself after the record it describes changes. */
export function AiSummary({ load, refreshKey, emptyText, className }: Props) {
  const [data, setData] = useState<FindingSummary | null>(null);
  const [busy, setBusy] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const first = useRef(true);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    // The first fetch is immediate; later ones wait briefly so a burst of edits makes one request.
    const t = setTimeout(async () => {
      try {
        const d = await loadRef.current();
        if (!cancelled) setData(d);
      } catch (e) {
        if (!cancelled) setData((cur) => ({ summary: cur?.summary ?? null, generated_at: cur?.generated_at ?? null, error: (e as Error).message }));
      } finally {
        if (!cancelled) setBusy(false);
      }
    }, first.current ? 0 : 800);
    first.current = false;
    return () => { cancelled = true; clearTimeout(t); };
  }, [refreshKey]);

  return (
    <section className={cn("grid gap-1.5 rounded-md border bg-muted/40 p-3", className)} aria-live="polite" aria-busy={busy}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Sparkles className="size-3.5" />AI summary
        {busy && <Loader2 className="ml-auto size-3.5 animate-spin" aria-label="Updating summary" />}
      </div>
      {!data && busy ? (
        <p className="text-sm text-muted-foreground">Summarizing…</p>
      ) : data?.summary ? (
        <p className={cn("text-sm whitespace-pre-wrap", busy && "opacity-60")}>{data.summary}</p>
      ) : !data?.error ? (
        <p className="text-sm text-muted-foreground">{emptyText}</p>
      ) : null}
      {data?.error && <p className="text-xs text-destructive">{data.error}</p>}
      {data?.summary && data.generated_at && (
        <p className="text-[11px] text-muted-foreground">Generated {fmtDateTime(data.generated_at)}. AI can make mistakes; check the details and notes.</p>
      )}
    </section>
  );
}
