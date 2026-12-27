# circle-ghl-sync

Tags new Circle community members in GoHighLevel with `joined-community`.

cron-job.org calls `/api/sync` on a schedule. Each run makes **1 Circle Admin API call** (the newest 25 members), then for each member finds or creates the GHL contact by email and adds the tag if it is missing. Nothing is stored, and running it twice never causes harm.

## Endpoints

All of them need your `CRON_SECRET` (header `Authorization: Bearer <secret>`, or `?secret=<secret>` for a quick browser test).

| Route | What it does | Circle calls |
|---|---|---|
| `/api/sync` | The scheduled job. Newest 25 members, upsert and tag in GHL. | 1 |
| `/api/circle-check` | Run once. Tells you whether Circle lists newest first. | 1 |
| `/api/backfill?page=1` | One-off. Tags everyone already in the community, one page per request. | 1 per page |
| `/api/health` | Shows which env vars are set. With `?check=access` it also reads each configured access group. | 0 (1 per group with `check=access`) |
| `POST /api/invite` | Gives an email access to a Circle access group (AI Fluent). See below. | 1 to 4 |
| `POST /api/revoke` | Removes an email from the access group (refunds). | 1 |

`/api/invite` and `/api/revoke` use `INVITE_SECRET` instead (they fall back to `CRON_SECRET` when it is empty).

## Give someone AI Fluent access: POST /api/invite

```
POST /api/invite
Authorization: Bearer <INVITE_SECRET>
{ "email": "jane@example.com", "name": "Jane (optional)", "group": "ai-fluent" }
```

It adds the email to the Circle access group "ai fluent paid" (id 184536), which unlocks every AI Fluent space. If the person has no Circle account yet, it creates one and Circle sends its invitation email. `email`, `group` and `name` can come as a JSON body, a form body or a query string.

| Result | Meaning | Circle calls |
|---|---|---|
| `status: "added"` | Already in the community, now in the group. | 1 |
| `status: "invited"` | New person: created, invited and added. | 3 (4 if Circle was slow to show the new member) |
| `status: "already_had_access"` | Was already in the group. | 1 |
| 400 | Bad email, unknown group, bad JSON. | 0 |
| 401 | Wrong or missing secret. | 0 |
| 502 | Circle failed. `step` is `add`, `create` or `add_after_create`. | 1 to 4 |

Only groups listed in `ACCESS_GROUPS` can be granted. Every response for a known group includes `fallback_invite_url`. Emails in responses and logs are masked.

GHL setup: a workflow triggered by the AI Fluent purchase, action **Custom Webhook**, method POST, URL `https://<app>.vercel.app/api/invite`, header `Authorization: Bearer <INVITE_SECRET>`, JSON body `{"email":"{{contact.email}}","name":"{{contact.name}}","group":"ai-fluent"}`. Follow it with an action that adds a tag such as `ai-fluent-access`. Optionally, if the webhook fails, email the contact the `fallback_invite_url`.

After deploying, open `/api/health?check=access&secret=...` once. It should show "ai fluent paid", status `active`.

## 1. Get the two tokens

- **Circle:** Settings > Developers > Tokens > create an **Admin V2** token.
- **GHL:** open the sub-account > Settings > Private Integrations > create one with scopes `contacts.readonly` and `contacts.write`. Copy the token.
- **CRON_SECRET:** any long random string you make up.

## 2. Deploy on Vercel

1. Push this folder to a GitHub repo, then in Vercel choose **Add New > Project** and import it. (Or run `npx vercel` in this folder.)
2. Project > Settings > Environment Variables. Add:
   - `CIRCLE_ADMIN_TOKEN`
   - `GHL_TOKEN`
   - `CRON_SECRET`
   - optional: see `.env.example`
3. Redeploy so the variables apply.

## 3. Check it (about 2 Circle calls in total)

Replace `YOUR-APP` and `YOUR_SECRET`:

1. `https://YOUR-APP.vercel.app/api/health?secret=YOUR_SECRET` should show three `true` values.
2. `https://YOUR-APP.vercel.app/api/circle-check?secret=YOUR_SECRET` should say `"orderDetected":"newest_first"`.
   - If it says `oldest_first`, set `CIRCLE_ORDER=oldest_first` in Vercel and read the budget note below.

