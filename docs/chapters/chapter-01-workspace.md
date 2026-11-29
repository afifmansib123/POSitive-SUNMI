# Chapter 1: Workspace and local environment

The empty shell everything else goes into: one repository for all apps, the tools that build it, a database and a message broker on your machine, and a backend that starts, checks its settings and answers a health request. No business code yet.

Tag `ch01`. To see the repository exactly as this chapter left it: `git checkout ch01` (and `git checkout main` to come back).

**How to read these chapters.** Each step says why it exists, gives the commands in the order they were run, shows one file in full so you can see how that kind of file is written, then lists the other files written the same way so you can open and compare them. Each step ends with a check: a command and what you should see.

**Before you start** you need Node 22 or newer (`node -v`), Git, pnpm, and Docker running. On this Mac Docker runs through Colima, so after a reboot run `colima start` first.

The commands below have `# notes` after them saying what you should see. The Mac's default shell (zsh) does not accept those until you run this once:

```bash
echo 'setopt interactivecomments' >> ~/.zshrc && source ~/.zshrc
```

| Step | What it does |
| --- | --- |
| 1.1 | Workspace: one repository, pnpm, Turborepo |
| 1.2 | Backend app: NestJS, a health endpoint, everything under `/v1` |
| 1.3 | Local services with Docker: Postgres and Mosquitto |
| 1.4 | Validated environment: the backend refuses to start with a wrong setting |
| 1.5 | Project documents: requirements, rules, handoff |

---

## 1.1 Workspace

**Why.** One repository holds the backend, later the web app and the Android app, and the packages they share. The requirements need the same pricing engine on the terminal and the backend, and that only works if both import one package. pnpm links the packages; Turborepo builds them in the right order.

**Commands**

```bash
mkdir POSitive-SUNMI && cd POSitive-SUNMI
git init -b main
npm i -g pnpm@12.23.0
mkdir -p apps packages docs/chapters docs/requirements infra
```

**The files, in full.** There are only four and each is short, so all are shown.

`package.json`: the root is not an app. It only holds the commands that run across every package.

```json
{
  "name": "positive",
  "private": true,
  "packageManager": "pnpm@12.23.0",
  "engines": { "node": ">=22" },
  "scripts": {
    "dev": "turbo run dev",
    "build": "turbo run build",
    "test": "turbo run test",
    "lint": "turbo run lint"
  },
  "devDependencies": {
    "turbo": "2.11.13"
  }
}
```

`pnpm-workspace.yaml`: where the packages live. The `allowBuilds` part matters: pnpm 12 refuses to run a dependency's install script unless the dependency is named here, and esbuild (used by two tools added in chapter 2) needs its script.

```yaml
packages:
  - "apps/*"
  - "packages/*"
allowBuilds:
  esbuild: true
```

`turbo.json`: `"dependsOn": ["^build"]` means "first build the packages I depend on".

```json
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build": { "dependsOn": ["^build"], "outputs": ["dist/**"] },
    "dev": { "dependsOn": ["^build"], "cache": false, "persistent": true },
    "test": { "dependsOn": ["^build"] },
    "lint": {}
  }
}
```

`.gitignore`:

```
node_modules
dist
.turbo
.env
*.log
.DS_Store
coverage
*.tsbuildinfo
```

**Also written:** `.nvmrc` (contains `22`, so version managers pick the right Node).

**Check**

```bash
pnpm -v        # 12.23.0
```

---

## 1.2 Backend app

**Why.** NestJS gives the backend its shape: controllers receive requests, services hold rules, modules wire them together. Version 12 is ES modules only, which is why every import of our own files ends in `.js` even though the file is `.ts`: Node resolves the compiled file.

**Commands**

```bash
cd apps
npx --yes @nestjs/cli@12.0.15 new backend --package-manager pnpm --skip-git --skip-install --strict
cd backend
rm src/app.controller.ts src/app.service.ts src/app.controller.spec.ts test/app.e2e-spec.ts
```

The generator wires in `@nestjs/observe`, a hosted monitoring service that needs an account. It was taken out. In `apps/backend/package.json`:

- `"name"` became `"@positive/backend"`
- the `"deploy"` script was deleted, and `"dev": "nest start --watch"` and `"typecheck": "tsc --noEmit"` were added
- `"@nestjs/observe"` was deleted from dependencies and `"@nestjs/mau"` from devDependencies
- `test` and `test:e2e` got `--passWithNoTests`, because this chapter has no tests yet

**The file to understand:** `apps/backend/src/v1/platform/health/health.controller.ts`. This is the smallest possible controller. `@Controller('health')` is the path, `@Get()` the method; whatever the function returns becomes the JSON answer.

