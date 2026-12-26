FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/cli/package.json apps/cli/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @campaign-forge/web build
ENV NODE_ENV=production DATABASE_PATH=/data/campaign-forge.db ASSETS_DIR=/data/assets PORT=3000
VOLUME /data
EXPOSE 3000
CMD ["pnpm", "start"]
