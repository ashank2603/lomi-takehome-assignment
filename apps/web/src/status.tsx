"use client";

import type { VersionStatus } from "@lomi/contracts";
import { CircleAlert, CircleCheck, CircleDashed, CircleDot, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { Attention } from "./format";

const STATUS_CLASS: Record<VersionStatus, string> = {
  queued: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  extracting: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  extracted: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  failed: "bg-destructive/10 text-destructive",
};

export function StatusBadge({ status, className }: { status: VersionStatus; className?: string }) {
  return (
    <Badge className={cn(STATUS_CLASS[status], className)}>
      {(status === "queued" || status === "extracting") && <Loader2 className="animate-spin" data-icon="inline-start" />}
      {status}
    </Badge>
  );
}

/** Small icon for the sidebar: what this document needs from the reviewer. */
export function DocumentStateIcon({ status, pending }: { status: VersionStatus; pending: number }) {
  if (status === "failed") return <CircleAlert className="text-destructive" />;
  if (status === "queued") return <CircleDashed className="text-sky-600 dark:text-sky-400" />;
  if (status === "extracting") return <Loader2 className="animate-spin text-sky-600 dark:text-sky-400" />;
  if (pending > 0) return <CircleDot className="text-amber-600 dark:text-amber-400" />;
  return <CircleCheck className="text-emerald-600 dark:text-emerald-400" />;
}

export const ATTENTION: Record<Attention, { label: string; badge: string; border: string }> = {
  changed: { label: "Changed", badge: "bg-amber-500/15 text-amber-800 dark:text-amber-300", border: "border-l-amber-500" },
  gap: { label: "Gap", badge: "bg-destructive/10 text-destructive", border: "border-l-destructive" },
  pending: { label: "Needs review", badge: "bg-sky-500/10 text-sky-700 dark:text-sky-300", border: "border-l-sky-500" },
  done: { label: "Reviewed", badge: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", border: "border-l-emerald-500" },
  carried: { label: "Carried over", badge: "bg-violet-500/10 text-violet-700 dark:text-violet-300", border: "border-l-violet-500" },
};
