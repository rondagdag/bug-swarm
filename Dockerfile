# One container: the game server also serves the built projector (/screen/) and phone (/) apps.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/projector/package.json apps/projector/
COPY apps/phone/package.json apps/phone/
COPY tools/latency-test/package.json tools/latency-test/
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=build /app/package.json /app/package-lock.json /app/tsconfig.base.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/server ./apps/server
COPY --from=build /app/apps/projector/dist ./apps/projector/dist
COPY --from=build /app/apps/phone/dist ./apps/phone/dist
# Tick logs (LOG_DIR default): /app stays root-owned, so give the server user its own folder.
RUN mkdir logs && chown node:node logs
EXPOSE 8080
USER node
CMD ["node", "--import", "tsx", "apps/server/src/main.ts"]
