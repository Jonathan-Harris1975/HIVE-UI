# Growth intelligence console

Open **Operations → Growth intelligence**, select a month and choose **View report**. Both panels read retained AIMS aggregate snapshots independently. Opening the page never triggers collection. A missing section does not suppress the other section and is not a zero.

The same-origin Worker accepts only the two exact GET routes, one valid month parameter, a signed HIVE console session, and the existing configured admin role. It uses the existing AIMS server binding and forwards no cookies, URL selections or browser credentials. Responses are size-bounded, stripped to the view contract, and not cached. The two AIMS sources must be deployed independently; before that, the panel accurately reports no available evidence.

| View | AIMS source | Evidence boundary |
| --- | --- | --- |
| Brand | `GET /audits/brand-social-council/intelligence?month=YYYY-MM` | Source-by-source coverage and comparable metrics. Opportunity counts are review evidence only. Facebook group posting and moderation remain manual. |
| Commercial | `GET /ops/commercial-intelligence/monthly?month=YYYY-MM` | Earned royalties and locked commissions are distinct from cash paid. Pending/reversed affiliate actions are not income. Outbound clicks are not sales. Partial inputs do not imply break-even. |

When AIMS supplies them, the Brand view shows the last retained automated collection observation and a separate aggregate Outreach review-queue result. A handoff is not an approved send. The Worker drops individual identifiers, contact records, candidate links and unknown fields. Older snapshots without these sections still load, and unavailable counts are not zero.

Acceptance: use a provider-isolated fixture with one known month, one observed zero, one unavailable source and distinct earnings/cash. Verify auth and scope first, and compare the rendered rows to the same month and evidence definitions. Do not use this UI to activate providers, create import rows, send outreach, or mark any roadmap item operationally accepted.
