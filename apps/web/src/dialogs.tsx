"use client";

import type { ValueView } from "@lomi/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactElement } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api } from "./api";
import { humanize } from "./format";
import { useNavigate } from "./route";

const typeLabel = (type: string) => humanize(type);

export function UploadDocumentDialog({ trigger }: { trigger: ReactElement }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<string | null>(null);
  const types = useQuery({ queryKey: ["document-types"], queryFn: api.documentTypes, staleTime: Infinity });
  const upload = useMutation({
    mutationFn: (form: FormData) => api.upload(form),
    onSuccess: (created) => {
      void client.invalidateQueries({ queryKey: ["documents"] });
      toast.success(`“${created.document.title}” uploaded`, { description: "Extraction has started." });
      setOpen(false);
      setType(null);
      navigate({ page: "document", id: created.document.id });
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!type) return;
    form.set("type", type);
    if (!form.get("title")) form.delete("title");
    upload.mutate(form);
  };

  const items = (types.data?.types ?? []).map((entry) => ({ value: entry.type, label: typeLabel(entry.type) }));

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) upload.reset();
      }}
    >
      <DialogTrigger render={trigger} />
      <DialogContent>
        <form onSubmit={submit} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Upload a document</DialogTitle>
            <DialogDescription>The upload returns immediately; values appear when extraction finishes.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label>Document type</Label>
            <Select items={items} value={type} onValueChange={(value) => setType(value as string | null)}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Choose a type" />
              </SelectTrigger>
              <SelectContent>
                {items.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {types.data && (
              <p className="text-xs text-muted-foreground">
                {type
                  ? `Extracts: ${types.data.types
                      .find((entry) => entry.type === type)
                      ?.fields.map((field) => humanize(field.field).toLowerCase())
                      .join(", ")}`
                  : "The type decides which fields are extracted."}
              </p>
            )}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="upload-title">Title (optional)</Label>
            <Input id="upload-title" name="title" placeholder="Defaults to the file name" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="upload-file">PDF</Label>
            <Input id="upload-file" name="file" type="file" accept="application/pdf" required />
          </div>
          {upload.error && <p className="text-sm text-destructive">{upload.error.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={upload.isPending || !type}>
              {upload.isPending ? "Uploading…" : "Upload"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function UploadVersionDialog(props: { documentId: string; title: string; currentVersion: number; trigger: ReactElement }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: (pdf: File) => api.uploadVersion(props.documentId, pdf),
    onSuccess: (created) => {
      void client.invalidateQueries();
      toast.success(`Version ${created.version.number} uploaded`, { description: "Re-extracting; unchanged reviews will carry over." });
      setOpen(false);
      setFile(null);
      navigate({ page: "document", id: props.documentId });
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) upload.reset();
      }}
    >
      <DialogTrigger render={props.trigger} />
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (file) upload.mutate(file);
          }}
        >
          <DialogHeader>
            <DialogTitle>Upload version {props.currentVersion + 1}</DialogTitle>
            <DialogDescription>
              A revised PDF for “{props.title}”. Values whose quoted evidence is unchanged keep their review; anything that changed goes back to
              review with the v{props.currentVersion} value beside it. Earlier versions stay available.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="version-file">PDF</Label>
            <Input
              id="version-file"
              type="file"
              accept="application/pdf"
              required
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </div>
          {upload.error && <p className="text-sm text-destructive">{upload.error.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={!file || upload.isPending}>
              {upload.isPending ? "Uploading…" : "Upload new version"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CorrectValueDialog({ value, trigger }: { value: ValueView; trigger: ReactElement }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const review = useMutation({
    mutationFn: (body: { value: string; note?: string }) => api.review(value.id, { decision: "correct", ...body }),
    onSuccess: () => {
      void client.invalidateQueries();
      toast.success(`${humanize(value.fieldKey)} corrected`);
      setOpen(false);
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const corrected = String(form.get("value") ?? "").trim();
    const note = String(form.get("note") ?? "").trim();
    review.mutate(note ? { value: corrected, note } : { value: corrected });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) review.reset();
      }}
    >
      <DialogTrigger render={trigger} />
      <DialogContent>
        <form onSubmit={submit} className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Correct {humanize(value.fieldKey).toLowerCase()}</DialogTitle>
            <DialogDescription>
              The correction is saved beside the extracted value; the original extraction is kept for the audit trail.
            </DialogDescription>
          </DialogHeader>
          {value.evidence && (
            <blockquote className="rounded-xl border-l-4 border-amber-400 bg-amber-50 px-3 py-2 font-mono text-xs whitespace-pre-wrap dark:bg-amber-950/30">
              {value.evidence}
            </blockquote>
          )}
          <div className="grid gap-2">
            <Label htmlFor="correct-value">Correct value</Label>
            <Input id="correct-value" name="value" defaultValue={value.trustedValue ?? value.value ?? ""} required autoFocus />
            {value.value !== null && <p className="text-xs text-muted-foreground">Extracted: {value.value}</p>}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="correct-note">Note (optional)</Label>
            <Textarea id="correct-note" name="note" placeholder="Why the extraction was wrong" rows={3} />
          </div>
          {review.error && <p className="text-sm text-destructive">{review.error.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={review.isPending}>
              {review.isPending ? "Saving…" : "Save correction"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RetryDialog({ documentId, errorMessage, trigger }: { documentId: string; errorMessage: string | null; trigger: ReactElement }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const retry = useMutation({
    mutationFn: () => api.retry(documentId),
    onSuccess: () => {
      void client.invalidateQueries();
      toast.success("Extraction queued again");
      setOpen(false);
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={trigger} />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Retry extraction?</AlertDialogTitle>
          <AlertDialogDescription>
            The last attempt failed{errorMessage ? `: ${errorMessage}` : "."} Retrying runs extraction again on the same PDF.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={retry.isPending} onClick={() => retry.mutate()}>
            {retry.isPending ? "Retrying…" : "Retry"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
