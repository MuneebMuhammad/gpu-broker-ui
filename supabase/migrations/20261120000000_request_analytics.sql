-- The original counters were smallint and the cost column was single precision.
alter table public.requests
  alter column user_message_count type bigint,
  alter column avg_agent_response_time_ms drop default,
  alter column avg_agent_response_time_ms type numeric,
  alter column total_input_tokens drop default,
  alter column total_input_tokens type bigint,
  alter column total_output_tokens drop default,
  alter column total_output_tokens type bigint,
  alter column total_cost_usd drop default,
  alter column total_cost_usd type numeric using total_cost_usd::numeric,
  add column response_time_turn_count bigint not null default 0,
  add column input_tokens_turn_count bigint not null default 0,
  add column output_tokens_turn_count bigint not null default 0,
  add column cost_turn_count bigint not null default 0;

create function public.update_request_chat_metrics()
returns trigger language plpgsql set search_path = '' as $$
begin
  -- A legacy assistant message has no metrics. SQL aggregates ignore its null
  -- samples while still counting the conversation's saved user messages.
  with messages as (
    select item->>'role' as role,
           case when item->>'role' = 'assistant' then item->'metrics' end as metrics
    from jsonb_array_elements(
      case when jsonb_typeof(new.chat_history) = 'array' then new.chat_history else '[]'::jsonb end
    ) as history(item)
  ), samples as (
    select role,
           (metrics->>'response_time_ms')::bigint as elapsed_ms,
           (metrics->>'input_tokens')::bigint as input_tokens,
           (metrics->>'output_tokens')::bigint as output_tokens,
           (metrics->>'cost_usd')::numeric as cost
    from messages
  )
  select count(*) filter (where role = 'user'), avg(elapsed_ms),
         sum(input_tokens), sum(output_tokens), sum(cost),
         count(elapsed_ms), count(input_tokens), count(output_tokens), count(cost)
    into new.user_message_count, new.avg_agent_response_time_ms,
         new.total_input_tokens, new.total_output_tokens, new.total_cost_usd,
         new.response_time_turn_count, new.input_tokens_turn_count,
         new.output_tokens_turn_count, new.cost_turn_count
    from samples;
  return new;
end;
$$;

create trigger update_request_chat_metrics
before insert or update of chat_history on public.requests
for each row execute function public.update_request_chat_metrics();

-- Run the same calculation for existing conversations without changing their revision.
update public.requests set chat_history = chat_history;

create function public.admin_request_metrics(p_page integer default 1)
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

  with totals as (
    select count(*) as request_count, coalesce(sum(user_message_count), 0) as messages,
           sum(avg_agent_response_time_ms * response_time_turn_count)
             / nullif(sum(response_time_turn_count), 0) as response_ms,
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
      from public.requests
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

revoke all on function public.update_request_chat_metrics() from public, anon, authenticated;
revoke all on function public.admin_request_metrics(integer) from public, anon;
grant execute on function public.admin_request_metrics(integer) to authenticated, service_role;
