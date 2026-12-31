# Progress - Personal Task & Habit Tracker

A full-stack productivity application built with Next.js for managing tasks, habits, groups, and labels with hierarchical organization and progress tracking.

## Demo

![Progress: the dashboard, a task tree expanded, a leaf task ticked complete so its parents' progress moves, the habits calendar, and the dashboard again](docs/demo/demo.gif)

The recording is the real app running a production build against a local Postgres seeded with fictional data
through its own REST API (`scripts/demo/`, see [Local demo](#-local-demo)). Still:
[docs/demo/poster.png](docs/demo/poster.png). Video: [demo.webm](docs/demo/demo.webm), [demo.mp4](docs/demo/demo.mp4).

Live at https://progress.bhushan.fun, behind Google sign-in. The one public page is the product page,
[`/about`](https://progress.bhushan.fun/about), which plays the same recording from `public/demo/`
(`isPublicPath` in `auth.config.ts` is the allowlist).

## ✨ Features

### Task Management
- 📋 Hierarchical task structure with unlimited nesting
- 🎯 Progress tracking with automatic inheritance
- 📅 Start dates and deadlines
- 🏷️ Labels and groups for organization
- 🗄️ Archive a finished goal with everything under it, and restore it later
- 🔍 Global search across all tasks

### Habit Tracking
- 📆 Daily, weekly, monthly, and yearly habit types
- 🔥 Streak tracking
- 📊 Visual calendar view with progress indicators
- 🎯 Target count and current count tracking
- 📈 Progress visualization

### Organization
- 📁 Groups for categorizing tasks and habits
- 🏷️ Custom colored labels
- 🔗 Link habits to parent tasks
- 🔄 Automatic progress inheritance in task hierarchies

### User Experience
- 🔐 Secure authentication with Google OAuth
- 🎨 Clean, modern UI with Tailwind CSS
- 📱 Responsive design
- 🚀 Fast search with debouncing
- 📊 Real-time progress updates

## 🛠️ Tech Stack

### Frontend
- **Framework:** Next.js 16.2 (App Router)
- **Language:** TypeScript
- **Styling:** Tailwind CSS 4.0
- **UI Components:** Radix UI, Shadcn/ui
- **Forms:** React Hook Form + Zod
- **Icons:** Lucide React

### Backend
- **Runtime:** Node.js 20
- **Database:** PostgreSQL 16
- **ORM:** Prisma 6.19
- **Authentication:** NextAuth.js 5.0
- **API:** Next.js API Routes

### DevOps
- **Deployment:** Vercel / AWS Lightsail
- **Database Hosting:** Neon / Self-hosted
- **Containerization:** Docker
- **Reverse Proxy:** Nginx (for self-hosted)

---

## 📦 Local Development Setup

### Prerequisites
- Node.js 20+
- PostgreSQL 16+ (or Docker)
- npm or yarn

### Installation

1. **Clone the repository**
   ```bash
   git clone https://github.com/satyasaibhushan/Progress.git
   cd Progress
   ```

2. **Install dependencies**
   ```bash
   npm ci
   ```

3. **Set up environment variables**
   ```bash
   cp .env.example .env
   ```

   Edit `.env` and add:
   ```bash
   DATABASE_URL="postgresql://user:password@localhost:5432/progress_db"
   NEXTAUTH_URL="http://localhost:3000"
   NEXTAUTH_SECRET="your-secret-here"  # Generate: openssl rand -base64 32
   GOOGLE_CLIENT_ID="your-google-client-id"
   GOOGLE_CLIENT_SECRET="your-google-client-secret"
   ```

4. **Set up database**
   ```bash
   # Using Docker (recommended for development)
   docker compose up -d

   # Or install PostgreSQL manually
   ```

5. **Run migrations**
   ```bash
   npm run db:deploy
   ```

6. **Start development server**
   ```bash
   npm run dev
   ```

7. **Open browser**
   - Navigate to `http://localhost:3000`
   - Sign in with Google

---

## 🎬 Local demo

Reproduces `docs/demo/` with fictional data and no Google account. The three scripts in `scripts/demo/` only talk to
the running app and its database: `setup.mjs` creates the demo user and a database session row (the app uses
database sessions, so no auth code is bypassed), `seed.mjs` creates groups, labels, a task hierarchy, habits, and four
weeks of habit logs through the REST API, and `capture.mjs` drives one session in Chromium while Playwright records it.

```bash
docker compose up -d
npm ci
cp .env.example .env            # DATABASE_URL as in the example; NEXTAUTH_SECRET any 32+ characters;
                                # GOOGLE_CLIENT_ID/SECRET can be placeholders, sign-in is not used
npm run db:deploy
npm run build && npm run start  # production build, so no dev overlay appears in the recording
node --env-file=.env scripts/demo/setup.mjs   # prints DEMO_SESSION_TOKEN=…
DEMO_SESSION_TOKEN=… node scripts/demo/seed.mjs
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright/index.js DEMO_SESSION_TOKEN=… node scripts/demo/capture.mjs
```

`capture.mjs` writes `poster.png` and `demo.webm`, plus `demo.mp4` and `demo.gif` when `ffmpeg` is on `PATH`.
It resets the one task it completes, so it can be rerun on the same database. Playwright is not a project dependency.

---

## 📚 Project Structure

```
Progress/
├── app/                      # Next.js app directory
│   ├── (dashboard)/         # Dashboard layout group
│   │   ├── tasks/          # Tasks page
│   │   ├── habits/         # Habits page
│   │   ├── groups/         # Groups page
│   │   └── labels/         # Labels page
│   ├── api/                # API routes
│   │   ├── auth/          # NextAuth handlers
│   │   ├── tasks/         # Task endpoints
│   │   ├── habits/        # Habit endpoints
│   │   ├── groups/        # Group endpoints
│   │   ├── labels/        # Label endpoints
│   │   └── search/        # Search endpoint
│   └── layout.tsx         # Root layout
├── components/              # React components
│   ├── tasks/             # Task components
│   ├── habits/            # Habit components
│   ├── groups/            # Group components
│   ├── labels/            # Label components
│   ├── shared/            # Shared components
│   ├── layout/            # Layout components
│   └── ui/                # Shadcn UI components
├── lib/                    # Utility libraries
│   ├── api/               # API client functions
│   ├── validations/       # Zod schemas
│   ├── prisma.ts          # Prisma client
│   ├── auth.ts            # NextAuth config
│   └── utils.ts           # Helper functions
├── prisma/                 # Database
│   └── schema.prisma      # Database schema
├── scripts/                # Deployment scripts
│   ├── deploy.sh          # Production deployment
│   ├── backup.sh          # Database backup
│   ├── restore.sh         # Database restore
│   └── monitor.sh         # System monitoring
└── public/                 # Static assets
```

---

## 📝 Available Scripts

```bash
# Development
npm run dev          # Start development server
npm run build        # Build for production
npm run start        # Start production server
npm run lint         # Run ESLint
npm run typecheck    # Run TypeScript checks
npm test             # Run unit tests
npm run test:integration # Run API and database tests (requires DATABASE_URL)
npm run verify       # Run tests, lint, and type checks
npm run db:reconcile # Repair cached habit/task progress from source data

# Database
npm run db:deploy             # Run committed migrations (prod)
npx prisma migrate dev        # Create and run migrations (dev)
npx prisma studio             # Open Prisma Studio
npx prisma generate           # Generate Prisma Client

# Deployment (Self-hosted)
./scripts/deploy.sh    # Deploy to production
./scripts/backup.sh    # Backup database
./scripts/restore.sh   # Restore database
./scripts/monitor.sh   # View system stats
```

---

## 🚦 Status and limitations

- Deployed at https://progress.bhushan.fun on Vercel with a Neon database; a self-hosted Docker and Nginx path is also kept.
- Single-user by design: every task, habit, group, and label belongs to the signed-in Google account.
- The remote MCP endpoint and its OAuth server are documented in [docs/mcp.md](./docs/mcp.md).
- The demo scripts are local-only helpers; the application itself has no demo mode or auth bypass.

---

## 🗄️ Database Schema

Key models:
- **User:** User accounts (Google OAuth)
- **Task:** Hierarchical task structure with progress tracking
- **Habit:** Habits with daily/weekly/monthly/yearly tracking
- **HabitLog:** Individual habit completion logs
- **Group:** Organization groups for tasks and habits
- **Label:** Color-coded labels for categorization

See full schema: [prisma/schema.prisma](./prisma/schema.prisma)

### Data consistency

- Habit logs are the source of truth for habit counts and progress. A database trigger keeps the cached `currentCount` value synchronized.
- A task's progress is derived from its descendant leaf tasks and directly linked habits. Parent caches are reconciled after every hierarchy, importance, progress, or habit-log change.
- Labels and groups inherited through a task hierarchy retain provenance, so reparenting or detaching an item removes only inherited organization and preserves direct choices.
- A task or habit cannot escape an ancestor's date bounds. Reconciliation repairs older rows after migrations.

After upgrading an existing database, deploy migrations and run one reconciliation pass:

```bash
npm run db:deploy
npm run db:reconcile
```

Vercel production deployments run committed migrations before building the
application. Preview deployments build without changing the database.

The integration tests call the API route handlers in-process, so they need a migrated
database but no running server or session cookie. Each file creates its own account and
removes it afterwards. Use a disposable database:

```bash
docker run -d --rm --name progress-test -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:17-alpine
export DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/postgres
npm run db:deploy
npm run test:integration
npx tsx scripts/benchmark-mutations.ts # Query counts and latency per mutation
```

`tests/cleanup-test-data.sh` empties an account through a running server. It requires
`SESSION_COOKIE` and `ALLOW_DESTRUCTIVE_CLEANUP=true`.

---
