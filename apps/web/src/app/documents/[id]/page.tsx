"use client";

import { useParams } from "next/navigation";
import { DocumentDetailPage } from "@/DocumentDetail";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  return <DocumentDetailPage key={`${id}:current`} id={decodeURIComponent(id)} version={undefined} />;
}
