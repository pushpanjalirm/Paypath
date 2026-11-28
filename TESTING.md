notepad TESTING.md

# Testing log and issues resolved



This is how I verified Levyline on my own machine, what broke, and how I fixed it.



\*\*Environment:\*\* Windows 11, PowerShell in VS Code, Node.js 25, PostgreSQL 19, Next.js 16.4.6. Email through Resend (free plan) with an ngrok tunnel for the reply webhook.



\## 1. Automated checks



| Command | Result |

|---|---|

| `npm run typecheck` | Passes (after fix 2.1) |

| `npm test`: 79 unit tests of the product rules | 79 pass, 0 fail (after fix 2.2) |

| `npm run test:integration`: end-to-end scenario on a separate `levyline\_test` database | All checks passed |

| `GET /api/health` | `ok: true`, PostgreSQL 19 |



\## 2. Real issues I found and resolved



1\. \*\*Compile error in the webhook route.\*\* `npm run typecheck` failed in `src/app/api/webhooks/resend/route.ts` (TS2352): the installed `svix` version's `verify()` return type didn't match the cast. I now call `verify()` only to check the signature and then parse the raw body myself. That's clearer about what's verified, and it compiles.

2\. \*\*The test runner did nothing on Windows.\*\* `npm test` exited with no output because `scripts/test.mjs` ran `npx` directly, which doesn't work on Windows (the real command is `npx.cmd`). It now runs `tsx` through `node` itself, so it works on any OS.

3\. \*\*The import button stayed active for an unchanged file.\*\* Re-importing the same export correctly said "Nothing would change", but the "Import 39 rows" button was still active. It's now disabled and labelled "Already imported: nothing to change".

4\. \*\*Password in the database URL.\*\* My Postgres password contains `@`, which breaks a connection URL. It must be written as `%40`.

5\. \*\*Local environment.\*\* `psql` wasn't on my PATH (I used the full path to the PostgreSQL tools). Installing inside a OneDrive folder caused locked files, so I moved the project to `C:\\dev`.

6\. \*\*Pasting secrets into PowerShell.\*\* Pasting at a `Read-Host` prompt with Ctrl+V saved an invisible control character instead of the value, so I edited `.env.local` in Notepad. The app handled the resulting bad settings safely (see 4.2).



\## 3. Manual test log



I treated `PRODUCT\_RULES.md` as acceptance criteria and tested each rule in the browser, using the Dev clock (`/settings/clock`) for the time rules.



| # | Rule | What I did | Result |

|---|---|---|---|

| 1 | 1, 3, 4 | Imported `owners-and-receivables.csv` | 39 of 47 rows imported, 8 skipped with clear reasons: `1.340,00` ambiguous, `one thousand`, blank amount, `31/09/2026`, blank unit ref, duplicate D-1042, and D-1049 with conflicting amounts (both rows). The skipped-rows CSV downloads with a Reason column. Notes became flags: Eoin do not contact, Róisín deceased, Cathal sold, D-1091 disputed. ✅ |

| 2 | 3 | Imported the same file again | "Nothing would change": 0 new, 0 updated, no duplicates. ✅ |

| 3 | 2, 3 | Edited Fiona Tierney's email, then imported the update file. Merged Úna Daly (my choice of details) and archived MI-106. | 0 skipped. Fiona's staff edit survived. Deirdre's new email applied. One Úna Daly. Ruth Delaney now owns RI-N04 and Cathal Lynch has no units. Liam's balance €0 after his payment. 32 owners, no duplicates. ✅ |

| 4 | 2 | Checked the shared email | Liam Gallagher and Úna Daly share an inbox and stayed separate owners. ✅ |

| 5 | 6 | Sent a template email to Niamh Kelly | Filled with her real data (€1,795.75 on HA-A04). Joint owner Emer O'Brien shown but disabled (no email). ✅ |

| 6 | 7, 10 | Simulated her reply delivered twice (`--deliveries 2`) | Delivery 1 `matched`, delivery 2 `duplicate`. The reply appeared once, in the same thread, and automation paused ("Paused: replied"). ✅ |

| 7 | 7 | Reply to an unknown address | Stored as unmatched. Attached to an owner from the Unmatched replies page. ✅ |

| 8 | 5 | Opened Eoin Fitzgerald (do not contact) | Red banner and no message box. Automations hold him. ✅ |

| 9 | 11, 12, 13, 16 | Recorded a 3-instalment plan for Fiona | Plans with the first date more than 30 days away, dates out of order, or a total above what's outstanding were blocked. A valid plan saved, split to the cent (€466.83 + €466.83 + €466.84). Confirmation email sent. ✅ |

| 10 | 5, 8, 9, 10 | Automation (Email → Wait → Branch → Email) with 5 owners added on a Friday night | Eoin held (do not contact), Gráinne held (no email), Niamh held (replied), Liam exited (balance €0), Kevin held until Saturday 08:00 (contact hours). ✅ |

| 11 | 9 | Moved the Dev clock forward | Emails only Mon–Sat 08:00–20:00. Emer Power: first email on 7 Dec. After the Wait, the Branch answered "Balance over €1000? Yes", but the second email was held ("Already sent one automated email today") and went out on 8 Dec. ✅ |

| 12 | 15 | Moved the clock past Fiona's first instalment + 3 days | Commitment broken, red badge shown, receivables chaseable again. ✅ |



\## 4. Live email round trip (Resend + ngrok)



1\. Levyline sent a real email through Resend to my Gmail. It was redirected, with the banner "Intended for kevin.kinsella24@example.com", and showed Kevin's real balance.

2\. I replied from Gmail. The reply went to `reply+<token>@<my receiving domain>`. Resend posted the `email.received` webhook through the ngrok tunnel, the app verified the signature (200 OK), and the reply appeared on \*\*Kevin Kinsella's\*\* page, in the same conversation, with Gmail's quoted text folded away. ✅



Two failures during setup showed the app's safety checks working:

\- \*\*A bad receiving domain\*\* made the reply-to address invalid. The send failed \*before\* reaching the provider, and the failure showed on Kevin's page and timeline.

\- \*\*A wrong webhook secret\*\* made every webhook get rejected with `401 Invalid signature`, so unverified requests can't inject replies. After fixing the secret, the same flow returned 200.



\## 5. Observations and what I'd improve



\- \*\*Aoife Byrne and Saoirse Sheridan are both listed on RI-N06\*\* in the export. Joint owners are each liable for the whole unit, so each balance includes all of N06. That follows the rules, but it may be a data error to raise with the agent.

\- \*\*Step labels on an owner's Automations tab\*\* come from the \*currently published\* automation. Emer's Timeline correctly recorded "Balance over €1000? Yes", but after a later republish, her steps list showed "Has replied?". I'd store the question asked at each step with its answer, and stop two browser tabs overwriting each other's draft.

\- \*\*Publishing changes:\*\* editing an automation that's already on needs \*\*Publish changes\*\* before owners follow it. That's intentional, but the "Saved" message could say so more clearly.

\- \*\*Formatting:\*\* some automation details show raw timestamps (`2026-11-28T08:00:00.000Z`) and "Email queued: … (sent)". Both should be formatted for staff.

\- \*\*The canvas minimap\*\* covers the End step on smaller screens.

\- \*\*Moving the dev clock backwards\*\* makes earlier records look like they're in the future. I avoided it in testing; the clock page could warn about it.

\- `npm install` reports 4 moderate advisories in dependencies. I didn't run `npm audit fix`, to keep the template's versions.



