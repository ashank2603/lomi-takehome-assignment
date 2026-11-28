"use client";

import type { ReactNode } from "react";
import { AlertCircle, FileClock, ListChecks, RotateCw, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { inFlight } from "./api";
import { useDocuments } from "./documents";
import { RetryDialog, UploadDocumentDialog, UploadVersionDialog } from "./dialogs";
import { humanize } from "./format";
import Link from "next/link";
import { href, useNavigate } from "./route";
import { StatusBadge } from "./status";

export function OverviewPage() {
  const navigate = useNavigate();
  const documents = useDocuments();
  const docs = documents.data?.documents ?? [];
  const rank = (doc: (typeof docs)[number]) =>
    doc.status === "failed" ? 0 : doc.status === "extracted" && doc.progress.pending > 0 ? 1 : inFlight(doc.status) ? 2 : 3;
  const rows = [...docs].sort((a, b) => rank(a) - rank(b));
  const toReview = docs.reduce((sum, doc) => sum + (doc.status === "extracted" ? doc.progress.pending : 0), 0);
  const extracting = docs.filter((doc) => inFlight(doc.status)).length;
  const failed = docs.filter((doc) => doc.status === "failed").length;

  return (
    <div className="mx-auto grid max-w-6xl gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Review queue</h1>
          <p className="text-sm text-muted-foreground">Every extracted value is checked by a person before it is trusted.</p>
        </div>
        <UploadDocumentDialog
          trigger={
            <Button>
              <Upload data-icon="inline-start" /> Upload document
            </Button>
          }
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat icon={<ListChecks />} label="Values to review" value={toReview} tone={toReview > 0 ? "text-amber-700 dark:text-amber-400" : ""} />
        <Stat icon={<FileClock />} label="Extracting" value={extracting} tone={extracting > 0 ? "text-sky-700 dark:text-sky-400" : ""} />
        <Stat icon={<AlertCircle />} label="Failed" value={failed} tone={failed > 0 ? "text-destructive" : ""} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Documents</CardTitle>
          <CardDescription>Needs attention first. Click a row to review.</CardDescription>
        </CardHeader>
        <CardContent>
          {documents.isError && <p className="text-sm text-destructive">Could not load documents: {documents.error.message}</p>}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Document</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-56">Review</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((doc) => {
                const total = doc.progress.pending + doc.progress.approved + doc.progress.corrected + doc.progress.carriedOver;
                const done = total - doc.progress.pending;
                return (
                  <TableRow key={doc.id} className="cursor-pointer" onClick={() => navigate({ page: "document", id: doc.id })}>
                    <TableCell className="max-w-72">
                      <Link href={href({ page: "document", id: doc.id })} className="font-medium hover:underline" onClick={(event) => event.stopPropagation()}>
                        {doc.title}
                      </Link>
                      {doc.status === "failed" && doc.errorMessage && (
                        <p className="truncate text-xs text-destructive" title={doc.errorMessage}>
                          {doc.errorMessage}
                        </p>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{humanize(doc.type)}</TableCell>
                    <TableCell>v{doc.currentVersionNumber}</TableCell>
                    <TableCell>
                      <StatusBadge status={doc.status} />
                    </TableCell>
                    <TableCell>
                      {doc.status === "extracted" && total > 0 ? (
                        <div className="grid gap-1">
                          <Progress value={(done / total) * 100} />
                          <span className={doc.progress.pending > 0 ? "text-xs font-medium text-amber-700 dark:text-amber-400" : "text-xs text-emerald-700 dark:text-emerald-400"}>
                            {doc.progress.pending > 0 ? `${doc.progress.pending} to review` : "All reviewed"}
                            {doc.progress.carriedOver > 0 && <span className="text-muted-foreground"> · {doc.progress.carriedOver} carried over</span>}
                          </span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right" onClick={(event) => event.stopPropagation()}>
                      <div className="flex justify-end gap-2">
                        {doc.status === "failed" && (
                          <RetryDialog
                            documentId={doc.id}
                            errorMessage={doc.errorMessage}
                            trigger={
                              <Button size="sm" variant="destructive">
                                <RotateCw data-icon="inline-start" /> Retry
                              </Button>
                            }
                          />
                        )}
                        <UploadVersionDialog
                          documentId={doc.id}
                          title={doc.title}
                          currentVersion={doc.currentVersionNumber}
                          trigger={
                            <Button size="sm" variant="outline">
                              New version
                            </Button>
                          }
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
              {rows.length === 0 && !documents.isLoading && (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                    No documents yet. Upload a PDF to start.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function Stat({ icon, label, value, tone }: { icon: ReactNode; label: string; value: number; tone: string }) {
  return (
    <Card size="sm">
      <CardContent className="flex items-center gap-3">
        <div className="flex size-9 items-center justify-center rounded-xl bg-muted text-muted-foreground [&_svg]:size-4">{icon}</div>
        <div>
          <div className={`text-2xl font-semibold tabular-nums ${tone}`}>{value}</div>
          <div className="text-xs text-muted-foreground">{label}</div>
        </div>
      </CardContent>
    </Card>
  );
}
