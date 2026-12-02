# memBEE in a box: hive on a volume, loopback published by compose.
FROM oven/bun:1.4-alpine

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY . .

ENV MEMBEE_HOST=0.0.0.0 \
    MEMBEE_PORT=8082 \
    MEMBEE_DB_PATH=/data/membee.db

VOLUME ["/data"]
EXPOSE 8082

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8082/api/health || exit 1

CMD ["bun", "run", "server.ts"]
