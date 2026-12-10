# Accounts API (Phase 0 and 1)

Base path: `/api/account`. Used by the dashboard at my.homiqueguide.com.

## How sessions work

- Login creates a row in `user_sessions` and sets an **httpOnly** cookie `hq_session`. The cookie is Secure in production, SameSite=Lax, and has Domain=`COOKIE_DOMAIN`.
- Only a keyed hash of the token is stored.
- Lifetime: 1 day, or 30 days with "remember me" (sliding).
- Every write request must send the header `X-HQ-Client: 1`. Without it the API answers 403; this is the CSRF guard.
- Clients call the API with `fetch(..., { credentials: 'include' })`.
- Admin panel auth is separate: `/api/auth/login` returns a JWT for **staff only** (role `admin` / `super_admin`). Public accounts have role `member` and get 401 on every admin route.

## Endpoints

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/config` | – | Which methods work now: `smsOtp`, `emailReset`, `google`, plus dev-mode flags |
| POST | `/otp/send` | `phone, purpose` (`signup`/`login`/`reset`) | 30 s cooldown, 5 per number per hour, 15 per IP per hour. Login/reset answer the same for unknown numbers |
| POST | `/otp/verify-signup` | `phone, code` | Returns `phoneTicket` (valid 15 min) for `/register` |
| POST | `/register` | `name, email, phone, password, confirmPassword, accountType, acceptTerms, phoneTicket?, company?, remember?` | 400 with `fields` on validation errors, 409 on duplicate email/phone. Sets session |
| POST | `/login` | `email, password, remember?` | Locks the account for 15 min after 5 failures (423). Same message for unknown email |
| POST | `/login/otp` | `phone, code, remember?` | Code: 6 digits, expires in 5 min, max 5 attempts, single use |
| GET | `/me` | – | Current account (401 if signed out) |
| PATCH | `/me` | `name, profile{city,address,companyName,companyWebsite,reraNumber,gstNumber,about}` | |
| POST | `/password/change` | `currentPassword, newPassword` | Signs out every other device |
| POST | `/password/forgot` | `identifier` (email or phone) | Always the same generic answer. Email: one-time link, 30 min. Phone: OTP |
| POST | `/password/reset` | `token` or `phone+code`, `password, confirmPassword` | Signs out all devices |
| GET | `/sessions` | – | Your active sessions |
| DELETE | `/sessions/:id` | – | Only your own sessions (another user's id returns 404) |
| POST | `/logout` | – | |
| POST | `/logout-all` | – | |
| GET | `/google/start?type=&remember=1` | – | Redirects to Google (state + nonce in a signed cookie) |
| GET | `/google/callback` | – | Verifies state, nonce, issuer, audience, expiry and email_verified, then redirects to `DASHBOARD_URL/auth/google` |

Account types: `buyer, tenant, owner, agent, broker, agency, developer, channel_partner`. Agency and developer accounts require `company.name`.

## Environment variables

See `.env.example`. These matter in production:

| Variable | Value on the VPS |
|---|---|
| `NODE_ENV` | `production` (secure cookies, no dev-mode SMS/email) |
| `JWT_SECRET` | 32+ random characters (the server refuses to start otherwise) |
| `DASHBOARD_URL` | `https://my.homiqueguide.com` |
| `COOKIE_DOMAIN` | `.homiqueguide.com` |
| `CORS_ORIGINS` | the existing list plus `https://my.homiqueguide.com` |
| `RATE_LIMIT_SKIP_IPS` | the VPS public IP (the Next.js sites render through the public API URL) |
| `SMS_PROVIDER` + keys | `msg91` or `twilio`. Leave empty until you have keys; OTP features then show as "coming soon" |
| `SMTP_*`, `MAIL_FROM` | Leave empty until ready; email reset then shows as unavailable |
| `GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI` | Redirect URI: `https://api.homiqueguide.com/api/account/google/callback` |

### Google Cloud Console settings

- **Authorised JavaScript origin:** `https://my.homiqueguide.com`
- **Authorised redirect URI:** `https://api.homiqueguide.com/api/account/google/callback`

## Tests

`npm test` runs 20 end-to-end tests against a temporary database. They cover:
- admin protection and forged tokens
- the CSRF header
- registration rules and duplicates
- lockout
- OTP limits
- session revocation and IDOR
- reset flows
- the Google state check
- the audit log
- rate limits

## Database

Migrations live in `src/migrations.js` and run at startup. Each one is recorded in `schema_migrations`.

`001_accounts_and_security` adds these to `users`:
- `phone`
- `email_verified`, `phone_verified`
- `status`
- lockout fields
- `deleted_at`

It also creates these tables:
- `user_roles`
- `user_profiles`
- `user_sessions`
- `otp_codes`
- `password_resets`
- `oauth_accounts`
- `audit_logs`
