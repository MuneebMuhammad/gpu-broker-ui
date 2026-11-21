import { UsageCards } from "./usage-cards";
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import type {
  AdminMetricsDashboard,
  AdminMetricsRow,
} from "@/lib/admin-metrics-types";
import { STATUS, SUBMITTED_STATES, shortId } from "@/lib/broker";

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});

function usageMetrics(row: AdminMetricsRow | AdminMetricsDashboard["summary"]) {
  const cost = row.total_cost_usd;
  return [
    {
      label: "Avg. agent response time",
      value:
        row.avg_agent_response_time_ms === null
          ? null
          : `${number.format(row.avg_agent_response_time_ms)} ms`,
      covered: row.coverage.response_time,
    },
    {
      label: "Input tokens",
      value: row.total_input_tokens?.toLocaleString("en-US"),
      covered: row.coverage.input_tokens,
    },
    {
      label: "Output tokens",
      value: row.total_output_tokens?.toLocaleString("en-US"),
      covered: row.coverage.output_tokens,
    },
    {
      label: "Agent cost",
      value:
        cost == null ? null : (
          <span className="analytics-cost">{usd.format(Number(cost))}</span>
        ),
      covered: row.coverage.cost,
    },
  ];
}

function MeasuredValue({
  metric,
  replies,
}: {
  metric: ReturnType<typeof usageMetrics>[number];
  replies: number;
}) {
  if (metric.covered === 0 || metric.value == null) return "Unavailable";
  return (
    <>
      {metric.value}
      {metric.covered < replies && (
        <small className="metric-coverage">
          Partial · {number.format(metric.covered)} of {number.format(replies)}{" "}
          replies
        </small>
      )}
    </>
  );
}

function reaction(value: boolean | null) {
  return value === null ? "Unrated" : value ? "Helpful" : "Unhelpful";
}

export function RequestAnalytics({ data }: { data: AdminMetricsDashboard }) {
  const { summary, total_requests, requests, page, page_size, configurations } =
    data;
  const metrics = usageMetrics(summary);
  return (
    <div className="request-analytics">
      <div className="page-title-row">
        <div>
          <h1>Request analytics</h1>
          <p>
            Agent usage and recommendation feedback across drafts and submitted
            GPU requests.
          </p>
        </div>
      </div>
      <dl className="analytics-totals" aria-label="Agent usage summary">
        <div>
          <dt>GPU requests</dt>
          <dd>{number.format(total_requests)}</dd>
        </div>
        <div>
          <dt>User messages</dt>
          <dd>{number.format(summary.user_message_count)}</dd>
        </div>
        <div>
          <dt>{metrics[0].label}</dt>
          <dd>
            <MeasuredValue
              metric={metrics[0]}
              replies={summary.user_message_count}
            />
          </dd>
        </div>
      </dl>
      <UsageCards summary={summary} />
      <div className="analytics-breakdowns">
        <section aria-labelledby="configs-heading">
          <h2 id="configs-heading">Recommended configurations</h2>
          <p>Each request with a current recommendation counts once.</p>
          {configurations.length ? (
            <div className="analytics-table-wrap">
              <table className="analytics-breakdown-table">
                <caption className="sr-only">
                  Requests by recommended GPU configuration
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Instance</th>
                    <th scope="col">GPUs</th>
                    <th scope="col">Requests</th>
                  </tr>
                </thead>
                <tbody>
                  {configurations.map((config) => (
                    <tr
                      key={JSON.stringify([
                        config.instance,
                        config.gpu,
                        config.gpu_count,
                      ])}
                    >
                      <th scope="row">{config.instance}</th>
                      <td>
                        {config.gpu_count} × {config.gpu}
                      </td>
                      <td>{number.format(config.count)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="analytics-empty">No GPU recommendations yet.</p>
          )}
        </section>
        <section aria-labelledby="ratings-heading">
          <h2 id="ratings-heading">Recommendation feedback</h2>
          <p>Current ratings from researchers and admins.</p>
          <div className="analytics-table-wrap">
            <table className="analytics-breakdown-table">
              <caption className="sr-only">
                Number of requests by feedback and role
              </caption>
              <thead>
                <tr>
                  <th scope="col">Rating</th>
                  <th scope="col">Researcher</th>
                  <th scope="col">Admin</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["helpful", "Helpful"],
                    ["unhelpful", "Unhelpful"],
                    ["unrated", "Unrated"],
                  ] as const
                ).map(([key, label]) => (
                  <tr key={key}>
                    <th scope="row">{label}</th>
                    <td>{number.format(summary.researcher_reactions[key])}</td>
                    <td>{number.format(summary.admin_reactions[key])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      <section id="request-metrics" aria-labelledby="requests-heading">
        <div className="section-heading">
          <div>
            <h2 id="requests-heading">Usage by request</h2>
            <p>
              Ordered by last update. Costs reflect the agent’s model usage in
              USD.
            </p>
          </div>
        </div>
        {requests.length ? (
          <>
            <div
              className="requests-table-scroll"
              role="region"
              aria-label="Scrollable request metrics"
              tabIndex={0}
            >
              <table className="requests-table analytics-requests">
                <caption className="sr-only">
                  Usage and feedback for individual GPU requests
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Request</th>
                    <th scope="col">User messages</th>
                    {[
                      "Avg. agent response time",
                      "Input tokens",
                      "Output tokens",
                      "Agent cost",
                    ].map((label) => (
                      <th key={label} scope="col">
                        {label}
                      </th>
                    ))}
                    <th scope="col">Researcher feedback</th>
                    <th scope="col">Admin feedback</th>
                  </tr>
                </thead>
                <tbody>
                  {requests.map((row) => {
                    const status =
                      STATUS[row.request_state as keyof typeof STATUS];
                    const canReview = SUBMITTED_STATES.some(
                      (state) => state === row.request_state,
                    );
                    return (
                      <tr key={row.request_id}>
                        <th scope="row">
                          {canReview ? (
                            <Link
                              href={`/admin/requests/${row.request_id}`}
                              title={row.request_id}
                            >
                              {shortId(row.request_id)}
                            </Link>
                          ) : (
                            <span title={row.request_id}>
                              {shortId(row.request_id)}
                            </span>
                          )}
                          <small className="table-subtext">
                            {status?.label ?? "Unknown status"}
                          </small>
                        </th>
                        <td>{number.format(row.user_message_count)}</td>
                        {usageMetrics(row).map((metric) => (
                          <td key={metric.label}>
                            <MeasuredValue
                              metric={metric}
                              replies={row.user_message_count}
                            />
                          </td>
                        ))}
                        <td>{reaction(row.researcher_reaction)}</td>
                        <td>{reaction(row.admin_reaction)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="table-footer">
              <span>
                Showing {number.format((page - 1) * page_size + 1)}–
                {number.format((page - 1) * page_size + requests.length)} of{" "}
                {number.format(total_requests)} requests
              </span>
              <div>
                {page > 1 && (
                  <Link
                    href={`/admin/analytics?page=${page - 1}#request-metrics`}
                  >
                    <ArrowLeft size={13} /> Previous
                  </Link>
                )}
                {page * page_size < total_requests && (
                  <Link
                    href={`/admin/analytics?page=${page + 1}#request-metrics`}
                  >
                    Next <ArrowRight size={13} />
                  </Link>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="analytics-empty">
            {total_requests ? (
              <Link
                className="secondary-button"
                href="/admin/analytics#request-metrics"
              >
                Back to first page
              </Link>
            ) : (
              "Usage will appear here after the first saved conversation."
            )}
          </div>
        )}
      </section>
    </div>
  );
}
