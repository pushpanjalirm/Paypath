-- Levyline schema. Money is numeric(12,2) (never floats); dates without a
-- time are `date`. Times that the business rules depend on (contact hours,
-- waits, "one email per day", missed instalments) are stored as timestamptz
-- taken from the app's clock (src/lib/clock.ts), so they move with it.

create table clients (
  id         bigserial primary key,
  name       text not null,
  name_key   text not null unique,          -- normalised, for matching imports
  created_at timestamptz not null default now()
);

create table developments (
  id         bigserial primary key,
  client_id  bigint not null references clients(id),
  name       text not null,
  name_key   text not null,                  -- "Harbourview" and "Harbour View" share a key
  created_at timestamptz not null default now(),
  unique (client_id, name_key)
);

create table units (
  id             bigserial primary key,
  development_id bigint not null references developments(id),
  unit_ref       text not null,
  block          text,
  archived_at    timestamptz,                -- staff chose to archive it after it left the export
  created_at     timestamptz not null default now(),
  unique (development_id, unit_ref)
);

create table owners (
  id                bigserial primary key,
  full_name         text not null,
  email             text,                    -- null = no usable email (flagged)
  phone             text,
  corr_address      text,
  -- What the export last said for each staff-editable field. A re-import only
  -- overwrites a field when the file's value differs from this (i.e. the file
  -- changed it), so staff corrections survive re-imports.
  import_values     jsonb not null default '{}'::jsonb,
  do_not_contact    boolean not null default false,
  dnc_reason        text,
  deceased          boolean not null default false,
  sold_note         text,                    -- "owner sold unit" style notes: hold automations
  automation_paused boolean not null default false,
  paused_reason     text,                    -- 'replied' | 'staff'
  created_at        timestamptz not null default now()
);

-- Every identity key (normalised name|email) an import has resolved to this
-- owner. Confirmed merges add more than one key to the same owner.
create table owner_import_keys (
  key        text primary key,
  owner_id   bigint not null references owners(id),
  is_primary boolean not null default false  -- contact details come from the primary key's rows
);

create table unit_owners (
  id         bigserial primary key,
  unit_id    bigint not null references units(id),
  owner_id   bigint not null references owners(id),
  started_at timestamptz not null default now(),
  ended_at   timestamptz                     -- set when a later export no longer lists them
);
create unique index unit_owners_current on unit_owners (unit_id, owner_id) where ended_at is null;

create table receivables (
  id             bigserial primary key,
  client_id      bigint not null references clients(id),
  unit_id        bigint not null references units(id),
  demand_ref     text not null,
  demand_type    text not null,
  period         text,
  amount         numeric(12,2) not null,
  paid           numeric(12,2) not null default 0,
  due_date       date not null,
  notes          text,
  disputed       boolean not null default false,
  dispute_reason text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (client_id, demand_ref)             -- demand refs come from the agent's accounts system
);

create view receivable_balances as
select r.*, (r.amount - r.paid) as outstanding, d.name as development_name, u.unit_ref,
       u.archived_at as unit_archived_at, c.name as client_name
from receivables r
join units u on u.id = r.unit_id
join developments d on d.id = u.development_id
join clients c on c.id = r.client_id;

create table imports (
  id           bigserial primary key,
  filename     text,
  file_hash    text not null,
  summary      jsonb not null,
  skipped_rows jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now()
);

-- Conversations. One thread per subject line with an owner; replies join the
-- thread of the email they answer.
create table threads (
  id         bigserial primary key,
  owner_id   bigint not null references owners(id),
  client_id  bigint references clients(id),
  subject    text not null,
  created_at timestamptz not null default now()
);

