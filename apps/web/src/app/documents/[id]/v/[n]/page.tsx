"use client";

import { useParams } from "next/navigation";
import { DocumentDetailPage } from "@/DocumentDetail";

export default function Page() {
  const { id, n } = useParams<{ id: string; n: string }>();
  return <DocumentDetailPage key={`${id}:${n}`} id={decodeURIComponent(id)} version={Number(n)} />;
}
