"use client";

import { useState } from "react";
import type { AdminMetricsDashboard } from "@/lib/admin-metrics-types";

const tokens = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});

export function UsageCards({
  summary: s,
}: {
  summary: AdminMetricsDashboard["summary"];
}) {
  const [mode, setMode] = useState("request");
  const total = mode === "total";
  const reply = mode === "reply";
  const cards = [
    {
      label: "Input tokens",
      value: total
        ? s.total_input_tokens
        : reply
          ? s.reply_input
          : s.avg_input_tokens,
      replies: s.input_replies,
      measured: s.coverage.input_tokens,
    },
    {
      label: "Output tokens",
      value: total
        ? s.total_output_tokens
        : reply
          ? s.reply_output
          : s.avg_output_tokens,
      replies: s.output_replies,
      measured: s.coverage.output_tokens,
    },
    {
      label: "Agent cost",
      value: total ? s.total_cost_usd : reply ? s.reply_cost : s.avg_cost_usd,
      replies: s.cost_replies,
      measured: s.coverage.cost,
    },
  ];
  return (
    <section aria-label="Token usage and cost">
      <label className="usage-selector">
        Token and cost metrics
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="total">Total</option>
          <option value="reply">Average per user reply</option>
          <option value="request">Average per GPU request</option>
        </select>
      </label>
      <dl className="analytics-totals" aria-live="polite">
        {cards.map((card) => (
          <div key={card.label}>
            <dt>{card.label}</dt>
            <dd>
              {card.value == null ? (
                "Unavailable"
              ) : card.label === "Agent cost" ? (
                <span className="analytics-cost">
                  {usd.format(Number(card.value))}
                </span>
              ) : (
                tokens.format(Number(card.value))
              )}
              {/* <small className="metric-coverage">
                {total
                  ? `${card.measured} of ${s.user_message_count} replies measured`
                  : reply
                    ? `${card.replies} measured replies across ${s.eligible_requests} eligible requests`
                    : `${s.eligible_requests} eligible GPU requests`}
              </small> */}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