```ts
import { Controller, Get } from '@nestjs/common';

@Controller('health')
export class HealthController {
  @Get()
  health() {
    return { status: 'up', time: new Date().toISOString() };
  }
}
```

The folder already follows the layout every later module uses: `src/v1/<domain>/<module>/`. Health is in the domain `platform`.

**Written around it**

`src/app.module.ts`: a module lists what belongs to it. For now, one controller.

```ts
import { Module } from '@nestjs/common';
import { HealthController } from './v1/platform/health/health.controller.js';

@Module({ controllers: [HealthController] })
export class AppModule {}
```

`src/main.ts`: starts the app. Every route lives under `/v1`, so a later `/v2` can run beside it. (`env` comes in step 1.4.)

```ts
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { env } from './config/env.js';

const app = await NestFactory.create(AppModule);
// Every route lives under /v1, so a later /v2 can run beside it.
app.setGlobalPrefix('v1');
await app.listen(env.PORT);
console.log(`POSitive backend on http://localhost:${env.PORT}/v1 (${env.NODE_ENV})`);
```

**Commands**

```bash
cd ../..
pnpm install
```

**Check** (after step 1.4, when `.env` exists)

```bash
cd apps/backend && pnpm dev    # leave running; in a second terminal:
curl localhost:3000/v1/health  # {"status":"up","time":"..."}
```

---

## 1.3 Local services with Docker

**Why.** The backend needs a database (Postgres) and a message broker (Mosquitto, for pushing changes to devices in chapter 2). Docker runs both without installing either on the Mac.

**Docker in five terms**

| Term | What it is | Here |
| --- | --- | --- |
| Image | A packaged program, downloaded once | `postgres:16`, `eclipse-mosquitto:2` |
| Container | A running copy of an image, isolated from the Mac. Remove it and nothing is left installed | `positive-sunmi-postgres-1`, `positive-sunmi-mqtt-1` |
| Port mapping | `"5434:5432"` = the Mac's port 5434 leads to the container's port 5432. Left side is the Mac, right side the container | why the backend finds the database at `localhost:5434` |
| Volume | A place outside the container where its data is kept, so data survives when the container is removed | `pgdata` holds the database files |
| Compose file | A list of the containers a project needs, started with one command | `docker-compose.yml` |

**The file to understand:** `docker-compose.yml`. For each service: `image` says what to run, `environment` passes settings into it (here the database user, password and name), `ports` opens it to the Mac, `volumes` says what must survive.

```yaml
# Local services for development. Start: docker compose up -d   Stop: docker compose down
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_USER: positive
      POSTGRES_PASSWORD: positive
      POSTGRES_DB: positive_dev
    # 5434 on the Mac: 5432 is often taken by a Postgres installed on the machine itself.
    ports: ["5434:5432"]
    volumes: ["pgdata:/var/lib/postgresql/data"]
  mqtt:
    image: eclipse-mosquitto:2
    ports: ["1883:1883"]
    volumes: ["./infra/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro"]
volumes:
  pgdata:
```

Two things to notice:

- **Port 5434, not 5432.** On this Mac another Postgres already answered on 5432 and rejected our password. That was found on the first run and fixed here.
- **The Mosquitto volume is a different kind.** It puts one file from the repository inside the container, read-only (`:ro`). That is how you configure a program you did not install.

**Written with it:** `infra/mosquitto.conf`

```
# Development only: no password. Production gets accounts per shop.
listener 1883
allow_anonymous true
```

**The commands you will use from now on**

```bash
docker compose up -d              # start everything in the file, in the background
docker compose ps                 # what is running, and on which ports
docker compose logs -f postgres   # watch one container's output; Ctrl+C to leave
docker compose exec postgres psql -U positive -d positive_dev   # run a command INSIDE a container (here: the database shell; \q to leave)
docker compose stop mqtt          # stop one container
docker compose start mqtt         # start it again
docker compose down               # stop and remove the containers; the pgdata volume stays
docker compose down -v            # the same, and delete the data: a clean database
```

**Check**

```bash
docker compose up -d
docker compose ps        # postgres and mqtt both "running"
docker volume ls         # a volume named positive-sunmi_pgdata exists
docker compose down && docker compose up -d   # containers are recreated; the data is still there, because it lives in the volume
```

---

## 1.4 Validated environment

**Why.** Settings that differ per machine (which database, which port) come from the environment. If one is missing, the backend should refuse to start and say which, not fail later in the middle of a sale.

**Commands**

```bash
cd apps/backend
pnpm add zod@4.6.7
```

**The file to understand:** `apps/backend/src/config/env.ts`. zod describes what the settings must look like; `safeParse` checks them; a failure stops the start with a readable list. `z.coerce.number()` turns the text `"3000"` into the number 3000. Node reads the `.env` file itself (`process.loadEnvFile`), so there is no dotenv package.

```ts
import { existsSync } from 'node:fs';
import { z } from 'zod';

