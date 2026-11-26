FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY . .
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -r /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --fetch-retries=1
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production API_HOST=0.0.0.0 API_PORT=3000
COPY --from=build /app/package*.json ./
COPY --from=build /app/.npmrc ./
COPY --from=build /app/client/package.json ./client/
COPY --from=build /app/server/package.json ./server/
COPY --from=build /app/packages/domain/package.json ./packages/domain/
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -r /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --omit=dev --workspace=@tenantdesk/server --include-workspace-root=false --fetch-retries=1
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist
USER node
EXPOSE 3000
CMD ["node", "server/dist/index.js"]
