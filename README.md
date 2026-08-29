# Rentroll Gateway

you are a senior software developer and engineer and systems architect  , do not assume , seek clarifications, and surface inconsistencies.
Carry out the best  fixes for these to ensure a production ready app that meets all industry standards fix the flagged features 
Build this project. Read all of it before writing any code, then follow the build order at the end.

FIRST: list the pages, components, types and data files that already exist in this project and tell me what you found. Keep what is worth keeping. Rework in place. Do not create duplicate components or parallel folders. Do not delete anything without telling me first.
 
=====================================================================

THE PRODUCT
Use the text as a rule and never remove it, never leave notes inside my code and remove all notes inside my code, if ther is need for a note create an md file for it and that md file is subject to change and cant be committed , and never edit this file so this rule is used in all sessions.
And at the end of every session close all ports that was started on that session , no server should be running.

=====================================================================

RENTROLL — property management software for cross-border property owners: people who live or earn in the USA and own, develop or rent property in Nigeria, plus the Nigerian and American agencies that manage for them.

Multi-tenant SaaS. Many customer organisations use it. No organisation can ever see another's data.

Stack: React, TypeScript, Tailwind, shadcn/ui.

=====================================================================

BUILD CONSTRAINTS — NOT NEGOTIABLE

=====================================================================

- FRONTEND ONLY. No Supabase, no database, no auth logic, no API keys, no AI API calls.

- All data comes from accessor functions in src/data/. No component holds data inline.

- All types in src/types/index.ts. All money logic in src/lib/money.ts. All permission logic in src/lib/permissions.ts.

- Money values are objects: { amount, currency, fxRate?, fxDate? }. Never display a converted figure without the original available.

- Naira as ₦2,400,000. Dollars as $2,400.00. Money in any list or table is right-aligned, tabular figures, aligned on the decimal.

- RENT IS AN AMOUNT PLUS A CYCLE (annual, biannual, quarterly, monthly). Never assume monthly rent. Annual rent paid a year in advance is normal in Nigeria.

- Every rule that varies by place is a ROW IN A DATA TABLE with an effective_from date. Never write a percentage, cap, deadline or notice period into code.

=====================================================================

DESIGN — YOUR CALL, BUT MAKE IT LOOK PREMIUM

=====================================================================

Make this look like software a professional agency pays for. Take real design decisions: a palette with range, characterful typography, proper elevation and depth, generous photography, polished empty states, skeletons, hover and focus states, restrained motion. Do not produce a generic AI dashboard.

Only these are fixed, and they are functional not aesthetic:

- PHOTOGRAPHY IS THE CONTENT. Every property needs a cover photo and a gallery, every unit needs photos, every person needs an avatar. Use https://picsum.photos/seed/{unique-id}/1200/675 for properties and /400/400 for avatars so images stay stable across reloads.

- DESKTOP-FIRST FOR STAFF, at 1440px: persistent full-height sidebar, master-detail panes (list left, record right, list keeps its scroll position), dense sortable tables with a comfortable/compact toggle, command palette on Cmd+K, arrow keys through rows, Enter to open, Escape to close. Never a phone layout stretched across a monitor.

- MOBILE-FIRST FOR TENANTS AND FIELD STAFF: single column, bottom tabs, 44px minimum tap targets, high contrast for outdoor use. No washed-out greys.

- TWO LEVELS OF BRANDING. Platform brand (Rentroll: logo mark, wordmark, sidebar, sign-in, favicon, "Page — Rentroll" tab titles). Customer organisation brand (their logo and name at the top of receipts, statements, invoices, tenant portal and public application forms). A tenant receiving a receipt sees their agent's name, not ours.

- Money status colours (paid, due, overdue) must stay visually distinct from the brand colour.

=====================================================================

DATA MODEL

=====================================================================

Organisation, User, Membership, Role, Permission, Jurisdiction, FeeType, ScreeningCriteria, Property, Unit, Ownership, Party, Application, VerificationRecord, Tenancy, ChargeSchedule, Charge, Payment, Allocation, ComplianceTask, DocumentTemplate, Document, WorkOrder, Vendor, Inspection, OwnerStatement, SalesContract, InstalmentPlan, Milestone, Notification, AuditEntry.

- Every record carries organisationId.

- Ownership links an Owner to a Property or Unit with a percentage share and date range. Co-ownership must work.

