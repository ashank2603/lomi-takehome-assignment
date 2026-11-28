"use client";

import { useParams, usePathname, useRouter } from "next/navigation";

export type Route = { page: "overview" } | { page: "document"; id: string; version?: number };

export const href = (route: Route) =>
  route.page === "overview"
    ? "/"
    : `/documents/${encodeURIComponent(route.id)}${route.version === undefined ? "" : `/v/${route.version}`}`;

/** The current route, derived from the URL. */
export function useRoute(): Route {
  const pathname = usePathname();
  const params = useParams<{ id?: string; n?: string }>();
  if (!pathname.startsWith("/documents/") || !params.id) return { page: "overview" };
  const id = decodeURIComponent(params.id);
  return params.n ? { page: "document", id, version: Number(params.n) } : { page: "document", id };
}

export function useNavigate(): (route: Route) => void {
  const router = useRouter();
  return (route) => router.push(href(route));
}
