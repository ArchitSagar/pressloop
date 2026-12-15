-- RLS and rule check for migrations 10 (Gmail drafts) and 11 (vendor step links).
-- Run against the live TEST project with the SQL editor or psql as the postgres role:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f tools/rls-check.sql
-- Everything runs inside one transaction that is rolled back at the end, so no row remains.
-- Every check prints "PASS <name>". A failed check stops the script with "FAIL <name>".
-- It needs migrations 01 to 11 applied. It creates its own tenants and users inside the transaction.
begin;

create temp table results (name text);
grant all on results to public;

create function pg_temp.pass(n text) returns void language plpgsql as $$ begin insert into results values (n); raise notice 'PASS %', n; end $$;
create function pg_temp.fail(n text) returns void language plpgsql as $$ begin raise exception 'FAIL %', n; end $$;
-- runs a statement and expects it to raise
create function pg_temp.denied(n text, stmt text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then perform pg_temp.pass(n); return; end;
  perform pg_temp.fail(n);
end $$;
-- runs a statement and expects it to change exactly `want` rows
create function pg_temp.rows(n text, stmt text, want int) returns void language plpgsql as $$
declare got int;
begin
  execute stmt; get diagnostics got = row_count;
  if got = want then perform pg_temp.pass(n); else raise exception 'FAIL % (rows %, wanted %)', n, got, want; end if;
end $$;
create function pg_temp.eq(n text, got text, want text) returns void language plpgsql as $$
begin if got is not distinct from want then perform pg_temp.pass(n); else raise exception 'FAIL % (got %, wanted %)', n, got, want; end if; end $$;
grant execute on all functions in schema pg_temp to public;

-- ---------- fixtures (as the table owner) ----------
insert into tenants (id, key, name) values
  ('a0000000-0000-0000-0000-00000000000a', 'rls-a', 'Tenant A Print'), ('b0000000-0000-0000-0000-00000000000b', 'rls-b', 'Tenant B Print');
insert into auth.users (id, email) values
  ('a1000000-0000-0000-0000-000000000001', 'owner-a@rls.test'), ('a2000000-0000-0000-0000-000000000002', 'staff-a@rls.test'), ('b1000000-0000-0000-0000-000000000001', 'owner-b@rls.test');
insert into tenant_members (tenant_id, user_id, role) values
  ('a0000000-0000-0000-0000-00000000000a', 'a1000000-0000-0000-0000-000000000001', 'owner'),
  ('a0000000-0000-0000-0000-00000000000a', 'a2000000-0000-0000-0000-000000000002', 'staff'),
  ('b0000000-0000-0000-0000-00000000000b', 'b1000000-0000-0000-0000-000000000001', 'owner');
insert into vendors (id, tenant_id, key, name, type, email) values
  ('a3000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'va', 'VENDOR ONE', 'carton', 'one@v.test'),
  ('a3000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-00000000000a', 'vb', 'VENDOR TWO', 'carton', 'two@v.test'),
  ('a3000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-00000000000a', 'vl', 'LABEL VENDOR', 'label', 'l@v.test'),
  ('b3000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000b', 'vx', 'OTHER TENANT VENDOR', 'carton', 'x@v.test');
insert into customers (id, tenant_id, key, name, parser) values ('a4000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'cust', 'SECRET CUSTOMER LIMITED', 'p');
insert into items (id, tenant_id, customer_id, code, type, description) values
  ('a5000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'a4000000-0000-0000-0000-000000000001', 'PIC1', 'carton', 'Carton one'),
  ('a5000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-00000000000a', 'a4000000-0000-0000-0000-000000000001', 'LAB1', 'label', 'Label one');
insert into purchase_orders (id, tenant_id, customer_id, po_number, po_date) values ('a6000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'a4000000-0000-0000-0000-000000000001', 'PO-RLS-1', current_date);
insert into po_items (id, tenant_id, po_id, item_id, sr_no, qty, po_rate, stage, assigned_vendor_id) values
  ('a7000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'a6000000-0000-0000-0000-000000000001', 'a5000000-0000-0000-0000-000000000001', 1, 1000, 12.5, 'in_production', 'a3000000-0000-0000-0000-000000000001'),
  ('a7000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-00000000000a', 'a6000000-0000-0000-0000-000000000001', 'a5000000-0000-0000-0000-000000000001', 2, 500, 12.5, 'in_production', 'a3000000-0000-0000-0000-000000000001'),
  ('a7000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-00000000000a', 'a6000000-0000-0000-0000-000000000001', 'a5000000-0000-0000-0000-000000000002', 3, 800, 0.3, 'in_production', 'a3000000-0000-0000-0000-000000000003');

-- ---------- migration 10: outbox ----------
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"a1000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

insert into email_outbox (id, tenant_id, kind, to_email, subject, body_html, status, delivery_mode, gmail_draft_id, app_rev)
  values ('a8000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-00000000000a', 'quote_request', 'one@v.test', 'Quote', '<p>x</p>', 'draft_requested', 'gmail_draft', 'FORGED', 9);
select pg_temp.eq('owner creates a draft_requested row, forged gmail ids are wiped', (select coalesce(gmail_draft_id, 'none') || '/' || app_rev from email_outbox where id = 'a8000000-0000-0000-0000-000000000001'), 'none/0');
select pg_temp.denied('owner cannot create a row already in gmail_draft', $$insert into email_outbox (tenant_id, kind, to_email, subject, body_html, status, delivery_mode) values ('a0000000-0000-0000-0000-00000000000a','other','a@b.c','s','b','gmail_draft','gmail_draft')$$);
select pg_temp.denied('owner cannot write gmail_draft_id', $$update email_outbox set gmail_draft_id = 'X' where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.denied('owner cannot write synced_rev', $$update email_outbox set synced_rev = 5 where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.denied('owner cannot send before the bridge made the draft', $$update email_outbox set status = 'send_requested' where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.rows('owner edits the subject while draft_requested', $$update email_outbox set subject = 'Quote 2' where id = 'a8000000-0000-0000-0000-000000000001'$$, 1);
select pg_temp.eq('an app edit bumps app_rev', (select app_rev::text from email_outbox where id = 'a8000000-0000-0000-0000-000000000001'), '1');

reset role;
-- the bridge (service role) moves it on, with no signed-in user
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
set local role service_role;
update email_outbox set status = 'gmail_draft', gmail_draft_id = 'draft-1', gmail_thread_id = 'thr-1', synced_rev = 1 where id = 'a8000000-0000-0000-0000-000000000001';
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a2000000-0000-0000-0000-000000000002', true);
select pg_temp.denied('staff cannot send', $$update email_outbox set status = 'send_requested' where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.denied('staff cannot cancel', $$update email_outbox set status = 'cancelled' where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.denied('staff cannot create drafts', $$insert into email_outbox (tenant_id, kind, to_email, subject, body_html, status, delivery_mode) values ('a0000000-0000-0000-0000-00000000000a','other','a@b.c','s','b','draft_requested','gmail_draft')$$);

select set_config('request.jwt.claim.sub', 'b1000000-0000-0000-0000-000000000001', true);
select pg_temp.eq('tenant B cannot read tenant A outbox', (select count(*)::text from email_outbox), '0');
select pg_temp.rows('tenant B cannot update tenant A outbox', $$update email_outbox set subject = 'hijack' where id = 'a8000000-0000-0000-0000-000000000001'$$, 0);

select set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-000000000001', true);
select pg_temp.denied('illegal move gmail_draft to approved', $$update email_outbox set status = 'approved' where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.denied('mark as sent needs sent_via gmail_manual', $$update email_outbox set status = 'sent', sent_at = now() where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.denied('status and text cannot change in one step', $$update email_outbox set status = 'send_requested', subject = 'sneaky' where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.rows('owner edits while gmail_draft', $$update email_outbox set to_email = 'new@v.test' where id = 'a8000000-0000-0000-0000-000000000001'$$, 1);
select pg_temp.rows('owner requests send', $$update email_outbox set status = 'send_requested' where id = 'a8000000-0000-0000-0000-000000000001'$$, 1);
select pg_temp.eq('send_requested_at is stamped by the guard', (select (send_requested_at is not null)::text from email_outbox where id = 'a8000000-0000-0000-0000-000000000001'), 'true');
select pg_temp.denied('no edits once send is requested', $$update email_outbox set subject = 'late' where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.rows('owner undoes the send', $$update email_outbox set status = 'gmail_draft' where id = 'a8000000-0000-0000-0000-000000000001'$$, 1);

reset role;
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
update email_outbox set conflict = '{"to":"a@b.c","subject":"x","body_html":"y"}' where id = 'a8000000-0000-0000-0000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-000000000001', true);
select pg_temp.denied('send is blocked while a conflict exists', $$update email_outbox set status = 'send_requested' where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.denied('the app cannot invent a conflict', $$update email_outbox set conflict = '{"x":1}' where id = 'a8000000-0000-0000-0000-000000000001'$$);
select pg_temp.rows('owner clears a conflict (keeps the Gmail copy)', $$update email_outbox set conflict = null where id = 'a8000000-0000-0000-0000-000000000001'$$, 1);
select pg_temp.rows('owner marks it as sent via Gmail', $$update email_outbox set status = 'sent', sent_via = 'gmail_manual', sent_at = now() where id = 'a8000000-0000-0000-0000-000000000001'$$, 1);
select pg_temp.rows('a sent row is final (no row is updatable)', $$update email_outbox set status = 'gmail_draft' where id = 'a8000000-0000-0000-0000-000000000001'$$, 0);

-- the older reminder approve and cancel paths still work
insert into email_outbox (id, tenant_id, kind, to_email, subject, body_html, status) values
  ('a8000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-00000000000a', 'chase', 'one@v.test', 'Chase', '<p>c</p>', 'draft'),
  ('a8000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-00000000000a', 'chase', 'one@v.test', 'Chase 2', '<p>c</p>', 'draft');
select pg_temp.rows('legacy approve still works', $$update email_outbox set status = 'approved', approved_at = now() where id = 'a8000000-0000-0000-0000-000000000002'$$, 1);
select pg_temp.rows('legacy cancel still works', $$update email_outbox set status = 'cancelled' where id = 'a8000000-0000-0000-0000-000000000003'$$, 1);

reset role;
set local role anon;
select pg_temp.denied('anon cannot read the outbox', $$select 1 from email_outbox$$);
reset role;

-- ---------- migration 11: vendor step tokens ----------
create temp table tok (name text primary key, hash text);
grant all on tok to public;
insert into tok select n, encode(sha256(convert_to('rls-token-' || n, 'UTF8')), 'hex') from unnest(array['s1','s1b','cut','lbl','dispatch','sess','expired','otherv','forged','late']) n;
create function pg_temp.h(n text) returns text language sql as $$ select hash from tok where name = n $$;
grant execute on function pg_temp.h(text) to public;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-000000000001', true);
insert into vendor_step_tokens (tenant_id, token_hash, kind, vendor_id, item_id, step, expires_at) values
  ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('s1'), 'step', 'a3000000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-000000000001', 'Paper OK', now() + interval '14 days'),
  ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('s1b'), 'step', 'a3000000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-000000000001', 'Paper OK', now() + interval '14 days'),
  ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('cut'), 'step', 'a3000000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-000000000002', 'Cutting', now() + interval '14 days'),
  ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('lbl'), 'step', 'a3000000-0000-0000-0000-000000000003', 'a7000000-0000-0000-0000-000000000003', 'Printed', now() + interval '14 days'),
  ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('dispatch'), 'step', 'a3000000-0000-0000-0000-000000000003', 'a7000000-0000-0000-0000-000000000003', 'Dispatch', now() + interval '14 days'),
  ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('sess'), 'session', 'a3000000-0000-0000-0000-000000000001', null, null, now() + interval '14 days'),
  ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('otherv'), 'step', 'a3000000-0000-0000-0000-000000000002', 'a7000000-0000-0000-0000-000000000001', 'Paper OK', now() + interval '14 days');
select pg_temp.pass('owner creates step and session tokens');
select pg_temp.denied('a token valid for 30 days is refused', $$insert into vendor_step_tokens (tenant_id, token_hash, kind, vendor_id, item_id, step, expires_at) values ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('forged'), 'step', 'a3000000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-000000000001', 'Printed', now() + interval '30 days')$$);
select pg_temp.denied('a token created already used is refused', $$insert into vendor_step_tokens (tenant_id, token_hash, kind, vendor_id, item_id, step, expires_at, used_at) values ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('forged'), 'step', 'a3000000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-000000000001', 'Printed', now() + interval '1 day', now())$$);
select pg_temp.denied('a step token needs an item and step', $$insert into vendor_step_tokens (tenant_id, token_hash, kind, vendor_id, expires_at) values ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('forged'), 'step', 'a3000000-0000-0000-0000-000000000001', now() + interval '1 day')$$);
select pg_temp.denied('a token cannot point at another tenant vendor', $$insert into vendor_step_tokens (tenant_id, token_hash, kind, vendor_id, expires_at) values ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('forged'), 'session', 'b3000000-0000-0000-0000-000000000001', now() + interval '1 day')$$);
select pg_temp.denied('the hash column is not readable by users', $$select token_hash from vendor_step_tokens$$);
select pg_temp.eq('owner can read token metadata', (select count(*)::text from (select id, step, used_at from vendor_step_tokens) q), '7');
select pg_temp.denied('users cannot update tokens', $$update vendor_step_tokens set used_at = null$$);
select pg_temp.denied('users cannot remove tokens', $$delete from vendor_step_tokens$$);
select pg_temp.denied('users cannot run the commit function', $$select vendor_step_commit('x', null, 'x')$$);
select pg_temp.denied('users cannot run the lookup function', $$select vendor_step_lookup('x')$$);

select set_config('request.jwt.claim.sub', 'a2000000-0000-0000-0000-000000000002', true);
select pg_temp.denied('staff cannot create tokens', $$insert into vendor_step_tokens (tenant_id, token_hash, kind, vendor_id, expires_at) values ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('forged'), 'session', 'a3000000-0000-0000-0000-000000000001', now() + interval '1 day')$$);
select set_config('request.jwt.claim.sub', 'b1000000-0000-0000-0000-000000000001', true);
select pg_temp.eq('tenant B sees no tokens of tenant A', (select count(*)::text from vendor_step_tokens), '0');
select pg_temp.denied('tenant B cannot create a token for tenant A', $$insert into vendor_step_tokens (tenant_id, token_hash, kind, vendor_id, expires_at) values ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('forged'), 'session', 'a3000000-0000-0000-0000-000000000001', now() + interval '1 day')$$);
reset role;

set local role anon;
select pg_temp.denied('anon cannot read tokens', $$select 1 from vendor_step_tokens$$);
select pg_temp.denied('anon cannot run the commit function', $$select vendor_step_commit('x', null, 'x')$$);
reset role;

-- the Edge Function runs as service_role
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
set local role service_role;
select pg_temp.eq('unknown token is invalid', vendor_step_commit(repeat('0', 64), 'a7000000-0000-0000-0000-000000000001', 'Paper OK')->>'status', 'invalid');
select pg_temp.eq('lookup of an unknown token is null', (vendor_step_lookup(repeat('0', 64)) is null)::text, 'true');
select pg_temp.eq('lookup never exposes the customer name', (position('SECRET CUSTOMER' in vendor_step_lookup(pg_temp.h('sess'))::text) = 0)::text, 'true');
select pg_temp.eq('lookup never exposes rates', (position('12.5' in vendor_step_lookup(pg_temp.h('sess'))::text) = 0)::text, 'true');
select pg_temp.eq('lookup shows the business name and the vendor name', (vendor_step_lookup(pg_temp.h('sess'))->>'company') || '/' || (vendor_step_lookup(pg_temp.h('sess'))->>'vendorName'), 'Tenant A Print/VENDOR ONE');
select pg_temp.eq('session lookup lists only this vendor''s open items', jsonb_array_length(vendor_step_lookup(pg_temp.h('sess'))->'items')::text, '2');

select pg_temp.eq('a token for a different vendor than the item is invalid', vendor_step_commit(pg_temp.h('otherv'), 'a7000000-0000-0000-0000-000000000001', 'Paper OK')->>'status', 'invalid');
select pg_temp.eq('a step token used for another item is invalid', vendor_step_commit(pg_temp.h('s1'), 'a7000000-0000-0000-0000-000000000002', 'Paper OK')->>'status', 'invalid');
select pg_temp.eq('a step token used for another step is invalid', vendor_step_commit(pg_temp.h('s1'), 'a7000000-0000-0000-0000-000000000001', 'Printed')->>'status', 'invalid');
select pg_temp.eq('steps must be in order', vendor_step_commit(pg_temp.h('cut'), 'a7000000-0000-0000-0000-000000000002', 'Cutting')->>'status', 'out_of_order');
select pg_temp.eq('first step is recorded', vendor_step_commit(pg_temp.h('s1'), 'a7000000-0000-0000-0000-000000000001', 'Paper OK')->>'status', 'recorded');
select pg_temp.eq('the recorded date is the server date in India', (select (done_at at time zone 'Asia/Kolkata')::date::text from item_steps where po_item_id = 'a7000000-0000-0000-0000-000000000001' and step = 'Paper OK'), (now() at time zone 'Asia/Kolkata')::date::text);
select pg_temp.eq('the step is marked done by the vendor portal', (select done_by from item_steps where po_item_id = 'a7000000-0000-0000-0000-000000000001' and step = 'Paper OK'), 'vendor-portal');
select pg_temp.eq('the same link cannot be used twice', vendor_step_commit(pg_temp.h('s1'), 'a7000000-0000-0000-0000-000000000001', 'Paper OK')->>'status', 'used');
select pg_temp.eq('a second link for a done step records nothing and is spent', vendor_step_commit(pg_temp.h('s1b'), 'a7000000-0000-0000-0000-000000000001', 'Paper OK')->>'status', 'already_done');
select pg_temp.eq('only one step row exists after the replays', (select count(*)::text from item_steps where po_item_id = 'a7000000-0000-0000-0000-000000000001'), '1');
select pg_temp.eq('the token is stamped used', (select (used_at is not null)::text from vendor_step_tokens where token_hash = pg_temp.h('s1')), 'true');
select pg_temp.eq('one audit row', (select count(*)::text from audit_log where action = 'vendor.step' and entity_id = 'a7000000-0000-0000-0000-000000000001'), '1');
select pg_temp.eq('one vendor_step notification is queued', (select count(*)::text from notifications where kind = 'vendor_step' and body like '%PIC1 Paper OK done'), '1');
select pg_temp.eq('a session link confirms only the next step', vendor_step_commit(pg_temp.h('sess'), 'a7000000-0000-0000-0000-000000000001', 'Cutting')->>'status', 'out_of_order');
select pg_temp.eq('a session link records the next step', vendor_step_commit(pg_temp.h('sess'), 'a7000000-0000-0000-0000-000000000001', 'Printed')->>'status', 'recorded');
select pg_temp.eq('a session link is not spent', (select (used_at is null)::text from vendor_step_tokens where token_hash = pg_temp.h('sess')), 'true');
select pg_temp.eq('a session link replay changes nothing', vendor_step_commit(pg_temp.h('sess'), 'a7000000-0000-0000-0000-000000000001', 'Printed')->>'status', 'already_done');
select pg_temp.eq('labels can only tick printing', vendor_step_commit(pg_temp.h('dispatch'), 'a7000000-0000-0000-0000-000000000003', 'Dispatch')->>'status', 'step_not_allowed');
select pg_temp.eq('label printing is recorded', vendor_step_commit(pg_temp.h('lbl'), 'a7000000-0000-0000-0000-000000000003', 'Printed')->>'status', 'recorded');
reset role;

-- expiry and stage rules, using the table owner to age a token
insert into vendor_step_tokens (tenant_id, token_hash, kind, vendor_id, item_id, step, expires_at, created_at)
  values ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('expired'), 'step', 'a3000000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-000000000002', 'Paper OK', now() - interval '1 minute', now() - interval '15 days');
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
set local role service_role;
select pg_temp.eq('an expired link is refused', vendor_step_commit(pg_temp.h('expired'), 'a7000000-0000-0000-0000-000000000002', 'Paper OK')->>'status', 'expired');
reset role;
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
update po_items set stage = 'dispatched', dispatched_on = current_date where id = 'a7000000-0000-0000-0000-000000000002';
insert into vendor_step_tokens (tenant_id, token_hash, kind, vendor_id, item_id, step, expires_at)
  values ('a0000000-0000-0000-0000-00000000000a', pg_temp.h('late'), 'step', 'a3000000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-000000000002', 'Paper OK', now() + interval '1 day');
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
set local role service_role;
select pg_temp.eq('a delivered item cannot be ticked', vendor_step_commit(pg_temp.h('late'), 'a7000000-0000-0000-0000-000000000002', 'Paper OK')->>'status', 'not_available');
reset role;

-- phone is optional and digits only
select pg_temp.rows('vendor phone can be set', $$update vendors set phone = '919876543210' where id = 'a3000000-0000-0000-0000-000000000001'$$, 1);
select pg_temp.denied('vendor phone must be digits with country code', $$update vendors set phone = 'call me' where id = 'a3000000-0000-0000-0000-000000000001'$$);

select count(*) || ' checks passed' as summary from results;
rollback;
