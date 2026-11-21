export type MetricCoverage = {
  response_time: number;
  input_tokens: number;
  output_tokens: number;
  cost: number;
};

type UsageMetrics = {
  user_message_count: number;
  avg_agent_response_time_ms: number | null;
  total_input_tokens: number | null;
  total_output_tokens: number | null;
  total_cost_usd: string | null;
  coverage: MetricCoverage;
};

export type AdminMetricsRow = UsageMetrics & {
  request_id: string;
  request_state: number | null;
  researcher_reaction: boolean | null;
  admin_reaction: boolean | null;
};

type Reactions = { helpful: number; unhelpful: number; unrated: number };

export type AdminMetricsDashboard = {
  page: number;
  page_size: number;
  total_requests: number;
  summary: UsageMetrics & {
    eligible_requests: number;
    reply_input: number | null;
    input_replies: number;
    reply_output: number | null;
    output_replies: number;
    reply_cost: number | null;
    cost_replies: number;
    avg_input_tokens: number | null;
    avg_output_tokens: number | null;
    avg_cost_usd: string | null;
    researcher_reactions: Reactions;
    admin_reactions: Reactions;
  };
  configurations: {
    instance: string;
    gpu: string;
    gpu_count: number;
    count: number;
  }[];
  requests: AdminMetricsRow[];
};
