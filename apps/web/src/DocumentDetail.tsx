"use client";

import type { DocumentDetail } from "@lomi/contracts";
import { useQuery } from "@tanstack/react-query";
import { Bug, ChevronDown, History, Loader2, RotateCw, Upload } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, inFlight, pollWhile } from "./api";
import { RetryDialog, UploadVersionDialog } from "./dialogs";
import { Activity } from "./Activity";
import { DocumentText } from "./DocumentText";
import { attentionOf, byAttention, humanize, timeAgo, type Attention } from "./format";
import { useNavigate } from "./route";
import { StatusBadge } from "./status";
import { ValueCard } from "./ValueCard";

export function DocumentDetailPage({ id, version }: { id: string; version: number | undefined }) {
  const navigate = useNavigate();
  const detail = useQuery({
    queryKey: ["document", id, version ?? "current"],
    queryFn: () => api.document(id, version),
    refetchInterval: (query) => pollWhile(query.state.data?.versions.some((v) => inFlight(v.status)) ?? false),
  });
  const [selected, setSelected] = useState<string | null>(null);
  const config = useQuery({ queryKey: ["config"], queryFn: api.config, staleTime: Infinity });

  if (detail.isLoading) {
    return (
      <div className="mx-auto grid max-w-7xl gap-4">
        <Skeleton className="h-8 w-80" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (detail.isError) {
    return (
      <Alert variant="destructive" className="mx-auto max-w-3xl">
        <AlertTitle>Could not load this document</AlertTitle>
        <AlertDescription>{detail.error.message}</AlertDescription>
      </Alert>
    );
  }
  const doc = detail.data;
  if (!doc) return null;

  return (
    <div className="mx-auto grid max-w-7xl gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-2">
          <h1 className="text-xl font-semibold">{doc.title}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{humanize(doc.type)}</Badge>
            <VersionPicker doc={doc} />
            <StatusBadge status={doc.version.status} />
            <span className="text-xs text-muted-foreground" title={new Date(doc.version.createdAt).toLocaleString()}>
              v{doc.version.number} uploaded by {doc.version.uploadedBy.name} · {timeAgo(doc.version.createdAt)}
            </span>
          </div>
        </div>
        {doc.version.isCurrent && (
          <UploadVersionDialog
            documentId={doc.id}
            title={doc.title}
            currentVersion={doc.currentVersionNumber}
            trigger={
              <Button variant="outline">
                <Upload data-icon="inline-start" /> Upload new version
              </Button>
            }
          />
        )}
      </div>

      {!doc.version.isCurrent && (
        <Alert>
          <History />
          <AlertTitle>Viewing v{doc.version.number}: read-only history</AlertTitle>
          <AlertDescription>
            Reviews on old versions are preserved but can't be changed.{" "}
            <button className="font-medium underline underline-offset-3" onClick={() => navigate({ page: "document", id: doc.id })}>
              Go to the current version (v{doc.currentVersionNumber})
            </button>
          </AlertDescription>
        </Alert>
      )}

      <Body doc={doc} selected={selected} onSelect={setSelected} />
      <Activity
        documentId={doc.id}
        refreshKey={`${doc.versions.map((v) => `${v.number}:${v.status}`).join(",")}:${doc.values.reduce((n, value) => n + value.reviews.length, 0)}`}
      />
      {config.data?.debugPanel && <Attempts documentId={doc.id} version={doc.version.number} status={doc.version.status} />}
    </div>
  );
}

function Body({ doc, selected, onSelect }: { doc: DocumentDetail; selected: string | null; onSelect: (id: string | null) => void }) {
  const status = doc.version.status;
  if (inFlight(status)) {
    return (
      <Alert>
        <Loader2 className="animate-spin" />
        <AlertTitle>{status === "queued" ? "Waiting for a worker" : "Extracting values with the LLM"}</AlertTitle>
        <AlertDescription>This page updates by itself when extraction finishes.</AlertDescription>
      </Alert>
    );
  }
  if (status === "failed") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Extraction failed</AlertTitle>
        <AlertDescription className="grid gap-3">
          <span>{doc.version.errorMessage ?? "Unknown error."}</span>
          {doc.version.isCurrent && (
            <RetryDialog
              documentId={doc.id}
              errorMessage={doc.version.errorMessage}
              trigger={
                <Button size="sm" variant="outline" className="w-fit">
                  <RotateCw data-icon="inline-start" /> Retry extraction
                </Button>
              }
            />
          )}
        </AlertDescription>
      </Alert>
    );
  }

  const values = [...doc.values].sort(byAttention);
  const count = (kind: Attention) => values.filter((value) => attentionOf(value) === kind).length;
  const toReview = count("changed") + count("gap") + count("pending");
  const warnings = values.filter((value) => value.warning !== null && value.reviewState === "pending").length;
  const firstDone = values.findIndex((value) => ["done", "carried"].includes(attentionOf(value)));

  return (
    <>
      <div
        className={`flex flex-wrap items-baseline gap-x-5 gap-y-1 rounded-2xl px-4 py-3 ring-1 ${
          toReview > 0 ? "bg-amber-50 ring-amber-200 dark:bg-amber-950/30 dark:ring-amber-900" : "bg-emerald-50 ring-emerald-200 dark:bg-emerald-950/30 dark:ring-emerald-900"
        }`}
      >
        <strong className={`text-base ${toReview > 0 ? "text-amber-800 dark:text-amber-300" : "text-emerald-800 dark:text-emerald-300"}`}>
          {toReview > 0 ? `${toReview} need your review` : "All values reviewed"}
        </strong>
        {count("changed") > 0 && <Fact>{count("changed")} changed since v{doc.version.number - 1}</Fact>}
        {count("gap") > 0 && <Fact>{count("gap")} gaps</Fact>}
        {warnings > 0 && <Fact>{warnings} warnings</Fact>}
        {count("carried") > 0 && <Fact>{count("carried")} carried over</Fact>}
        {count("done") > 0 && <Fact>{count("done")} reviewed</Fact>}
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-2">
        <div className="grid gap-3">
          {values.map((value, index) => (
            <div key={value.id} className="grid gap-3">
              {index === firstDone && firstDone > 0 && (
                <p className="mt-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">Reviewed</p>
              )}
              <ValueCard
                value={value}
                readOnly={!doc.version.isCurrent}
                selected={selected === value.id}
                onSelect={() => onSelect(selected === value.id ? null : value.id)}
              />
            </div>
          ))}
        </div>
        <Card className="lg:sticky lg:top-4">
          <CardHeader>
            <CardTitle>Document text · v{doc.version.number}</CardTitle>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[min(70vh,640px)] pr-3">
              <DocumentText text={doc.version.parsedText ?? ""} values={doc.values} selected={selected} onSelect={onSelect} />
            </ScrollArea>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

const Fact = ({ children }: { children: ReactNode }) => <span className="text-sm text-muted-foreground">{children}</span>;

function VersionPicker({ doc }: { doc: DocumentDetail }) {
  const navigate = useNavigate();
  if (doc.versions.length <= 1) return <Badge variant="secondary">v{doc.version.number}</Badge>;
  const items = [...doc.versions].reverse().map((v) => ({
    value: v.number,
    label: `v${v.number}${v.number === doc.currentVersionNumber ? " (current)" : ""} · ${v.status}`,
  }));
  return (
    <Select
      items={items}
      value={doc.version.number}
      onValueChange={(value) => {
        const n = Number(value);
        navigate(n === doc.currentVersionNumber ? { page: "document", id: doc.id } : { page: "document", id: doc.id, version: n });
      }}
    >
      <SelectTrigger size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Attempts({ documentId, version, status }: { documentId: string; version: number; status: string }) {
  const [open, setOpen] = useState(false);
  const attempts = useQuery({
    queryKey: ["attempts", documentId, version, status],
    queryFn: () => api.attempts(documentId, version),
    enabled: open,
  });
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Card size="sm">
        <CardHeader>
          <CollapsibleTrigger render={<Button variant="ghost" className="w-fit gap-2 text-muted-foreground" />}>
            <Bug /> Debug: extraction attempts for v{version}
            <ChevronDown className={`transition-transform ${open ? "rotate-180" : ""}`} />
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="grid gap-3">
            {attempts.isLoading && <Skeleton className="h-12 w-full" />}
            {attempts.data?.attempts.length === 0 && <p className="text-sm text-muted-foreground">No attempts yet.</p>}
            {attempts.data?.attempts.map((attempt) => (
              <div key={attempt.id} className="grid gap-2 rounded-xl border p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <strong>#{attempt.attemptNumber}</strong>
                  <Badge
                    className={
                      attempt.outcome === "succeeded"
                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                        : attempt.outcome === "running"
                          ? "bg-sky-500/10 text-sky-700 dark:text-sky-400"
                          : "bg-destructive/10 text-destructive"
                    }
                  >
                    {attempt.outcome}
                  </Badge>
                  <span className="text-muted-foreground">{attempt.model}</span>
                  <span className="text-muted-foreground">{new Date(attempt.createdAt).toLocaleTimeString()}</span>
                  {attempt.finishedAt && (
                    <span className="text-muted-foreground">
                      {((Date.parse(attempt.finishedAt) - Date.parse(attempt.createdAt)) / 1000).toFixed(1)}s
                    </span>
                  )}
                </div>
                {attempt.errorMessage && <p className="text-xs text-destructive">{attempt.errorMessage}</p>}
                {attempt.prompt && <RawBlock title="Prompt" text={attempt.prompt} />}
                {attempt.rawResponse && <RawBlock title="Raw response" text={prettyJson(attempt.rawResponse)} />}
              </div>
            ))}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}

function RawBlock({ title, text }: { title: string; text: string }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">{title}</summary>
      <pre className="mt-2 max-h-80 overflow-auto rounded-xl bg-muted p-3 font-mono text-xs whitespace-pre-wrap">{text}</pre>
    </details>
  );
}

function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
