# Chess Coach Liu

Coaching management web application built with **Next.js (App Router)**, **TypeScript**, **Vanilla CSS**, **Drizzle ORM**, and **Neon PostgreSQL** — designed for a lightweight footprint and ready to deploy on **Vercel**.

## MVP Features

- **Student Summary (`/`)**: Roster overview with USCF ID & latest rating, chess.com ID & latest rating, latest national standing, enrolled classes, sessions attended, total paid, search & class filters, and Add/Edit/Delete modal.
- **Student Detail (`/students/[id]`)**: Full profile management plus Ratings history (`USCF` / `chess.com`), Standings history (e.g. `USCF top 100`, `USCF women's top 100`, `USCF under 10 top 100`, or custom), Attendance history, and Payment history with quick-add forms.
- **Classes (`/classes`)**: Create, edit, and delete classes with type (`general`, `endgame`, `middlegame`, etc.), location (`online` or `in person`), capacity, duration (minutes), and live enrollment counts.
- **Manual Sessions (`/sessions`)**: Log manual sessions by class and date/time, auto-pre-filling enrolled students with manual attendance toggles, plus class/student filters and Edit/Delete actions.
- **Payment Tracking (`/payments`)**: Record and edit payments across `paypal`, `zelle`, and `cash`, with total/monthly/per-source KPI cards and student/source filters.

## Database Schema

Defined in `src/db/schema.ts` with SQL migrations in `drizzle/`:

| Table | Columns |
| :--- | :--- |
| `students` | `id`, `name`, `uscf_id`, `chess_com_id`, `start_date`, `starting_rating`, `birthday`, `grade`, `city`, `created_at` |
| `classes` | `id`, `name`, `type`, `location`, `capacity`, `duration`, `created_at` |
| `student_classes` | `student_id` (FK), `class_id` (FK) — Student enrolled class IDs |
| `ratings` | `id`, `student_id` (FK), `source` (`USCF` \| `USCF Official` \| `chess.com`), `rating`, `supplement_date`, `is_provisional`, `provisional_games`, `recorded_at` |
| `standings` | `id`, `student_id` (FK), `type`, `datetime`, `ranking` |
| `payments` | `id`, `student_id` (FK), `datetime`, `amount`, `source` (`paypal` \| `zelle` \| `cash`) |
| `sessions` | `id`, `class_id` (FK, nullable on delete), `datetime` |
| `session_students` | `session_id` (FK), `student_id` (FK) — Session attendee student IDs |

## API Endpoints

- `GET /api/health` — App and PostgreSQL schema readiness check
- `GET / POST /api/students` and `GET / PATCH / DELETE /api/students/[id]`
- `GET / POST /api/ratings`, `POST /api/ratings/sync` (manual USCF + chess.com Rapid sync for all students or `{ studentId }`), and `DELETE /api/ratings/[id]`
- `POST /api/schedules/sync-uscf` — Private Vercel Schedule handler (`schedule/v1beta`) triggered daily by `vercel.json` (`sync-uscf-ratings`)
- `POST /api/schedules/increment-grades` — Private Vercel Schedule handler (`schedule/v1beta`) triggered annually on August 31 at 12:00 AM `America/Los_Angeles` by `vercel.json` (`increment-student-grades`)
- `GET / POST /api/standings` and `DELETE /api/standings/[id]`
- `GET / POST /api/classes` and `PATCH / DELETE /api/classes/[id]`
- `GET / POST /api/sessions` and `PATCH / DELETE /api/sessions/[id]`
- `GET / POST /api/payments` and `PATCH / DELETE /api/payments/[id]`

## Local Quickstart (Neon-first, No Docker Required)

1. Copy `.env.example` to `.env.local` and set your Neon connection strings:
   - `DATABASE_URL`: Neon **pooled** connection string (`-pooler` hostname)
   - `DATABASE_URL_UNPOOLED`: Neon **direct** connection string (used by Drizzle Kit migrations)
   - *(Tip: if `pg` warns about `sslmode=require`, switch it to `sslmode=verify-full`.)*
2. Apply migrations:

   ```bash
   npm run db:migrate
   ```

3. Start the dev server:

   ```bash
   npm run dev
   ```

Open [http://localhost:3000](http://localhost:3000). The app builds and renders cleanly even before `DATABASE_URL` is configured, showing a setup banner until connected.

*(An optional `docker-compose.yml` from the original starter remains in the repo if you ever want a local Postgres container, though Neon requires zero local Docker setup.)*

### Running Locally Against the Production Database

To occasionally run local dev against the live production database:

1. Put your production pooled `DATABASE_URL` in `.env.prod.local` (already gitignored via `.env.*.local`), copied from your Neon dashboard (or Vercel → Storage → `neon-lime-ball` → Open in Neon → Connection string). Note that Vercel stores `DATABASE_URL` as a Production Secret, so `vercel env pull` will not return it.
   - Keep it named **`.env.prod.local`** (not `.env.production.local`) so Next.js will not auto-load it during `next build` or `next start`.
2. Start the dev server with the `--prod-db` flag (or the shortcut script):

   ```bash
   npm run dev:prod-db
   # or choose any port:
   npm run dev -- --prod-db -p 3001
   ```

   This uses a separate `.next-prod-db` build directory so it can run side-by-side with `npm run dev` on port `3000`. It prints a terminal warning with the target database hostname and displays a sticky red **PROD DB** warning banner in the UI so live writes are unmistakable. Normal `npm run dev` continues to use `.env.local` with no banner.

## Useful Scripts

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start Next.js development server (uses `.env.local`) |
| `npm run dev -- --prod-db` / `npm run dev:prod-db` | Start dev server against `.env.prod.local` with a terminal warning and sticky UI banner |
| `npm run build` | Production build |
| `npm run typecheck` | Run `tsc --noEmit` |
| `npm run lint` | Run ESLint |
| `npm run db:generate` | Generate a Drizzle migration after editing `src/db/schema.ts` |
| `npm run db:migrate` | Apply pending migrations from `drizzle/` |
| `npm run db:studio` | Open Drizzle Studio |

## Deploying to Vercel + Neon

1. Push updates to `rebekahliu/chesscoachliu` on GitHub.
2. Link a Neon Serverless Postgres database under **Storage** in Vercel (sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED`).
3. Set the Vercel Build Command to `npm run db:migrate && npm run build` (or run `DATABASE_URL_UNPOOLED=... npm run db:migrate` manually once).
4. *(Optional)* Add `USCF_API_KEY` (generated at https://ratings.uschess.org/portal/api-access) in Vercel environment variables so the daily `sync-uscf-ratings` Vercel Schedule (`vercel.json`, runs at 6:00 AM `America/Los_Angeles`) and manual **Sync Ratings** buttons use authenticated API 2.0 requests for live USCF lookups. Both **Current (live)** USCF Regular ratings (`source = "USCF"`), **Official monthly supplement** ratings (`source = "USCF Official"`, including `supplement_date`, `is_provisional`, and `provisional_games`), and **chess.com Rapid** ratings (`chess_rapid.last.rating` under `source = "chess.com"`, via the public Chess.com Published-Data API) are synced idempotently.
