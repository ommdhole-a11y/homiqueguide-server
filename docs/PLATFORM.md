# HomiqueGuide marketplace platform

The user dashboard lives at **my.homiqueguide.com** (repo `homiqueguide-dashboard`) and talks to this API under `/api/app`. Staff moderate from the admin app under `/api/admin`. Accounts and sign-in are described in [ACCOUNTS.md](ACCOUNTS.md).

## What each role gets

| Role | Dashboard sections |
| --- | --- |
| Buyer / Tenant | Saved properties, My enquiries (with site visits) |
| Owner, Agent, Broker | My properties (7-step wizard, drafts, review), Leads (list + Kanban), Site visits, Follow-ups, Analytics |
| Agency (company) | Everything above for the company, plus Team: invites, roles (owner/admin/manager/agent), lead routing, performance, brokerage |
| Developer (company) | Projects, unit inventory grid, bookings, channel partners and their commissions, Team |
| Channel partner | Developer projects, register a buyer (first registration wins for 30 days), My registered leads, Commissions |

One account can hold several roles; the top bar switches the active role. Every request is checked on the server (`src/lib/access.js`); a record the caller may not see returns 404.

## Listing life cycle

`draft → pending (in review) → approved (live) | changes_requested | rejected`. Editing a live listing sends it back to draft. Owners can pause, resume, mark sold, duplicate or delete. Only `approved`, `Active`, unpaused listings appear on the public sites.

## Leads

Public enquiries (`POST /api/public/:region/properties/:slug/enquiry`) need consent, have a honeypot field and are rate limited. A repeat enquiry from the same mobile for the same listing within 30 days is attached to the existing lead. Company leads follow the company's routing rule. Opening a lead is written to the audit log.

## Notifications and email

In-app notifications always work. Email is sent only when SMTP is configured and the user's preference allows it. Reminders for follow-ups and visits run every 5 minutes.

## Environment

Provider settings go in `/root/homiqueguide-api-extra.env` on the VPS (appended to the API `.env` on every deploy):

```
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_USER=<mailbox>
SMTP_PASS=<mailbox password>
MAIL_FROM="HomiqueGuide <mailbox>"
```

Public sites need `NEXT_PUBLIC_DASHBOARD_URL` only if the dashboard is not at `https://my.homiqueguide.com`.
