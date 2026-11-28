import type { ValueView } from "@lomi/contracts";
import { useEffect, useRef, type ReactNode } from "react";

/** The version's parsed text with every verified quote marked; the selected one stands out. */
export function DocumentText(props: { text: string; values: ValueView[]; selected: string | null; onSelect: (id: string) => void }) {
  const { text, values, selected, onSelect } = props;
  const container = useRef<HTMLPreElement>(null);

  useEffect(() => {
    container.current?.querySelector("mark.active")?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [selected]);

  const ranges = values
    .filter((value) => value.evidenceStart !== null && value.evidenceEnd !== null)
    .map((value) => ({ id: value.id, start: value.evidenceStart ?? 0, end: value.evidenceEnd ?? 0 }))
    .sort((a, b) => a.start - b.start);

  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start < cursor) continue; // overlapping quotes: keep the first
    if (range.start > cursor) parts.push(text.slice(cursor, range.start));
    parts.push(
      <mark key={range.id} className={range.id === selected ? "active" : ""} onClick={() => onSelect(range.id)}>
        {text.slice(range.start, range.end)}
      </mark>,
    );
    cursor = range.end;
  }
  parts.push(text.slice(cursor));

  return (
    <pre ref={container} className="doc-text">
      {parts}
    </pre>
  );
}
