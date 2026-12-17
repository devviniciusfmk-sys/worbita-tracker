-- Local test transport only. No credential column, no public grants/policies.
create table if not exists tracker_private.meta_test_queue(
 pixel_id text not null, test_code text not null, event_id text not null,
 payload jsonb not null, state text not null default 'pending' check(state in ('pending','retry','delivered','failed')),
 attempts integer not null default 0, next_attempt_at timestamptz not null default now(), response jsonb,
 primary key(pixel_id,test_code,event_id)
);
alter table tracker_private.meta_test_queue enable row level security;
revoke all on tracker_private.meta_test_queue from public;