## 4. Backfill the people already in the community

Open `https://YOUR-APP.vercel.app/api/backfill?secret=YOUR_SECRET&page=1` and keep going with `page=2`, `page=3` until the response says `"done":true`. Each page is 100 members and costs 1 Circle call. 500 members is 5 calls.

## 5. Schedule it on cron-job.org

- URL: `https://YOUR-APP.vercel.app/api/sync`
- Request method: GET
- Advanced > Headers: `Authorization` = `Bearer YOUR_SECRET`
- Request timeout: 30 seconds
- Turn on notification on failure. The route returns HTTP 500 when any member fails and 502 when Circle fails, so cron-job.org will flag it.

### Budget: 1,000 Circle calls

Circle's docs describe the Admin API allowance as a **monthly** quota that depends on your plan, so check yours under your Circle admin settings. Per the numbers you gave, 1,000 a month works out to about 32 runs a day.

cron-job.org cannot do an exact "every 45 minutes". A cron pattern of `*/45` gives uneven gaps (:00, :45, :00). Use one of these instead:

| Schedule | Runs a day | Calls a month |
|---|---|---|
| Hourly | 24 | 720 |
| Hourly plus a :30 run in your 8 busiest hours | 32 | 960 |

Keep about 40 calls a month spare for `/api/circle-check` and the backfill. With `oldest_first`, each run costs 2 to 3 calls, so an hourly schedule would not fit in 1,000 a month. In that case run it every 2 to 3 hours.

### If more than 25 people could join between runs

Raise `LATEST_COUNT` (up to 100). It still costs **1 Circle call**. Only the GHL side does a bit more work.

## What the response looks like

```json
{ "ok": true, "circleCalls": 1, "fetched": 25, "processed": 2, "tagged": 2,
  "alreadyTagged": 0, "skipped": 23, "failed": 0, "errors": [], "warnings": [] }
```

- `tagged`: tag newly added in GHL
- `alreadyTagged`: contact already had it
- `skipped`: no email, or already handled by this warm server instance
- `warnings`: only appears if Circle returns oldest first while `CIRCLE_ORDER=newest_first`

Logs are in Vercel > your project > Logs. Emails are masked there (`j***@example.com`).

## Troubleshooting

| You see | Cause and fix |
|---|---|
| `Circle returned 401 ... The API token is invalid` | Wrong token type. Use an **Admin V2** token. The code sends `Authorization: Bearer <token>`. |
| `Circle returned 403` | The token's admin lost admin rights, or the plan has no Admin API access. |
| `GHL ... returned 401` | Wrong or expired Private Integration token. |
| `GHL ... returned 403 ... token does not have access to this location` | The token is not tied to the sub-account that holds your contacts. Best fix: create the Private Integration inside that sub-account (sub-account Settings > Private Integrations) and use that token. Other fix: to keep an agency-level token, set `GHL_LOCATION_ID` to the sub-account's Location ID. |
| `GHL ... returned 403` (other message) | Add the `contacts.write` scope to the integration. |
| `GHL ... returned 422` | With a sub-account token, `GHL_LOCATION_ID` must be empty (GHL rejects it). With an agency token it must be set. |
| Duplicate contacts in GHL | The email someone used in Circle differs from the one on their GHL contact. The upsert matches on email, so a different email makes a new contact. |
| Nobody gets tagged, no errors | Check `CIRCLE_ORDER`. Run `/api/circle-check`. |

## Develop locally

```bash
npm install
cp .env.example .env.local   # fill in the three required values
npm run dev                  # http://localhost:3000
npm test                     # mocked tests, no real API calls
```

## Notes on the GHL calls

- `POST /contacts/upsert` finds or creates by email. It is sent without `locationId` unless `GHL_LOCATION_ID` is set for an agency-level token, and always without `tags` (upsert would replace the contact's existing tags).
- `POST /contacts/{id}/tags` only adds. Existing tags stay. GHL creates the tag if it does not exist yet.
- 429 and 5xx responses are retried up to 4 times with backoff.
- Version header is `2021-07-28`. Override with `GHL_API_VERSION` if GHL asks for another.