create table messages (
  id              bigserial primary key,
  thread_id       bigint references threads(id),
  owner_id        bigint references owners(id),   -- null for an unmatched inbound reply
  direction       text not null check (direction in ('out', 'in')),
  source          text not null check (source in ('manual', 'automation', 'commitment', 'reply')),
  to_email        text,
  from_email      text,
  subject         text not null,
  body            text not null,
  status          text not null check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled', 'received')),
  attempts        int not null default 0,
  last_error      text,
  next_attempt_at timestamptz,                    -- real time: provider retries back off in real time
  claimed_at      timestamptz,                    -- real time a worker started sending (crash recovery)
  reply_token     text unique,                    -- in the Reply-To address: reply+<token>@domain
  provider_id     text,
  provider_email_id text unique,                  -- inbound: Resend email id, makes webhooks idempotent
  in_reply_to     bigint references messages(id),
  send_day        date,                           -- Irish calendar day of an automated send (rule 9)
  enrollment_id   bigint,
  read_at         timestamptz,
  at              timestamptz not null,           -- app-clock time
  created_at      timestamptz not null default now()
);
create index messages_owner on messages (owner_id, at desc);
create index messages_retry on messages (status, next_attempt_at) where status = 'queued';
-- Rule 9, enforced by the database: at most one automated email per owner per
-- Irish day, whichever automation or unit it is for.
create unique index messages_one_automated_per_day
  on messages (owner_id, send_day)
  where source = 'automation' and status in ('queued', 'sending', 'sent');

create table webhook_events (
  svix_id     text primary key,
  received_at timestamptz not null default now()
);

create table commitments (
  id         bigserial primary key,
  owner_id   bigint not null references owners(id),
  client_id  bigint not null references clients(id),
  status     text not null check (status in ('active', 'broken', 'completed', 'cancelled')),
  total      numeric(12,2) not null,
  note       text,
  broken_at  timestamptz,
  at         timestamptz not null,
  created_at timestamptz not null default now()
);
-- Rule 13: one active commitment per owner per client.
create unique index commitments_one_active on commitments (owner_id, client_id) where status = 'active';

create table commitment_receivables (
  commitment_id bigint not null references commitments(id),
  receivable_id bigint not null references receivables(id),
  primary key (commitment_id, receivable_id)
);

create table instalments (
  id            bigserial primary key,
  commitment_id bigint not null references commitments(id),
  seq           int not null,
  due_date      date not null,
  amount        numeric(12,2) not null check (amount > 0),
  paid_at       timestamptz,
  missed_at     timestamptz,
  unique (commitment_id, seq)
);

create table automations (
  id              bigserial primary key,
  name            text not null,
  client_id       bigint references clients(id),
  graph           jsonb not null default '{"nodes":[],"edges":[]}'::jsonb,  -- the draft being edited
  published_graph jsonb,                                                   -- what running owners follow
  status          text not null default 'draft' check (status in ('draft', 'active', 'paused')),
  updated_at      timestamptz not null default now(),
  created_at      timestamptz not null default now()
);

create table automation_enrollments (
  id              bigserial primary key,
  automation_id   bigint not null references automations(id),
  owner_id        bigint not null references owners(id),
  status          text not null check (status in ('active', 'completed', 'exited', 'cancelled')),
  current_node_id text,
  wait_until      timestamptz,          -- app-clock time; survives restarts because it's here
  held_reason     text,                 -- why the owner isn't moving right now (shown on their page)
  exit_reason     text,
  started_at      timestamptz not null,
  updated_at      timestamptz not null default now()
);
create unique index enrollments_one_active on automation_enrollments (automation_id, owner_id) where status = 'active';
create index enrollments_due on automation_enrollments (status, wait_until);

-- One row per step an owner has reached. The unique key is what guarantees an
-- email step is executed (and its message created) once, even across retries
-- and restarts.
create table enrollment_steps (
  id            bigserial primary key,
  enrollment_id bigint not null references automation_enrollments(id),
  node_id       text not null,
  kind          text not null,
  outcome       text,
  message_id    bigint references messages(id),
  at            timestamptz not null,
  unique (enrollment_id, node_id)
);

create table events (
  id         bigserial primary key,
  owner_id   bigint references owners(id),
  kind       text not null,
  summary    text not null,
  detail     jsonb,
  at         timestamptz not null,
  created_at timestamptz not null default now()
);
create index events_owner on events (owner_id, at desc, id desc);

-- Single-row dev clock (see src/lib/clock.ts and the README).
create table app_clock (
  id           int primary key default 1 check (id = 1),
  anchor_real  timestamptz,
  anchor_app   timestamptz,
  day_minutes  numeric,
  frozen       boolean not null default false
);
insert into app_clock (id) values (1);
