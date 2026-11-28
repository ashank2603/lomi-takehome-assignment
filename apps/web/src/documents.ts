"use client";

import { useQuery } from "@tanstack/react-query";
import { api, inFlight, pollWhile } from "./api";

/** Shared list query: the sidebar and the overview read the same cache entry. */
export function useDocuments() {
  return useQuery({
    queryKey: ["documents"],
    queryFn: api.documents,
    refetchInterval: (query) => pollWhile(query.state.data?.documents.some((doc) => inFlight(doc.status)) ?? false),
  });
}
