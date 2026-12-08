import { useEffect, useId, useState, type ReactNode } from "react";
import {
  errorMessage,
  supportRequest,
  type Page,
  type Search,
  type SupportPath,
} from "../../api/admin";
import { Button } from "../ui/button";

export function useSupportRead<T>(
  path: SupportPath,
  body?: string,
  revision = 0,
) {
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{
    path: SupportPath;
    body?: string;
    revision: number;
    retry: number;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const identity = { path, body, revision, retry };
    supportRequest<T>(path, {
      signal: controller.signal,
      ...(body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          }
        : {}),
    })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ ...identity, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setResult({ ...identity, error: errorMessage(error) });
      });
    return () => controller.abort();
  }, [path, body, revision, retry]);
  const current =
    result?.path === path &&
    result.body === body &&
    result.revision === revision &&
    result.retry === retry
      ? result
      : undefined;
  return {
    data: current?.data,
    error: current?.error,
    retry: () => setRetry((n) => n + 1),
  };
}

export function ReadState({
  error,
  retry,
}: {
  error?: string;
  retry: () => void;
}) {
  return error ? (
    <>
      <p role="alert">{error}</p>
      <Button variant="outline" onClick={retry}>
        Try again
      </Button>
    </>
  ) : (
    <p role="status">Loading records…</p>
  );
}
export function SupportRecords<T extends { id: string }>({
  title,
  path,
  search,
  revision,
  empty,
  children,
}: {
  title: string;
  path: SupportPath;
  search?: Search;
  revision?: number;
  empty: string;
  children: (record: T) => ReactNode;
}) {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors[cursors.length - 1];
  const heading = useId();
  const target: SupportPath = search
    ? "/v1/admin/customers/search"
    : cursor
      ? `${path}?cursor=${encodeURIComponent(cursor)}`
      : path;
  const query = useSupportRead<Page<T>>(
    target,
    search
      ? JSON.stringify({ ...search, ...(cursor ? { cursor } : {}) })
      : undefined,
    revision,
  );
  const next = query.data?.nextCursor;
  return (
    <section className="support-section" aria-labelledby={heading}>
      <h2 id={heading}>{title}</h2>
      {query.data ? (
        query.data.items.length ? (
          <ul className="support-records">
            {query.data.items.map((item) => (
              <li key={item.id}>{children(item)}</li>
            ))}
          </ul>
        ) : (
          <p>{empty}</p>
        )
      ) : (
        <ReadState {...query} />
      )}
      {(cursors.length > 1 || next) && (
        <div className="support-buttons" aria-label={title + " pages"}>
          <Button
            variant="outline"
            disabled={cursors.length === 1}
            onClick={() => setCursors((stack) => stack.slice(0, -1))}
          >
            Previous page
          </Button>
          <span>Page {cursors.length}</span>
          <Button
            variant="outline"
            disabled={!next}
            onClick={() => {
              if (next) setCursors((stack) => [...stack, next]);
            }}
          >
            Next page
          </Button>
        </div>
      )}
    </section>
  );
}
export function RecordFields({ fields }: { fields: [string, ReactNode][] }) {
  return (
    <dl className="support-fields">
      {fields
        .filter(([, value]) => value != null)
        .map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}
// Imported display names sometimes contain the customer's address.
export function customerName(name: string | undefined) {
  return name?.includes("@") ? undefined : name;
}
export function when(value: string | null) {
  return value ? (
    <time dateTime={value}>{new Date(value).toLocaleString()}</time>
  ) : null;
}