- Tenancy attaches a Party to a Unit and generates a ChargeSchedule.

- Payment links to Charges through Allocation. Part payments are normal and must split correctly across rent and fees.

=====================================================================

TWO MARKETS, ONE CODEBASE

=====================================================================

Jurisdictions: NG-LA, NG-FCT, US-TX, US-FL, US-CA. Each row defines fee types and their calculation, caps on deposits and advance rent and application fees, notice periods, lease templates, whether e-signature is permitted per document type, statutory deadlines, required notices, currency and date format.

Onboarding asks which jurisdictions an organisation operates in and enables only those. A Lagos agency never sees FCRA screens. A Texas manager never sees stamp duty.

MOCK DATA MUST COVER BOTH: two Lagos properties on annual rent in naira with the Nigerian fee stack (agency fee, legal/agreement fee, caution deposit, service charge), two US properties on monthly rent in dollars with a security deposit, and one US-based owner who owns a Lagos property — that last one is the core customer.

Figures follow the property's jurisdiction. An owner's headline figure follows their reporting currency, with the operating figure, exchange rate and rate date beneath it.

=====================================================================

ACCESS CONTROL — FOUR INDEPENDENT LAYERS

=====================================================================

1. ORGANISATION — every row belongs to one, never crosses.

2. USER CLASS — INTERNAL (staff) or EXTERNAL (owner, tenant, applicant, vendor). External access comes from relationships, not job titles: an owner sees only what Ownership links to them, a tenant sees only their own tenancy, a vendor sees only work orders assigned to them.

3. PERMISSION — verb.object strings (property.create, tenancy.approve, payment.record, payment.void, statement.send, user.invite, fee_rules.edit, application.review, audit.view) grouped into editable presets stored as data:

   Admin — everything

   Manager — all operations within scope, no org settings or invites

   Agent — properties and tenancies within scope, records payments, CANNOT void a payment or send a statement

   Finance — all money org-wide, read-only properties, can void payments and send statements

   Field — assigned work orders and inspections only, no money at all

4. SCOPE — which properties. An Agent scoped to two properties sees only those two everywhere: lists, search, command palette, dashboard counts. Absent, not hidden.
sbp_v0_48746e30fe545ecfb432d957f6bbbe8aab4e360a
Gate in three places in this order: filter inside the src/data/ accessors first, then route guards, then hide navigation. Hiding navigation alone is not access control.

Export one can(permission, record?) helper. No component checks role names directly.

A user may belong to several organisations — show an organisation switcher. Never merge two organisations' data into one view.

Keep a DEV ROLE SWITCHER wrapped in import.meta.env.DEV so it cannot exist in a production build.

=====================================================================

FIVE INTERFACES — NOT ONE WITH THINGS HIDDEN

=====================================================================

MANAGER / AGENT — desktop back office. Dense, fast, keyboard-driven.

ADMIN — same shell plus Administration: users and roles, fee rules, jurisdictions, screening criteria, notification templates, AI settings, audit log.

OWNER — calm and sparse. Few figures, set large. No queues, no work lists. Reads like a good bank statement. They open it monthly, not daily.

TENANT — mobile, four things: What I owe, Pay, My receipts, Report a problem. Plain language — no "charge", no "arrears", no "tenancy". Understandable in five seconds.

FIELD / CARETAKER — mobile task list with a camera. Today's jobs, open, photo, close out. No money anywhere.

=====================================================================

FEATURES

=====================================================================

PROPERTIES

