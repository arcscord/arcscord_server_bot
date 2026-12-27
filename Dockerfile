FROM node:24-slim
WORKDIR /app
RUN npm install --global pnpm@12.16.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src

# Mount a volume on /data to keep the link between GitHub and Discord messages
RUN mkdir /data && chown node:node /data
VOLUME /data
ENV NODE_ENV=production PORT=3000 DATABASE_PATH=/data/bot.db
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/health`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Not through pnpm, so that node receives the stop signal
CMD ["node", "-r", "@swc-node/register", "-r", "tsconfig-paths/register", "./src/index.ts"]