// The backend refuses to start with a missing or wrong setting,
// instead of failing later in the middle of a sale.
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().startsWith('postgres'),
  MQTT_URL: z.string().default('mqtt://localhost:1883'),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(): Env {
  // Node reads .env itself (no dotenv package). Real environment variables win.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error('Invalid environment:\n' + z.prettifyError(parsed.error));
  }
  return parsed.data;
}

export const env = loadEnv();
```

From here on this is the only file that reads `process.env`. Everything else imports `env`.

**Written with it:** `apps/backend/.env.example`, the template that is committed. The real `.env` is in `.gitignore`.

```
NODE_ENV=development
PORT=3000
DATABASE_URL=postgres://positive:positive@localhost:5434/positive_dev
MQTT_URL=mqtt://localhost:1883
```

**Check**

```bash
cp .env.example .env
pnpm dev                       # "POSitive backend on http://localhost:3000/v1 (development)"
curl localhost:3000/v1/health  # {"status":"up","time":"..."}
```

Stop the backend, delete the `DATABASE_URL` line from `.env` and start it again. It refuses:

```
Error: Invalid environment:
✖ Invalid input: expected string, received undefined
  → at DATABASE_URL
```

Put the line back.

---

## 1.5 Project documents

**Why.** The work will be picked up by different people and different Claude sessions. Three documents make that possible, and they are part of every commit.

| File | What it is for |
| --- | --- |
| `docs/requirements/` | The Product Requirements, the one document that fixes the scope, and the Feature List |
| `CLAUDE.md` | The rules every change follows: how work is delivered, how code is written, which design rules from the requirements must not be broken |
| `HANDOFF.md` | Where the project stands, how to run it, the plan, and the full scope of the next chapter. Updated in every commit, so it always describes the commit you are looking at |
| `README.md` | The front page: what this is and how to run it |
| `docs/chapters/` | These chapters |

Open `CLAUDE.md` and `HANDOFF.md` and read them once; they are short.

**Check for the whole chapter**

```bash
cd apps/backend
pnpm build && pnpm typecheck && pnpm lint     # all clean
```

---

## Versions pinned in this chapter, and why

| What | Version | Why this one |
| --- | --- | --- |
| Node | 22 or newer (built on 22.23, run on 26.5 on the owner's Mac) | Has `process.loadEnvFile`. NestJS 12 needs 20.11 or newer |
| pnpm | 12.23.0 | Current release; workspace support and the `allowBuilds` safety list |
| Turborepo | 2.11.13 | Builds packages in dependency order; pinned exactly because it is a build tool |
| NestJS CLI and core | 12.0.15 / ^12.0.1 | The framework the owner already uses in `sunmith-data-center`, two majors newer: ES modules, Vitest and oxlint out of the box |
| TypeScript | ^6.0.2 | What the NestJS 12 generator installs. TypeScript 7 exists; we stay on what Nest ships and tests with |
| Vitest | ^4.1.2 | Same reason: the generator's version |
| zod | 4.6.7 | One validation library for the environment now, and for DTOs and settings later |
| Postgres (Docker) | 16 | The version the tests were first run on |
| Mosquitto (Docker) | 2 | Small, standard MQTT broker |

## Alternatives rejected

| Instead of | I considered | Why not |
| --- | --- | --- |
| One repository with pnpm workspaces and Turborepo | A repository per app | The requirements need one pricing engine shared by the terminal and the backend, and one release tag for all apps |
| NestJS | Express or Fastify alone | Modules, guards and interceptors are what chapter 2 is built from, and it is the framework the owner's other backend uses |
| Postgres | MongoDB, as in the owner's other backend | Invoice sequences with no gaps, stock ledgers and one-time authorisations need unique constraints, row locks and multi-table transactions |
| Docker for Postgres and Mosquitto | Installing both on the Mac | One command starts and removes them, and every machine gets the same versions |
| Node's own `.env` loading | The dotenv package | One dependency fewer |
| Leaving out `@nestjs/observe` | Keeping the generator's default | It needs an outside account from the first run; monitoring is chosen in the release chapter |
| MQTT (Mosquitto) for push | WebSockets | Topics, delivery levels and reconnect are built in, and Sunmi devices already use MQTT |
