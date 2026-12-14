# DealDesk

DealDesk is a proposal workflow for freelancers and small agencies. Claude writes proposal content and sends it to DealDesk through MCP. DealDesk stores it as a draft; a human reviews and edits it, publishes a public link, and receives the client's acceptance or decline. The app contains **no AI integration** and makes no model/API calls.

## Workflow
1. Connect your personal MCP URL to Claude.
2. Claude writes the full proposal and calls `create_proposal`.
3. DealDesk saves a draft marked `source=claude`.
4. Owner reviews and edits the draft in the dashboard (8-second refresh).
5. Only a signed-in human can publish. There is no MCP publish tool.
6. Client opens `/p/:slug` without login and accepts or declines.
7. DealDesk records views, responses and activity. The owner can schedule follow-ups, review workspace activity and see actionable notifications.

## Stack
React + Vite + React Router + plain CSS; Node.js ES modules + Express; Neon PostgreSQL via `pg`; official MCP SDK with stateless Streamable HTTP transport and Zod; bcryptjs + JWT; one Render web service.

## Setup
1. Create a Neon project/database and copy its PostgreSQL connection string (keep SSL enabled).
2. Copy `.env.example` to `.env` and set `DATABASE_URL`, `JWT_SECRET` (32+ random characters), `BASE_URL`, `SEED_DEMO=true`, `PORT=3000`, `NODE_ENV=development`.
3. Run:

```bash
npm install
npm --prefix client install
npm --prefix server install
npm run dev
```

Vite runs at `http://localhost:5173` and proxies API/MCP requests to Express on port 3000. For production-style local startup, run `npm run build` then `npm start` from the repository root.

Database tables and indexes are created automatically at startup. No schema migration step is required.

## Environment
| Variable | Purpose |
|---|---|
| DATABASE_URL | Neon PostgreSQL connection string |
| JWT_SECRET | JWT signing secret; 32+ characters |
| BASE_URL | App origin, e.g. `https://dealdesk.onrender.com` (no trailing slash) |
| SEED_DEMO | `true` creates demo login on first startup |
| PORT | Express port; Render provides this in production |
| NODE_ENV | Set `production` on Render |

Demo login: `demo@dealdesk.app` / `demo1234`. Demo MCP token is random and shown only in the authenticated dashboard. Keep it secret.

## Render deploy
1. Create a Render Blueprint from this repository; it reads `render.yaml`.
2. Set `DATABASE_URL` from Neon and `BASE_URL` to your Render service URL.
3. Blueprint generates `JWT_SECRET`; keep `SEED_DEMO=true` for the evaluator demo.
4. Deploy and check `/healthz` for `{"status":"ok"}`.

Required build command:

```bash
npm --prefix client install && npm --prefix client run build && npm --prefix server install
```

Start command: `npm --prefix server start`.

## Connect Claude
1. Sign in and copy the personal MCP URL from **Connect Claude**.
2. In Claude, go to **Settings → Connectors → Add custom connector**.
3. Paste the full MCP URL, including `/mcp/<personal-token>`.
4. Enable it. Available tools: `create_proposal`, `update_proposal`, `list_proposals`, `get_proposal`.

MCP URL is a bearer secret. Rotate the `users.mcp_token` database value if exposed.

## Demo prompt
> Create a client proposal in DealDesk for Acme Co. The project is a four-week website redesign with a total budget of $4,500 USD. Write a concise, client-ready summary; add sections for discovery and UX, visual design, responsive development, and launch/hand-off; include deliverables and a realistic four-week schedule; add priced line items whose total is exactly $4,500; set a reasonable validity date; and write clear payment, revision, and scope-change terms. Save it as a draft in DealDesk. Do not publish it.

Claude authors the complete text. DealDesk does not generate proposal content.

## API
Auth: `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/me`.

Owner workspace routes: `GET/POST /api/proposals`, `GET/PUT/DELETE /api/proposals/:id`, `POST /api/proposals/:id/publish`, `POST /api/proposals/:id/unpublish`, `PUT /api/proposals/:id/follow-up`, `GET /api/activity`, and `GET /api/notifications`. Editing is allowed only for draft/published; accepted/declined proposals are locked. Delete is draft-only. Follow-ups can be scheduled only for published proposals and are stored on the proposal record.

Public routes: `GET /api/public/:slug` (published/accepted/declined; `?preview=1` suppresses view count), `POST /api/public/:slug/respond` with `{action,name,comment}`.

MCP: `POST /mcp/:token`; invalid token is 401; GET/DELETE are 405. Tools are create/update draft/list/get only. There is intentionally no publish tool.

## Operational workspace\n- Separate Overview, Proposals, Clients, Follow-ups, Insights, Activity and Claude MCP sections.\n- Follow-up dates and notes persist in PostgreSQL and appear in the owner queue.\n- Activity history is sourced from `proposal_events`; actionable notifications are derived from Claude-created drafts, due follow-ups and recent client responses.\n- Clients are summarized from saved proposal history; the app does not fabricate client records.\n\n## Security
- bcrypt password hashing (cost 12), signed 7-day JWT, per-user ownership filters.
- Random 256-bit MCP tokens.
- 256 KB JSON body limit, Zod validation and bounded fields/arrays.
- Public API excludes owner identifiers, MCP token and client email.
- React renders Claude content as text; no `dangerouslySetInnerHTML`.
- No AI SDKs, provider keys, or AI requests.
- Never commit `.env` or live tokens.

## Acceptance checklist
- [ ] Connect Claude using the dashboard MCP URL.
- [ ] Ask Claude to create the Acme draft.
- [ ] Confirm draft appears without reload (8-second polling).
- [ ] Edit one line item and save.
- [ ] Publish from the dashboard.
- [ ] Open link in private browsing.
- [ ] Accept with name/comment.
- [ ] Confirm owner sees accepted status, view count and activity.

Claude connector and production acceptance test require a configured Neon DB, deployed Render service and live Claude session; those cannot be verified by a source build alone.
