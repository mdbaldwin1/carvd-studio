import { useEffect, useState } from "react";
import { supportRequest } from "../../api/admin";
import { Card } from "../../components/ui/card";

const measures = {
  customers: "Customers",
  activeLicenses: "Active licenses",
  activeDevices: "Active devices",
} as const;
type Summary = Record<keyof typeof measures, number>;

export default function AdminDashboardPage() {
  const [summary, setSummary] = useState<Summary>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    supportRequest<Summary>("/v1/admin/summary", { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setSummary(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  return (
    <>
      <h1>Administration overview</h1>
      {failed ? (
        <p role="alert">The support summary could not be loaded.</p>
      ) : summary ? (
        <dl className="workspace-metrics">
          {(Object.keys(measures) as (keyof Summary)[]).map((key) => (
            <Card key={key} className="p-5">
              <dt id={key}>{measures[key]}</dt>
              <dd aria-labelledby={key}>{summary[key]}</dd>
            </Card>
          ))}
        </dl>
      ) : (
        <p role="status">Loading support summary…</p>
      )}
    </>
  );
}
