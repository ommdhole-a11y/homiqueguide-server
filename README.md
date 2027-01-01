# HomiqueGuide API Server

Shared backend for HomiqueGuide **Admin Panel**, **India**, **UK**, and **US** websites.

## Quick start

```bash
cd server
npm install
npm run seed   # optional — also auto-seeds on first start
npm run dev
```

API base: `http://localhost:4000`

Admin login (default):
- Email: `admin@homiqueguide.com`
- Password: `admin123` on your own computer only. Set `ADMIN_PASSWORD` for a server; if it is missing there, a random one is made and printed once in the log.

## Endpoints

### Auth (admin)
- `POST /api/auth/login` `{ email, password }`
- `GET /api/auth/me` (Bearer token)

### Admin CRUD (Bearer token)
- `/api/properties` GET | POST | PUT `/:id` | DELETE `/:id`
- `/api/leads` GET | PATCH `/:id` | DELETE `/:id`
- `/api/faqs` GET | POST | PUT `/:id` | DELETE `/:id`
- `/api/seo-pages` GET | POST | PUT `/:id` | DELETE `/:id`
- `/api/settings` GET | PUT `/:region`
- `/api/dashboard/stats`

### Public (websites)
- `GET /api/public/:region/properties`
- `GET /api/public/:region/properties/:slug`
- `GET /api/public/:region/faqs`
- `GET /api/public/:region/seo-pages`
- `GET /api/public/:region/settings`
- `POST /api/public/:region/leads`

`:region` = `India` | `UK` | `US` (case-insensitive)
# homiqueguide-server
