# Levyline: my submission

Everything in the original brief is below this section, unchanged. This part covers how to run the app, what I built and why, the rules I had to interpret, and what I'd do next.

**In short:** all three required parts work end to end. I also built two extras: a **Today** dashboard and an **Unmatched replies** inbox. The business rules live in pure, unit-tested functions (`src/domain/`). An integration test runs the whole flow against a real Postgres: both sample imports, staff edits, duplicate webhooks, a flaky provider, and automations across Saturday night into Monday.

---

## Running it

You need Node 20+ and Postgres 15+.

```bash
createdb levyline
cp .env.example .env.local      # set DATABASE_URL
npm install
npm run dev                     # http://localhost:3000
```

Migrations run automatically when the server starts (`src/instrumentation.ts`), and so does the background worker. You can also run them with `npm run db:migrate`. Check `/api/health`, then go to **Import** and upload `data/owners-and-receivables.csv`.

| Command | What it does |
|---|---|
| `npm test` | 79 unit tests of the rules (Node's test runner via `tsx`) |
| `TEST_DATABASE_URL=postgres://localhost:5432/levyline_test npm run test:integration` | End-to-end scenario against a real database. **It wipes that database**, so create a separate one with `createdb levyline_test`. |
| `npm run typecheck` | TypeScript |

### Email

**Offline (default).** With `RESEND_API_KEY` empty, sent emails go to `.mailbox/outbox/`. Every sent message on an owner's Conversation tab has a **Copy simulate-reply command** button, which copies a ready-to-run `npm run email:simulate-reply -- --to reply+<token>@… --text "…"`. Add `--deliveries 2` to send the same webhook twice.

**Real email (Resend).** Follow the brief's "Email set-up" steps: `RESEND_API_KEY`, `EMAIL_REDIRECT_TO`, `EMAIL_RECEIVING_DOMAIN`, an ngrok tunnel, and an `email.received` webhook with its secret in `RESEND_WEBHOOK_SECRET`. Each outbound email gets its own `Reply-To: reply+<token>@<EMAIL_RECEIVING_DOMAIN>`. When you reply from your mail client, Resend posts the webhook, and the reply appears on the right owner's page within about 5 seconds.

### Controlling the clock (rules 9, 12, 15)

Every time-based rule reads one **app clock** (`src/server/clock.ts`), never `Date.now()`. You can control it in two ways:

- **Environment variables**, read when the server starts:
  - `LEVYLINE_NOW=2026-11-28T19:55:00Z` starts the app clock at that moment. This example is a Saturday at 19:55 Irish time.
  - `LEVYLINE_DAY_MINUTES=5` makes a "day" last 5 real minutes, so time runs 288× faster.
  - `LEVYLINE_CLOCK_FROZEN=1` stops the clock.
- **The Dev clock page** (`/settings/clock`, in the sidebar) changes the same settings while the app runs. You can set the time, freeze it, jump +1 hour, +12 hours, +1 day or +3 days, change the speed, or run the worker now. Settings made here are stored in the database, so a restart carries on from the same app time instead of jumping back.

With a sped-up clock, *everything* moves at that speed: Waits, contact hours, the one-email-per-day limit and missed instalments. With `LEVYLINE_DAY_MINUTES=5`, a 5-minute Wait passes in about a second. The next email is then held by contact hours or the daily limit until the next app day, about 5 real minutes later. The owner's page and the canvas both show which rule is holding it and until when.

**Recipes:**
- *Rule 9, contact hours:* set the app time to Saturday 19:58 and freeze it. Add an owner to an automation with Email → Wait 5 → Email. The first email sends. Press **+1 hour**: the second is held "Outside contact hours… next try Monday 08:00". Press **+12 hours** (Sunday morning, still held), then **+1 day** (Monday 08:58): it sends.
- *Rule 9, one per day:* put the same owner in two automations. Only one email goes out that day, and the other run shows "Already sent one automated email today".
- *Rule 15, missed instalments:* record a plan with its first payment in 2 days, then press **+3 days** twice. The instalment is marked missed, the commitment becomes broken, and the receivables can be chased again.

---

## What's where

```
src/domain/     Pure rules, no I/O. Unit tested. Imported by both server and UI.
  parse.ts        money, dates, emails, phones, names (rule 1)
  import/plan.ts  the import planner: the preview and the commit share it (rules 1-4)
  eligibility.ts  who an automation may email, and when (rules 5, 8-10, 14)
  commitments.ts  validation and missed instalments (rules 11-15)
  flow.ts         automation graph validation
  time.ts         Irish contact hours, Irish calendar days, the app clock maths
src/server/     Postgres (plain SQL through `pg`), email sending, the worker
src/app/api/    Thin route handlers
src/components/ UI: import wizard, owners, owner page, canvas, dashboard
migrations/     001_init.sql (the whole schema, commented)
scripts/integration/  the end-to-end test
```

I used plain SQL rather than an ORM. The schema is small, and several rules are easiest to read and enforce as SQL constraints.

---

## Key decisions and trade-offs

### Import

**One planner, two uses.** `planImport()` is a pure function: (file, column mapping, existing data, staff decisions) → plan. The preview shows that plan. The commit runs the same function again inside a transaction with an advisory lock, checks that the result matches what staff previewed (via a hash), and then applies it. So the preview can't disagree with what gets saved. If the data changed in between, staff are asked to preview again.

**How each messy case in the sample data is handled:**

| In the file | What happens | Why |
|---|---|---|
| `1.340,00` | Skipped | Rule 1. The comma could be a decimal or thousands separator. |
| `€1,495.00` | Imported as €1,495.00, listed under "tidied" | Only one reading is possible: a 3-digit group, then a decimal point and 2 decimals. |
| `one thousand`, blank amount | Skipped | Not a number. We don't assume a blank Paid means 0 either. |
| `31/09/2026` | Skipped | The date doesn't exist. |
| `01/10/2026` vs `10/01/2026` | **Staff choose the file's date format before importing.** The file contains `31/10/2026`, so DD/MM is pre-selected, but staff must confirm it. "Don't know" skips every ambiguous date. A date that contradicts the chosen format (`31/10` in an MM/DD file) is skipped, never flipped. | Rule 1: "let the user decide before importing". |
| `1 Oct 2026`, `2026-10-01` | Imported, listed under "tidied" | Unambiguous. |
| D-1042 twice, identical | One copy imported, the other listed as a duplicate | Rule 3 |
| D-1049 twice with different amounts | **Both** skipped | We won't pick one. The update file fixes it. |
| Blank Unit Ref (Clodagh, D-1133) | Skipped | The address says "Apt B06", but we don't guess a unit. |
| `Harbourview` vs `Harbour View` | Treated as one development, with a warning | Names are compared ignoring spaces and case. This is a name, not a number or date. |
| `  FERGAL QUINN  `, ` email ` with spaces, `Aoife.byrne1@` | Tidied: trimmed, title-cased, lower-cased | Reported per row |
| `padraig.murphy6@@example.com`, no email | Owner imported and flagged "no usable email" | Automations hold them with that reason |
| `0871234` | Phone not saved, noted | Too short to be a real number |
| Paid €2,000 on €1,875 | Imported as an overpayment (–€125) and noted | The numbers are clear; it's real data |
| Credit note –€120 | Negative receivable that reduces the balance | As in the brief |
| Notes: DNC / disputed / deceased / sold | Kept verbatim on the receivable and the timeline, and turned into flags: owner DNC, receivable disputed, owner deceased (automations hold), owner "sold" (automations hold) | Rule 4. A flag is only set when the note is new or changed, so a dispute staff have cleared isn't switched back on by the same old note at the next import. |

**Skipped rows contribute nothing.** If all of an owner's rows are skipped (Méabh Ryan, Seán Ó Súilleabháin), they don't appear until a corrected file arrives. That's the case in the update file. Skipped rows can be downloaded as CSV with a Reason column, from the preview or after the import.

**Who is the same person (rule 2).** An identity key is the normalised name plus the normalised email. The same key means the same record: `Aoife.byrne1@` and `aoife.byrne1@` are one owner across two units. Anything weaker is only a *suggestion*: the same name with a different or missing email (Declan Kennedy on MI-106 and as Owner 2 on RI-S04, or Úna Daly's two emails). Staff tick "merge" and pick whose contact details to keep. **A shared email is never a reason to merge or suggest**: Liam Gallagher and Úna Daly share an inbox and stay separate, shown as "Shared email" in the preview. A suggestion staff decline isn't repeated at the next import.

**Joint owners.** The export has one email and phone per row, so they're treated as Owner 1's. Owner 2 is a separate owner with no contact details, flagged "no usable email" so staff can add one. Joint owners each owe the whole unit balance.

**Re-imports (rule 3).** Rows are matched on stable keys: client + demand ref for receivables, development + unit ref for units, and identity keys for owners. An owner whose email changed in the export is recognised as the same name on the same unit, which is how Deirdre Dunne's new email updates rather than duplicates. The exception is when both the old and new versions are in the same file (Úna Daly): then staff decide.

**Staff edits survive (README requirement).** Each owner stores `import_values`, what the export last said for name, email, phone and address. On re-import a field is overwritten only if the *file's* value changed since the last import. Otherwise the staff edit stays, and the preview says "kept staff edit". A blank in the file never wipes data.

**Units missing from a new file** are listed with checkboxes, and nothing is archived unless staff tick it. Only units for the clients in the file are considered, so one agent's export can't archive another agent's units. Archived units drop out of balances and automations. **Ownership changes** (RI-N04 going from Cathal Lynch to Ruth Delaney) end the old ownership, and the receivables follow the unit to its current owners.

### Owners and replies

- **Balances** are computed in SQL from `amount - paid` on the current, non-archived units, and shown per client (money owed to one client can't pay another's). The overview also shows what can be chased *today*, which excludes disputed, not-yet-due and committed amounts.
- **Reply matching.** Every outbound email gets its own random token in `Reply-To: reply+<token>@domain`. A reply to that address belongs to that email's owner and thread. Each joint-owner recipient gets their own copy and token, so "each one's reply belongs to that person" (rule 6) holds automatically. The quoted original is folded away in the chat view.
- **Webhooks are idempotent.** The Resend `email_id` is a unique column on messages, so a webhook delivered twice, or two racing deliveries, is stored once. The svix signature is verified against the raw body. If fetching the email fails, the endpoint returns 500 and stores nothing, so Resend's retry gets a clean second attempt. Unmatched replies are kept with no owner and appear under **Unmatched replies**, where staff attach each one (rule 7). Attaching also pauses that owner's automations (rule 10).
- The owner page refreshes every 5 seconds, so replies show within seconds.

### Sending and retries

Every email is a row in `messages` (an outbox) before it's sent. Delivery *claims* the row (`queued` → `sending`), and the claim lets only one caller through. The provider idempotency key is the message id, so retrying after a crash can't send a second copy through Resend. Messages stuck in `sending` for more than 2 minutes (the process died) are retried. Manual sends report a failure immediately, with a **Retry** button. Automated sends retry with backoff (15 seconds up to 5 minutes, at most 5 attempts), then show as failed on the owner page and the dashboard. Do not contact, contact hours and the day are checked again at the moment of sending.

### Automations

- **The canvas:** drag Send email / Wait / Branch from the library. Connecting an exit that's already connected replaces the old connection. Validation runs live in the browser (the same `validateFlow()` the server uses) and lists what to fix. Clicking an issue selects its step. You can't turn an automation on until the list is empty. Each Send email step can be edited and previewed with any real owner's data.
- **Each automation chases for one client.** Emails show one client's balance and name, because money owed to one client can't pay another's. An owner with two clients can be in two automations, and rule 9 still allows at most one automated email a day.
- **Turning it on publishes a copy** of the graph. Owners already in it follow that copy, so editing the draft never changes the steps under someone halfway through. "Publish changes" republishes it.
- **The engine** (`src/server/automations.ts`) is a per-owner state machine stored in Postgres: current step, `wait_until`, and why they're held. The worker ticks every 3 seconds under a Postgres advisory lock. Each owner is processed in their own transaction with `FOR UPDATE SKIP LOCKED`. Restarting `npm run dev` mid-Wait just carries on.
- **Never twice for one step:** `enrollment_steps` is unique per (owner run, step) and points at its message. A step makes a new message only if the previous one was never sent: it was cancelled because contact hours ended mid-retry, or staff pressed Retry. **One automated email per Irish day** is enforced by a unique partial index on `messages (owner_id, send_day)`, so even two automations racing can't break rule 9.
- **Held back vs stopped.** Do not contact, paused (replied or by staff), deceased, sold, no email, and "nothing chaseable right now" all *hold* the owner on the step. They're re-checked, and the reason shows on their page, the canvas and the dashboard. A zero or credit balance *ends* the run ("Balance is zero or in credit"). Contact hours and the daily limit *wait* until a known time.
- **No loops.** Validation rejects cycles. A loop could be made safe, but forward-only flows are easier to reason about and can never repeat a step.

---

## Rules I had to interpret

1. **Joint owners and the single email column:** the row's email and phone belong to Owner 1, and Owner 2 is flagged for contact details. (Rule 6)
2. **Automations and joint owners:** each owner is enrolled and emailed on their own. Rule 6's "goes to each of them" is applied to manual messages, where staff tick which joint owners receive a copy, each with their own reply address.
3. **"Balance zero or less" (rule 8)** uses the owner's total across all their units. The run also stops if nothing is owed to *this automation's* client.
4. **Credit notes and overpayments** always count against the amount chased, even if the credit note's due date is in the future.
5. **Missed (rule 15)** means the instalment is unpaid on its date + 3 days. For a payment due 1 December, it's missed on 4 December.
6. **Commitments (rule 11)** cover receivables that still have something outstanding. Disputed receivables can be included (an owner may agree to pay while querying), and the UI says so. Staff marking an instalment paid tracks the promise. The *balance* only changes when the accounts export says the money arrived, so the export stays the source of truth.
7. **Do not contact (rule 5)** also cancels anything already queued, and blocks the commitment confirmation email (rule 16).
8. **Deceased and sold notes (rule 4)** hold automations, and a manual send asks staff to confirm first ("are you writing to the estate?"). DNC notes block all email.
9. **Contact hours** are 08:00 inclusive to 20:00 exclusive, Monday to Saturday, Europe/Dublin, so daylight saving is handled.

## What I'd do with more time

- Sign-in, with the timeline saying *who* did what. Events already have a place for it.
- A Settings page: per-client sender name and contact hours, and editing templates in the database.
- An owner-to-owner merge after import (today merges happen at import time), and an undo for an import.
- Stripe test-mode payment links.
- Browser tests (Playwright) for the import wizard and the canvas. The rules are covered by unit and integration tests; the UI isn't.
- Pagination and server-side filtering for the owners list beyond a few thousand owners.

## Where AI tools helped, and where I stepped in

I built this with Claude (Opus 5.5), as the brief suggests. It drafted most of the code, the schema and the tests from the brief and `PRODUCT_RULES.md`.

<!-- Write the rest yourself, in your own words, before submitting. Reviewers will ask about it on the call. For example:
  - what you checked by hand (running the app, the Resend round trip, the clock recipes above)
  - decisions you changed or pushed back on
  - bugs you found while testing and how you fixed them
-->
# Levyline take-home

Thanks for taking the time to do this.

## What you're building

When you buy an apartment, you own the apartment but share the building with everyone else: the roof, lifts, stairs, gardens and insurance. Every year each owner pays a **service charge** towards running it. Most buildings hire a **managing agent**, a company that runs the building and collects that money. Some owners pay late or not at all, and the agent's staff have to chase them: politely, fairly and within the rules.

You'll build **Levyline**, a small app those staff use to do that. In it, staff:

1. **import** a spreadsheet from the agent's accounts system listing every owner and what they owe;
2. open each **owner's page** to see what they owe, email them and read their replies, and record their promises to pay;
3. design **automations** on a canvas that send reminder emails for them.

New to the industry? These are the only terms you need:

| Term | In plain English |
|---|---|
| **Client** | A managing agent that uses Levyline, e.g. Harbour Property Management. One agent looks after several Developments. |
| **Development** | A building or estate, e.g. Harbour View in Dún Laoghaire. |
| **Unit** | One apartment or house in a Development, e.g. Apt A03. |
| **Owner** | A person who owns a Unit. A Unit can have joint owners (often a couple), and one person can own several Units. |
| **Receivable** | One amount an Owner owes for a Unit: the yearly **service charge**, a **sinking fund** contribution (savings for big future repairs like a new roof), an insurance levy, and so on. The agent's export calls these **demands**. |
| **Balance** | What's still unpaid. A **credit note** (a refund) is a negative amount that reduces it. Anything unpaid after its due date is **overdue**, or in **arrears**. |
| **Commitment** | An Owner's promise to pay: everything on one date, or a **payment plan** of instalments. If they miss an instalment, the commitment is **broken**. |
| **Disputed** | The Owner says the charge is wrong, e.g. "my bathroom's been leaking for months". Don't chase it until staff resolve it. |
| **Do not contact** | Nobody may email the Owner, often because a solicitor is acting for them. |

The precise rules are in [`PRODUCT_RULES.md`](PRODUCT_RULES.md).

## Before you start

**Real email, free:** you'll use [Resend](https://resend.com)'s free plan to send real emails to your own inbox and reply to them, so an Owner's conversation works like a chat with you playing the Owner. See [Email set-up](#email-set-up). You can start offline and switch over later.

**Time:** you have up to **3 days** from when you receive this to send it back. There's deliberately more here than most people will polish in that time, so prioritise: a working end-to-end flow beats three perfect screens. When you stop, tell us what you'd do next.

**AI tools:** use whatever you normally would. We recommend **Claude Code with Opus 5.5**. If you already have a subscription, **Codex with GPT-6** is a good alternative. In your README, tell us where they helped and where you had to step in.

An AI model can build the screens below in an afternoon. What separates submissions is whether the app **follows the rules in [`PRODUCT_RULES.md`](PRODUCT_RULES.md)** with messy data, repeated webhooks, a flaky email provider and real replies. We test against those rules, so read them before you start.

We'd suggest watching Matt Pocock's [complete AI coding workflow, end to end](https://www.youtube.com/watch?v=M6mYodf0dJM&t=37s) before you start. It's close to how we work: grill the idea, write a spec, break it into tickets, implement, then code review.

---

## Getting started

You need Node.js 20+ and Postgres 15 or later running locally: [Postgres.app](https://postgresapp.com) on a Mac, `brew install postgresql@17`, or the [Windows installer](https://www.postgresql.org/download/windows/). Then create a database with `createdb levyline`.

```bash
# 1. Create your own copy: click "Use this template" on GitHub, then clone it
npm install
cp .env.example .env.local   # then set DATABASE_URL to your database
npm run dev                  # http://localhost:3000
```

Check http://localhost:3000/api/health returns `"ok": true`.

### What's in the starter

| Path | What it is |
|---|---|
| `data/owners-and-receivables.csv` | A managing agent's export: one row per Receivable, with the Unit and its Owners. **Some rows are bad, missing, duplicated or ambiguous on purpose.** |
| `data/owners-and-receivables-update.csv` | The same agent's next export, a week later. Use it to test importing again. |
| `PRODUCT_RULES.md` | The business rules. Read them first. |
| `templates/*.md` | Four email templates with `{{placeholders}}` |
| `src/lib/email.ts` | The email boundary: `sendEmail()` and `getReceivedEmail()`. Works offline, or through Resend. **Don't modify it.** |
| `src/app/api/webhooks/resend/route.ts` | Where replies arrive. A stub for you to finish. |
| `scripts/simulate-reply.mjs` | `npm run email:simulate-reply` pretends an owner replied, so you can build replies offline. |
| `src/lib/templates.ts` | Loads the templates and lists their placeholders |
| `src/lib/db.ts` | A Postgres connection pool. Use it, or bring your own ORM / query builder. |
| `src/app/*` | An app shell with a sidebar and a placeholder page for each route. Replace them with your own. |
| `src/lib/nav.ts` | The sidebar routes. Add, rename or remove routes here. |
| `src/components/ui/*` | [shadcn/ui](https://ui.shadcn.com) components. Add more with `npx shadcn@latest add <name>`. |
| `migrations/` | Empty. Your schema goes here. |

The stack is Next.js, React, TypeScript, Postgres, [React Flow](https://reactflow.dev) (`@xyflow/react`) and [Resend](https://resend.com), all installed and wired up. The placeholder pages and routes are a starting point, not a spec, so change them however you like. There are **no database tables**: designing the schema is part of the task.

**Styling:** use [Tailwind CSS](https://tailwindcss.com/docs) for styling, and [shadcn/ui](https://ui.shadcn.com/docs/components) for the building blocks: tables, forms, dialogs, tabs, badges and so on. They're battle-tested and accessible, so reach for one before writing your own. Some are already in `src/components/ui/`; add more with `npx shadcn@latest add <name>`.

You're free to put your own theme and style on it if you like, but it's not a priority.

Useful commands: `npm run typecheck`, and `psql levyline` for a database shell.

---

These three parts mirror how a real collections product works, simplified. They say what staff need to be able to do, not how to build it: layout, schema and wording are up to you.

## Part 1: Import (required)

A managing agent sends us an export from their accounts system. Each row is one Receivable (the export calls it a demand) on one Unit, with that Unit's Owners and their contact details. The same Owner and Unit appear on many rows.

- Staff **upload** the file, **map** its columns to your fields (pre-fill the obvious ones), and see a **preview** before anything is saved: what will be created or updated, what you tidied, and which rows will be skipped and why.
- Rows that look like the **same person** are shown together. Staff confirm a merge; nothing merges silently.
- Owners with no usable email are flagged: automations can't reach them.
- **Importing again** updates rather than duplicates. A change staff made in Levyline (say, a corrected email) survives a re-import unless the file itself changed that field.
- Units missing from a new file are listed, and staff choose whether to archive them.
- Test re-importing with `data/owners-and-receivables-update.csv`: some rows are fixed, payments have come in, a Unit has a new Owner, one Unit is gone and one Owner's email has changed.
- Skipped rows can be downloaded as a CSV with the reason.

Rules 1 to 4 in `PRODUCT_RULES.md` apply.

## Part 2: Owners (required)

This is where staff spend their day.

### Owners list

One row per Owner: name, balance, status (for example in dispute, do not contact, commitment active), Developments and Units, email, phone, and when they last messaged. Staff can search, sort by balance or last message, and filter by status or missing contact details. A row opens the Owner's page.

### Owner page

- **Header:** who they are, their contact details, and badges for anything staff must know first (disputed, do not contact, in an automation, commitment broken).
- **Overview:** the balance per Client and a breakdown of their Receivables by Development and Unit: type, period, due date, amount, paid, outstanding, and how overdue.
- **Conversation:** an email thread with the Owner, like a chat. Staff write a message or start from a template, and the Owner's replies appear in the same thread. A failed send says so and can be retried. Rules 5 to 7 apply, and read **Replies** below.
- **Timeline:** everything that has happened, newest first: imported or updated, messages, replies, commitments, automation steps and status changes.
- **Actions** staff can take from the page: record a **commitment** (a promise to pay on one date, or a payment plan of instalments; rules 11 to 16), mark a Receivable as **disputed** or clear it, set **do not contact**, and **pause or resume** automation for this Owner.

### Replies

Read the comment at the top of `src/lib/email.ts` first. Every email is redirected to your own inbox, so every reply comes back **from you**. You need another way to know whose reply it is: the `replyTo` option of `sendEmail()` and your Resend receiving domain are a good place to start.

Build it offline with `npm run email:simulate-reply` (its `--deliveries 2` option sends the same webhook twice, as real providers sometimes do). Then follow **Email set-up** below and test it for real: message an Owner, reply from your own email client, and watch it land on their page.

## Part 3: Automations (required)

Staff design how Owners are chased on a canvas, then turn it on. We recommend **[React Flow](https://reactflow.dev)** (`@xyflow/react`, already installed); its [drag and drop](https://reactflow.dev/examples/interaction/drag-and-drop), [custom nodes](https://reactflow.dev/learn/customization/custom-nodes) and [save and restore](https://reactflow.dev/examples/interaction/save-and-restore) examples cover most of it.

- **Steps**, dragged from a library onto the canvas between a **Start** and an **End**:
  - **Send email** from a template, which staff can edit and preview with a real Owner's data;
  - **Wait** a number of minutes;
  - **Branch** on a yes/no question about the Owner, such as "Has replied?", "Has a commitment?" or "Balance over €1,000?".
- **Validate** before it can go live (connected, no dead ends, both exits of every Branch used), and say what to fix. **Save** it and load it back.
- **Turn it on** for the Owners you choose. Each Owner moves through it on their own, and their page shows where they are and what was sent. A Branch answers from the Owner's data at that moment.
- **Never send what the rules forbid.** Rules 8 to 10 and 14 decide who can be emailed and when; an Owner who's held back shows why on their page. See the end of `PRODUCT_RULES.md` for testing the time rules without waiting.
- `sendEmail()` fails sometimes. Retry sensibly, and never email the same Owner twice for one step. If you stop `npm run dev` halfway through a Wait, Owners carry on when it starts again.

## Optional extras

Only once Parts 1 to 3 work end to end: a polished extra never makes up for a missing required part. Pick whatever you think would help the person collecting the money most, for example:

- **Dashboard:** what needs attention today: new replies, broken commitments, Owners held back from automation and why, and the balance collected against what's outstanding.
- **Settings:** contact hours and the sender name per Client, editing email templates, and who can do what.
- **Clients and Developments:** pages listing each Client's Developments and Units, with their balances.
- **Unmatched replies:** an inbox of replies that couldn't be matched to an Owner, where staff attach each one to the right person.
- **Pay online:** a payment link in emails, using [Stripe](https://docs.stripe.com/testing) in test mode, that marks Receivables paid.
- **Sign-in:** staff accounts, with the timeline saying who did what.

Tell us in your README which extras you chose and why.

---

## Email set-up

You can build everything offline first. With `RESEND_API_KEY` empty, `sendEmail()` writes emails to `.mailbox/outbox/` and `npm run email:simulate-reply` writes replies to `.mailbox/inbox/` before posting the webhook.

To send and receive real email (we expect you to have done this before you submit):

1. Create a free account at [resend.com](https://resend.com). The free plan covers sending and receiving.
2. Create an API key. Put it in `.env.local` as `RESEND_API_KEY`.
3. Set `EMAIL_REDIRECT_TO` to the email address you signed up with. Without your own domain, Resend only lets `onboarding@resend.dev` send to that address, which is why every email is redirected there.
4. In the Resend dashboard, find your **receiving address** (Emails → Receiving). It looks like `anything@<id>.resend.app`: any address at that domain reaches you. Put the domain in `EMAIL_RECEIVING_DOMAIN`.
5. Give your local app a public URL so Resend can reach it. We recommend [ngrok](https://ngrok.com/download): sign up free, install it, and copy your free domain from the dashboard (Domains). It stays the same every time, so you only set up the webhook once:
   ```bash
   ngrok http --url=<your-domain>.ngrok-free.app 3000
   ```
   No account? `cloudflared tunnel --url http://localhost:3000` ([install](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)) works too, but its URL changes every run, so you'd update the webhook each time. Deploying the app also works.
6. In Resend, add a webhook to `https://<your-url>/api/webhooks/resend` for the `email.received` event. Put its signing secret in `RESEND_WEBHOOK_SECRET`.

Resend's docs: [receiving emails](https://resend.com/docs/dashboard/receiving/introduction), [getting a received email's content](https://resend.com/docs/dashboard/receiving/get-email-content), and [verifying webhooks](https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests).

Never commit your API key or webhook secret. `.env.local` is already in `.gitignore`.

---

## Submitting

1. **Make your GitHub repo private** and invite our reviewers, `wardch` and `alinayevstropova`.
2. **Add a README section** to your repo covering:
   - how to run it, including the email set-up and how to control the clock (see the end of `PRODUCT_RULES.md`)
   - your key decisions and trade-offs, and any rule you had to interpret
   - what you'd do with more time
   - where AI tools helped and where you had to step in
3. **Fill in the [submission form](https://docs.google.com/forms/d/e/1FAIpQLSez08boGY028tY3s_SygKkbcK9DaRrTx0YPwgKj-NjRvnvxsQ/viewform)** with your repo link. Please don't send secrets or API keys.

After we've looked at it, we'll book a 30-minute call where you show us your app, and we ask you to change something live.

## What we look at

- **The rules**: we run your app against `PRODUCT_RULES.md`. This counts for more than anything else.
- **Judgement with messy data**: what you fix, what you skip, and why.
- **The Owner page**: a staff member can see where an Owner stands at a glance, message them, and record a commitment. A real reply lands on the right Owner's page, once, in the right conversation.
- **Automations**: Owners progress independently, failures are visible, nobody is emailed twice, and automations survive a restart.
- **Schema and code**: readable, typed and sensibly structured, not over-engineered. Tests where they matter most.
- **UX**: the import preview and Owner page are clear, and the canvas is pleasant to use.
- **Communication**: your README makes the trade-offs clear.

Everything in this repo is fictional. No real people, managing agents or addresses.