Properties list and detail with cover photo and gallery. Units with photos, occupancy, current tenancy and history. Owners with percentage shares. Documents with expiry reminders (Certificate of Occupancy, Governor's Consent, broker licence).

APPLICATIONS

Application settings at company level, overridable per property. APPLICATION FEE IS OPTIONAL AND SET PER PROPERTY: no fee, fixed fee, or custom amount — the agent decides per property. A unique shareable application link per property with copy button and QR code.

Public multi-step form, no login, saves progress, works on a bad connection: contact details with a confirmation code by email or WhatsApp, personal and household details, employment and income, previous landlord reference, identity verification, optional fee payment, submit. Co-applicants supported. Automated reminders when abandoned.

Agent side: applications list, detail with all answers, verification badge, references, fee status, and three actions — Approve, Decline, Request more information.

ONE PERSON RECORD THROUGHOUT: Applicant → Prospect → Approved → Tenant. Approving flows straight into the New Tenancy wizard with details prefilled. There is no separate verification app and no second user record.

THREE GOVERNMENT TOUCHPOINTS — SEPARATE SYSTEMS, NOT ONE

1. IDENTITY (Nigeria, NIMC/NIN) — about the PERSON, during application. A step INSIDE the application form, never a link to another app. Applicant enters NIN, consents, sees verified / not verified. Mock the result. NEVER STORE OR DISPLAY THE NIN. Store only status, which fields matched, provider name, provider reference, timestamp, consent record. No ID photos. Swappable provider adapter.

2. TENANCY REGISTRATION (Nigeria, LASRERA) — about the AGREEMENT, after signing. A Registration record on each tenancy: status (not started / pack ready / submitted / registered / rejected), reference number, submission date, fee paid, certificate document. On signing, generate a registration pack from the agreement plus party and property details, and create a task with reminders. Show status on the tenancy and on the tenant's portal — the tenant carries the legal duty. Manual mode behind an adapter interface. Do not imply automated filing.

3. AGENT LICENSING (Nigeria, LASRERA register) — about OUR CUSTOMER, at onboarding. Capture registration number, certificate upload and expiry. Show a "LASRERA registered" badge on that organisation's public forms and listings. Warn admin 60 and 30 days before expiry.

SCREENING AND ADVERSE ACTION — US JURISDICTIONS ONLY

- SCREENING CRITERIA per property: written, versioned, editable. Every decision records which criteria version was applied and the evidence relied on. Criteria apply consistently to every applicant.

- ADVERSE ACTION triggers on ANY of: denial, requiring a co-signer, increasing the deposit, or offering less favourable terms than advertised. Not just denial.

- TWO-STEP WORKFLOW where a consumer report was used: a pre-adverse action notice with a copy of the report and a waiting period, then a final notice.

- The notice template must contain the reporting agency's name and contact details, a statement that the agency did not make the decision, and the applicant's right to dispute. Log delivery method and date.

- Arrest records are never shown as a decision input.

- Retention period is a jurisdiction setting, default 5 years.

- We never generate screening reports ourselves. Integrate a licensed provider behind a swappable adapter and mock it for now.

TENANCIES

New Tenancy wizard: choose unit, choose or add tenant, set rent amount and cycle and dates, then FEES — the system reads the jurisdiction and shows the applicable fee stack already calculated, each row editable or removable, custom fees addable, refundable fees marked refundable, caps enforced from the jurisdiction row. Review shows the full itemised move-in total and the payment schedule to be generated. Confirm. Progress saved between steps.

Tenancy detail: charges, payments, balance, documents, compliance checklist, renewal date with days remaining.

RENT TIMELINE component: a horizontal bar across the tenancy period — paid portions filled, outstanding hollow, overdue marked, today marked with a vertical rule, expiry marked with days remaining under 120. Hover a segment for what it covers and the amount. Use it full width on tenancy detail, compactly in list rows, and stacked on the dashboard for tenancies expiring within 120 days. Must read correctly at 800px and at 200px.

LEASE DOCUMENTS

Template library. Every template flagged E-SIGNABLE or WET INK ONLY, driven by jurisdiction. Draft from template, edit variable clauses, send for signature. E-signature offered ONLY on e-signable templates; on wet-ink templates the button is replaced with "Print for physical signing" plus an upload slot for the scanned executed copy. Signature status view: who signed, who has not, reminders sent.

COMPLIANCE CHECKLIST — one component, jurisdiction-driven rows, each with status, owner and deadline:

  Nigeria: agreement issued to tenant, receipt issued for every payment, stamp duty (40-day countdown from signing), LASRERA registration submitted

  USA: lease executed, deposit held correctly, deposit return clock on move-out with itemised deductions, local rent registry filing where required

Present it as protection for the agent, not as admin.

MONEY

Charges list filtered by due, part-paid, paid, overdue. Record payment: amount, currency, date, method (card, transfer, cash, USSD, POS, ACH), reference, proof upload. MANUAL RECORDING MUST BE AS FAST AS CARD PAYMENT — most Nigerian rent arrives by transfer and cash.

ALLOCATION SCREEN: apply a payment across outstanding charges with a running remaining balance, plus an apply-automatically option filling oldest first.

RECEIPT: the organisation's logo, itemised breakdown of what the payment covered, reference number in monospace, and a Share button producing something a tenant is happy to receive on WhatsApp. Make this the best-looking artifact in the product.

Owner statements: income, expenses, management fee, net due, dual currency with exchange rate and date, PDF export.

THE APP NEVER HOLDS OR MOVES MONEY. Each organisation connects its own payment processor and funds settle directly to them. The app is the ledger, never the wallet. Build no wallet, no balance, no payout feature.

MAINTENANCE

Work orders list and detail: photos, status timeline, assigned vendor, cost, notes, close-out with photo evidence. Report-a-problem form, camera first. Vendors directory with trade, rate, job history. Inspections with photo checklists.

NOTIFICATIONS

Email and WhatsApp for Nigeria, email and SMS for the USA. Alert types with per-channel toggles and editable templates stored as data. Annual rent needs a long runway: 90, 60, 30 and 7 days before due. Monthly: 14 and 3 days. Also payment received (with receipt), part payment received (with balance), tenancy expiring at 120/90/60 days, application incomplete at 24 and 72 hours, work order status changes, compliance deadlines at 30 and 7 days. Every notification logged against the record it concerns.

AI FEATURES — interface only, realistic mocked responses. Never call an AI API from browser code. Never put an API key in the frontend. Every output labelled AI-drafted, editable before sending, with regenerate.

- Draft a message on any tenancy with money owed: tone selector (friendly reminder / firm / final notice), language selector (English / Pidgin), channel selector.

- Application summary: plain-language description, income against rent, verification and reference status, gaps and inconsistencies. IT MUST NOT SCORE, RATE, RANK OR RECOMMEND. Permanent line beneath it: "A person decides. This is a summary, not a recommendation."

- Maintenance triage: after a photo is attached, suggest category, urgency, trade needed and a drafted fault description. All editable.

- Explain this clause: select any lease clause, get plain English. Available to tenants.

- Ask about the portfolio, in the command palette: plain-language questions like "which tenancies expire in 90 days with rent above ₦3m" returning a FILTERED TABLE with applied filters shown as removable chips.

- Statement notes: a drafted paragraph explaining an owner's period.

- Listing description generated from a unit's facts.

- AI settings: each feature switchable off per organisation, and a log of every AI draft sent showing who sent it and whether it was edited.

DASHBOARD AND SETTINGS

Manager dashboard: money owed, collected this period, tenancies expiring within 120 days shown as rent timelines, open work orders, applications awaiting review, compliance items overdue.

First-run checklist: add a property, add a unit, add a tenancy, record a payment. Progress saved, dismissible.

"What is this?" help icons beside financial and legal terms — caution deposit, agency fee, allocation, service charge, stamp duty, adverse action — opening a two-sentence plain explanation. Help text stored as data.

Settings: organisation profile and logo, licence registration details, users and roles, jurisdictions and fee types as editable tables, screening criteria, notification templates, AI settings, payment processor connection (visual only), audit log.

IMPORT

Bulk import: upload a CSV of tenancies and a set of PDF agreements, map columns, preview what will be created, confirm. Build no named third-party integrations.

=====================================================================

BUILD ORDER — DO NOT BUILD EVERYTHING AT ONCE

=====================================================================

STAGE 1  Types, mock data with images covering both markets, money library, permission model, design system and tokens, app shell with sidebar and branding, sign-in screen, dev role switcher.

         STOP. Show me the shell at 1440px and the sign-in screen.

STAGE 2  Properties and units with photography. Manager dashboard.

         STOP. Show me the Properties list and one Property detail at 1440px.

STAGE 3  Tenancies, the tenancy wizard, the rent timeline.

STAGE 4  Money: charges, record payment, allocation, receipt, owner statements.

STAGE 5  Applications, verification, screening and adverse action, lease documents, compliance checklist.

STAGE 6  Work orders, vendors, inspections, people.

STAGE 7  Tenant, owner and field interfaces.

STAGE 8  AI features, notifications, settings, import, audit log.

At each stage tell me what you built and what you left alone. Do not move to the next stage until I confirm.

This project was built with [Lovable](https://lovable.dev).

**Live app**: https://rentroll-global-ledger.lovable.app

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/a5b3afd9-5e18-4f24-84cd-c13dd54e6c07).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```
