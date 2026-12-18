FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/platform-kernel/package.json packages/platform-kernel/
COPY packages/tcg-sdk/package.json packages/tcg-sdk/
COPY packs/demo-elements/package.json packs/demo-elements/
COPY nakama-server/package.json nakama-server/
COPY tools/admin-portal/package.json tools/admin-portal/

RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts

COPY packages/ packages/
COPY packs/demo-elements/ packs/demo-elements/
COPY tools/admin-portal/ tools/admin-portal/

RUN npm run build:packs \
 && npm run build --workspace=@tcg/admin-portal \
 && npm run build:server --workspace=@tcg/admin-portal

FROM node:22-alpine AS runtime
WORKDIR /app

RUN mkdir -p /data && chown -R node:node /data /app

COPY --from=builder --chown=node:node /app/tools/admin-portal/dist/index.mjs /app/tools/admin-portal/dist/index.mjs
COPY --from=builder --chown=node:node /app/tools/admin-portal/dist/web /app/tools/admin-portal/dist/web
COPY --from=builder --chown=node:node /app/packs/demo-elements/manifest.json /app/packs/demo-elements/manifest.json
COPY --from=builder --chown=node:node /app/packs/demo-elements/board.json /app/packs/demo-elements/board.json
COPY --from=builder --chown=node:node /app/packs/demo-elements/cards /app/packs/demo-elements/cards
COPY --from=builder --chown=node:node /app/packs/demo-elements/dist /app/packs/demo-elements/dist

USER node

ENV NODE_ENV=production \
    STUDIO_PORT=4173 \
    STUDIO_BIND_HOST=0.0.0.0 \
    STUDIO_SETTINGS_FILE=/data/studio.local.json \
    STUDIO_CONTAINER=1

EXPOSE 4173

HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.STUDIO_PORT||4173)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "tools/admin-portal/dist/index.mjs"]
