import { useEffect, useState } from "react";
import { DocumentDetailPage } from "./DocumentDetail.js";
import { DocumentListPage } from "./DocumentList.js";

export type Route = { page: "list" } | { page: "document"; id: string; version?: number };

function parse(hash: string): Route {
  const match = /^#\/documents\/([^/]+)(?:\/v\/(\d+))?/.exec(hash);
  if (!match?.[1]) return { page: "list" };
  const id = decodeURIComponent(match[1]);
  return match[2] ? { page: "document", id, version: Number(match[2]) } : { page: "document", id };
}

export const href = (route: Route) =>
  route.page === "list"
    ? "#/"
    : `#/documents/${encodeURIComponent(route.id)}${route.version === undefined ? "" : `/v/${route.version}`}`;

export function App() {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parse(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  return (
    <div className="shell">
      <header className="topbar">
        <a href="#/" className="brand">
          Lomi <span>document review</span>
        </a>
      </header>
      <main>
        {route.page === "list" ? (
          <DocumentListPage />
        ) : (
          <DocumentDetailPage key={`${route.id}:${route.version ?? "current"}`} id={route.id} version={route.version} />
        )}
      </main>
    </div>
  );
}
