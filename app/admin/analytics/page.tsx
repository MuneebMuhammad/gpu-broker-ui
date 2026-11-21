import { Suspense } from "react";
import type { Metadata } from "next";
import { adminPageContext } from "@/lib/admin";
import type { AdminMetricsDashboard } from "@/lib/admin-metrics-types";
import { RequestAnalytics } from "@/components/broker/request-analytics";

export const metadata: Metadata = { title: "GPU Broker · Request analytics" };
type SearchParams = Promise<{ page?: string | string[] }>;

async function Analytics({ searchParams }: { searchParams: SearchParams }) {
  const { supabase } = await adminPageContext();
  const { page: value } = await searchParams;
  const requested = typeof value === "string" ? Number(value) : 1;
  const page =
    Number.isInteger(requested) && requested > 0 && requested <= 2147483647
      ? requested
      : 1;
  const { data, error } = await supabase
    .rpc("admin_request_metrics", { p_page: page })
    .overrideTypes<AdminMetricsDashboard, { merge: false }>();
  if (error || !data || typeof data !== "object" || !("summary" in data))
    throw new Error("Request analytics could not be loaded.");
  return <RequestAnalytics data={data} />;
}

export default function AnalyticsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  return (
    <Suspense
      fallback={<div className="page-loading">Loading request analytics…</div>}
    >
      <Analytics searchParams={searchParams} />
    </Suspense>
  );
}
