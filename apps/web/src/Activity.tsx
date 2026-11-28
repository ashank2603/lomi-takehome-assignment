"use client";

import type { AuditEventView } from "@lomi/contracts";
import { useQuery } from "@tanstack/react-query";
import { Bot, Check, FileUp, Pencil, RotateCw, TriangleAlert, Upload } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "./api";
import { humanize, timeAgo } from "./format";

const ICON: Record<string, ReactNode> = {
  "document.uploaded": <FileUp />,
  "version.uploaded": <Upload />,
  "value.approved": <Check />,
  "value.corrected": <Pencil />,
  "extraction.retry_requested": <RotateCw />,
  "extraction.succeeded": <Bot />,
  "extraction.failed": <TriangleAlert />,
  "extraction.abandoned": <TriangleAlert />,
};

function describe(event: AuditEventView): ReactNode {
  const d = event.details;
  const v = event.versionNumber !== null ? `v${event.versionNumber}` : "";
  const field = event.fieldKey ? <strong>{humanize(event.fieldKey).toLowerCase()}</strong> : "a value";
  switch (event.action) {
    case "document.uploaded":
      return d.seed ? <>seeded the document ({v})</> : <>uploaded the document ({v})</>;
    case "version.uploaded":
      return <>uploaded {v}</>;
    case "value.approved":
      return (
        <>
          approved {field} in {v}
        </>
      );
    case "value.corrected":
      return (
        <>
          corrected {field} in {v}: “{String(d.extracted ?? "—")}” → “{String(d.corrected ?? "")}”{d.note ? ` (${String(d.note)})` : ""}
        </>
      );
    case "extraction.retry_requested":
      return <>retried extraction of {v}</>;
    case "extraction.succeeded":
      return (
        <>
          extracted {v}: {String(d.fields)} fields, {String(d.gaps)} gaps
          {Number(d.carriedOver) > 0 ? `, ${String(d.carriedOver)} reviews carried over from v${String(d.baseVersion)}` : ""}
        </>
      );
    case "extraction.failed":
      return (
        <>
          extraction of {v} failed: {String(d.error ?? "")}
        </>
      );
    case "extraction.abandoned":
      return (
        <>
          lost the worker for {v} (attempt {String(d.attempt)}); {d.outcome === "failed" ? "marked failed" : "requeued"}
        </>
      );
    default:
      return event.action;
  }
}

/** Who did what, when: the document's append-only audit trail. */
export function Activity({ documentId, refreshKey }: { documentId: string; refreshKey: string }) {
  const trail = useQuery({ queryKey: ["audit", documentId, refreshKey], queryFn: () => api.audit(documentId) });
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Activity</CardTitle>
        <CardDescription>Every upload, review and extraction outcome, newest first. This log cannot be edited.</CardDescription>
      </CardHeader>
      <CardContent>
        {trail.isLoading && <Skeleton className="h-16 w-full" />}
        <ol className="grid gap-3">
          {trail.data?.events.map((event) => (
            <li key={event.id} className="flex gap-3 text-sm">
              <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground [&_svg]:size-3.5">
                {ICON[event.action] ?? <Bot />}
              </span>
              <div className="min-w-0 flex-1">
                <span className="font-medium">{event.actor.name}</span> <span className="text-foreground/90">{describe(event)}</span>
                <div className="text-xs text-muted-foreground" title={new Date(event.createdAt).toLocaleString()}>
                  {timeAgo(event.createdAt)}
                  {event.actor.email ? ` · ${event.actor.email}` : ""}
                </div>
              </div>
            </li>
          ))}
          {trail.data?.events.length === 0 && <li className="text-sm text-muted-foreground">No activity yet.</li>}
        </ol>
      </CardContent>
    </Card>
  );
}
