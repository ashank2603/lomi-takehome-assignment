"use client";

import type { ValueView } from "@lomi/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, History, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { api } from "./api";
import { CorrectValueDialog } from "./dialogs";
import { attentionOf, gapText, humanize, reviewText, timeAgo, warningText } from "./format";
import { ATTENTION } from "./status";

export function ValueCard(props: { value: ValueView; readOnly: boolean; selected: boolean; onSelect: () => void }) {
  const { value, readOnly, selected, onSelect } = props;
  const client = useQueryClient();
  const approve = useMutation({
    mutationFn: () => api.review(value.id, { decision: "approve" }),
    onSuccess: () => {
      void client.invalidateQueries();
      toast.success(`${humanize(value.fieldKey)} ${value.value === null ? "confirmed missing" : "approved"}`);
    },
    onError: (error) => toast.error(error.message),
  });

  const attention = attentionOf(value);
  const style = ATTENTION[attention];
  const latest = value.reviews[value.reviews.length - 1];
  const label = attention === "done" ? (value.reviewState === "approved" ? "Approved" : "Corrected") : style.label;
  const warning = warningText(value.warning);
  const previousReview = value.previous?.reviews[value.previous.reviews.length - 1];

  return (
    <Card
      size="sm"
      onClick={onSelect}
      className={cn(
        "cursor-pointer border-l-4 transition-shadow",
        style.border,
        attention === "carried" || attention === "done" ? "opacity-90" : "",
        selected && "ring-2 ring-primary/60",
      )}
    >
      <CardContent className="grid gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{humanize(value.fieldKey)}</span>
          <Badge className={style.badge}>{label}</Badge>
        </div>

        {value.value === null ? (
          <div className="grid gap-1">
            <span className="text-base font-semibold text-destructive">No value</span>
            <span className="text-sm">{gapText(value.gapReason)}</span>
            {value.evidence && <Quote text={value.evidence} tone="rejected" />}
          </div>
        ) : (
          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-lg font-semibold">{value.trustedValue ?? value.value}</span>
              {latest?.decision === "correct" && value.reviewState !== "pending" && (
                <span className="text-xs text-muted-foreground line-through">extracted: {value.value}</span>
              )}
            </div>
            {value.evidence && <Quote text={value.evidence} tone="evidence" />}
          </div>
        )}

        {warning && value.reviewState === "pending" && (
          <div className="flex items-center gap-2 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-sm text-amber-800 dark:text-amber-300">
            <AlertTriangle className="size-4 shrink-0" /> {warning}
          </div>
        )}
        {latest?.decision === "correct" && latest.note && <p className="text-sm text-muted-foreground">Note: {latest.note}</p>}
        {latest && attention !== "carried" && (
          <p className="text-xs text-muted-foreground" title={new Date(latest.createdAt).toLocaleString()}>
            {latest.decision === "approve" ? "Approved" : "Corrected"} by {latest.reviewer.name} · {timeAgo(latest.createdAt)}
          </p>
        )}
        {attention === "carried" && latest && (
          <p className="text-xs text-muted-foreground">
            {latest.decision === "approve" ? "Approved" : "Corrected"} by {latest.reviewer.name} in v{value.previous?.versionNumber ?? "?"}, kept
            because the quoted evidence is unchanged in this version.
          </p>
        )}

        {value.previous && attention !== "carried" && (
          <div className="grid gap-1 rounded-xl bg-muted/60 p-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-1.5">
              <History className="size-3.5 text-muted-foreground" />
              <span className="text-muted-foreground">Previously in v{value.previous.versionNumber}:</span>
              <strong>{value.previous.trustedValue ?? value.previous.value ?? "no value"}</strong>
              <span className="text-muted-foreground">· {reviewText(previousReview)}</span>
            </div>
            {value.previous.evidence && <Quote text={value.previous.evidence} tone="previous" />}
          </div>
        )}

        {!readOnly && (
          <div className="flex flex-wrap gap-2 pt-1" onClick={(event) => event.stopPropagation()}>
            <Button size="sm" disabled={approve.isPending} onClick={() => approve.mutate()}>
              <Check data-icon="inline-start" /> {value.value === null ? "Confirm missing" : "Approve"}
            </Button>
            <CorrectValueDialog
              value={value}
              trigger={
                <Button size="sm" variant="outline">
                  <Pencil data-icon="inline-start" /> Correct
                </Button>
              }
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Quote({ text, tone }: { text: string; tone: "evidence" | "rejected" | "previous" }) {
  return (
    <blockquote
      title={tone === "rejected" ? "Rejected: not found in the document text" : "Source quote"}
      className={cn(
        "rounded-lg border-l-4 px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap",
        tone === "evidence" && "border-amber-400 bg-amber-50 dark:bg-amber-950/30",
        tone === "rejected" && "border-destructive bg-destructive/5 line-through",
        tone === "previous" && "border-border bg-background",
      )}
    >
      {text}
    </blockquote>
  );
}
