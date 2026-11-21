create or replace function public.admin_request_metrics(p_page integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  page_size constant integer := 20;
  page_number integer := greatest(coalesce(p_page, 1), 1);
  dashboard jsonb;
begin
  -- The server checks the current admin profile before using its service key.
  -- Authenticated callers using the database API directly need the same role.
  if coalesce(auth.role(), '') <> 'service_role' and not exists (
    select 1 from public.users where user_id = auth.uid() and is_admin
  ) then
    raise insufficient_privilege using message = 'Administrator access required.';
  end if;

  with usage_rows as (
    select r.*, (total_input_tokens > 0 and total_output_tokens > 0 and total_cost_usd > 0) as eligible
    from public.requests r
  ), totals as (
    select count(*) as request_count, coalesce(sum(user_message_count), 0) as messages,
           count(*) filter (where eligible) as eligible_requests,
           sum(total_input_tokens) filter (where eligible) / nullif(sum(input_tokens_turn_count) filter (where eligible), 0) as reply_input,
           coalesce(sum(input_tokens_turn_count) filter (where eligible), 0) as input_replies,
           sum(total_output_tokens) filter (where eligible) / nullif(sum(output_tokens_turn_count) filter (where eligible), 0) as reply_output,
           coalesce(sum(output_tokens_turn_count) filter (where eligible), 0) as output_replies,
           sum(total_cost_usd) filter (where eligible) / nullif(sum(cost_turn_count) filter (where eligible), 0) as reply_cost,
           coalesce(sum(cost_turn_count) filter (where eligible), 0) as cost_replies,
           sum(avg_agent_response_time_ms * response_time_turn_count)
             / nullif(sum(response_time_turn_count), 0) as response_ms,
           avg(total_input_tokens) filter (where eligible) as avg_input_tokens, avg(total_output_tokens) filter (where eligible) as avg_output_tokens,
           avg(total_cost_usd) filter (where eligible) as avg_cost,
           sum(total_input_tokens) as input_tokens, sum(total_output_tokens) as output_tokens,
           sum(total_cost_usd) as cost,
           jsonb_build_object(
             'response_time', coalesce(sum(response_time_turn_count), 0),
             'input_tokens', coalesce(sum(input_tokens_turn_count), 0),
             'output_tokens', coalesce(sum(output_tokens_turn_count), 0),
             'cost', coalesce(sum(cost_turn_count), 0)
           ) as coverage,
           jsonb_build_object(
             'helpful', count(*) filter (where researcher_reaction is true),
             'unhelpful', count(*) filter (where researcher_reaction is false),
             'unrated', count(*) filter (where researcher_reaction is null)
           ) as researcher_reactions,
           jsonb_build_object(
             'helpful', count(*) filter (where admin_reaction is true),
             'unhelpful', count(*) filter (where admin_reaction is false),
             'unrated', count(*) filter (where admin_reaction is null)
           ) as admin_reactions
      from usage_rows
  ), configurations as (
    select config->>'instance' as instance, config->>'gpu' as gpu,
           (config->>'gpu_count')::numeric as gpu_count, count(*) as count
      from public.requests r
      cross join lateral (select r.agent_result->'gpu_configuration' as config) c
     where r.agent_result->>'status' = 'ready'
       and jsonb_typeof(config->'instance') = 'string' and jsonb_typeof(config->'gpu') = 'string'
       and jsonb_typeof(config->'gpu_count') = 'number' and (config->'gpu_count') > '0'::jsonb
     group by 1, 2, 3
  ), page_rows as (
    select request_id, request_state, researcher_reaction, admin_reaction, user_message_count,
           avg_agent_response_time_ms, total_input_tokens, total_output_tokens, total_cost_usd::text,
           jsonb_build_object(
             'response_time', response_time_turn_count, 'input_tokens', input_tokens_turn_count,
             'output_tokens', output_tokens_turn_count, 'cost', cost_turn_count
           ) as coverage, updated_at, created_at
      from public.requests
     order by updated_at desc nulls last, created_at desc, request_id
     limit page_size offset ((page_number - 1)::bigint * page_size)
  )
  select jsonb_build_object(
    'page', page_number, 'page_size', page_size, 'total_requests', t.request_count,
    'summary', jsonb_build_object(
      'user_message_count', t.messages, 'avg_agent_response_time_ms', t.response_ms,
      'avg_input_tokens', t.avg_input_tokens, 'avg_output_tokens', t.avg_output_tokens,
      'avg_cost_usd', t.avg_cost::text,
      'eligible_requests', t.eligible_requests,
      'reply_input', t.reply_input,
      'input_replies', t.input_replies,
      'reply_output', t.reply_output,
      'output_replies', t.output_replies,
      'reply_cost', t.reply_cost,
      'cost_replies', t.cost_replies,
      'total_input_tokens', t.input_tokens, 'total_output_tokens', t.output_tokens,
      'total_cost_usd', t.cost::text, 'coverage', t.coverage,
      'researcher_reactions', t.researcher_reactions, 'admin_reactions', t.admin_reactions
    ),
    'configurations', coalesce((select jsonb_agg(to_jsonb(c) order by c.count desc, c.instance, c.gpu, c.gpu_count)
                                from configurations c), '[]'::jsonb),
    'requests', coalesce((select jsonb_agg(to_jsonb(p) - 'updated_at' - 'created_at'
                              order by p.updated_at desc nulls last, p.created_at desc, p.request_id)
                            from page_rows p), '[]'::jsonb)
  ) into dashboard from totals t;
  return dashboard;
end;
$$;
