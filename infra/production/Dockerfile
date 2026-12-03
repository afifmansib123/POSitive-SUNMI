# One image for the backend and the back office (chapter 41): both are built from the same
# repository and the same shared packages, so they are built together and started apart
# (docker-compose.yml gives each its command).
#   docker build -f infra/production/Dockerfile -t positive .      (from the repository's root)
FROM node:26-slim
WORKDIR /repo
# The package manager the repository names (package.json, "packageManager").
RUN npm install --global pnpm@12.23.0

# First only what decides which packages are installed: this layer is rebuilt when a
# package.json or the lockfile changes, not when a source file does.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY packages/documents/package.json packages/documents/
COPY packages/error-codes/package.json packages/error-codes/
COPY packages/pricing/package.json packages/pricing/
COPY packages/push/package.json packages/push/
COPY apps/backend/package.json apps/backend/
COPY apps/web/package.json apps/web/
# The Android app is not in the image, but it is in the lockfile: its package.json is enough
# for the lockfile to be taken as it is. Only what the two apps and the shared packages name
# is installed ("..." means: with what it depends on). React Native and the app's database
# library still arrive: the lockfile gives them to drizzle-orm as a peer, because one
# workspace holds the backend and the app. The image is large for that reason (measured in
# the chapter's document); it is built once per release, on the server.
COPY apps/pos/package.json apps/pos/
RUN pnpm --filter '@positive/backend...' --filter '@positive/web...' --filter './packages/*' install --frozen-lockfile \
 && rm -rf /root/.cache

COPY packages packages
COPY apps/backend apps/backend
COPY apps/web apps/web
# The shared packages first (both apps import their dist/), then each app.
RUN pnpm -w build:packages \
 && pnpm --filter @positive/backend exec nest build \
 && pnpm --filter @positive/web exec next build

ENV NODE_ENV=production
EXPOSE 3000 3001
