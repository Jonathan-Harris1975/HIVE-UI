# HIVE workspace design contract

The common [Headend design contract](HEADEND-DESIGN.md) is the baseline shared with AIMS; this document describes HIVE-specific implementation.

HIVE is the private operator workstation, not a new production gateway. AIMS owns communications and outreach; HIVE links to the existing AIMS interface rather than copying its records.

## Ownership and navigation

- Overview: current exceptions, aggregate snapshot and evidence timestamps; direct links into Operations and Repositories. No second detailed alert feed or service inventory.
- Operations: one operational activity surface for scheduler receipts and alerts; correlated MAST alerts enrich the authoritative job entry rather than repeat the same job in a second feed. Unmatched alerts, review queue, maintenance and HIVE capability/read-only database preview retain their own evidence and controls.
- Repositories: repository release and service probe evidence, governed snapshots.
- Integrations: connectors and storage details, separate from HIVE feature readiness.
- Files: managed file workspace, preview and upload controls.
- Chat: conversations, drafting and analysis, public search, private browser task review. Keep the conversation and composer primary; move secondary controls into compact workspace navigation and disclosures without hiding route, privacy or credit implications.
- Private browser: a sibling Chat workspace surface, with consistent native navigation and a compact browser address/action bar, saved addresses, task permissions, evidence review and owner takeover. Prioritise the live viewport and preserve the separate security boundary.
- Restricted workspace, redaction and vault: dedicated access, custody and approval flows; do not coalesce security controls into ordinary chat.
- Execution: controlled plans and review decisions.
- Growth and spend: historical analysis and attributable provider charges.
- GitHub approvals: exact-head protected risk reviews and evidence.
- Communications: links to the authoritative embedded AIMS experience.

## Shared visual language

Canvas #061126; surface #0a192d; raised #10223a; cyan accent #24c8f0; body text #eaf7ff; muted #a9c1d1. Four-pixel rhythm, restrained 6/8px radii, flat surfaces and concise hierarchy; use solid cyan for primary actions, no decorative gradients. Three-lens indicators preserve familiar instrumentation but use green #6ee7b7 for confirmed success, amber #fcd34d for attention, red #fda4af for failure/urgent and neutral for informational/unknown or intentionally disabled status. Labels are enabled for new users; existing display preferences are respected and accessible names remain available.

Mobile acceptance starts at 320–360 CSS pixels: no clipped cards, overlapping actions, horizontal page overflow, duplicate job entries or disconnected navigation. Use touch-sized controls, wrapping identifiers and a compact composer that leaves usable conversation space.

Visual cohesion must not change authentication, browser task permissions, approval policy, model routing, storage custody, production behavior or CSP/script integrity.

## Evidence density and responsive workspace refinement

- Content pages use a compact shared introduction, wrapping action toolbar and 44px
  inputs/buttons. Avoid secondary hero cards that repeat the global page title.
- Repository production evidence groups only currently verified records under a
  disclosure. Active, incomplete, stale, unknown or contradictory evidence is not
  treated as healthy; explicit filters and search expose matching records directly.
  Governed snapshot gaps and additional workflow warnings remain separate from
  required release gates, and their evidence is retained.
- Integrations presents connector failures and AI Search diagnostics first; observed
  healthy and intentionally unconfigured connectors remain accessible in separate
  disclosures. Configuration and connection states are independent.
- Spend data uses a readable wrapping table with fixed numeric columns and keeps
  methodological limitations accessible. All operational controls and data remain
  present. No new write endpoints, providers or permission changes.

## Chat conversation layout

- An empty chat groups the welcome and composer in one centred reading column;
  a conversation moves the composer to the bottom while messages scroll naturally.
  The layout falls back to scrolling when height is limited.
- Message content takes precedence over decorative containers. Assistant replies
  use the reading canvas, user messages use a restrained surface, and copy,
  inspect, delivery warnings and evidence remain accessible.
- File attachment, chat mode, model selection and send/stop remain direct
  controls, with distinct automatic mode and model labels. Safety, history,
  credit and restricted-workspace status remain visible before sending.

### Native contextual navigation

Chat and the isolated private browser use the same single AIMS-style contextual
row: Chat, Private browser, New chat and Search the web. Compact screens retain
44px named icon actions. The viewer's shell fits the actual visual viewport,
not just the CSS layout viewport; navigation is outside the scrolling work
area. Changing orientation or visible height resizes the same remote session,
without changing its security boundary, approval or teardown policy.
