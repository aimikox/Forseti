# syntax=docker/dockerfile:1

FROM node:26-slim AS build
WORKDIR /app

# Erst nur die package.json-Dateien kopieren, damit der npm-Cache-Layer wiederverwendet wird
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/bot/package.json apps/bot/
COPY apps/dashboard/package.json apps/dashboard/
# onnxruntime-node (Bild-Scanner): keine CUDA-Dateien nachladen, der Bot rechnet auf der CPU
ENV ONNXRUNTIME_NODE_INSTALL=skip
RUN npm ci --no-audit --no-fund \
 # Die Verschlüsselungs-Bibliothek kommt per Installationsskript von GitHub. Neuere npm-Versionen führen solche
 # Skripte nicht immer aus, deshalb hier ausdrücklich (macht nichts, wenn die Datei schon da ist).
 && node node_modules/@matrix-org/matrix-sdk-crypto-nodejs/download-lib.js

COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm run build \
 && npm prune --omit=dev --no-audit --no-fund \
 # onnxruntime-node bringt Binärdateien für alle Systeme mit, nur Linux behalten (spart ~220 MB)
 && find node_modules/onnxruntime-node/bin -mindepth 2 -maxdepth 2 -type d ! -name linux -exec rm -rf {} +

FROM node:26-slim
# ORT_DISABLE_TELEMETRY: onnxruntime (Bild-Scanner) soll keine Nutzungsdaten an Microsoft senden
ENV NODE_ENV=production \
    ORT_DISABLE_TELEMETRY=1 \
    DATA_DIR=/data \
    DASHBOARD_PORT=3000 \
    DASHBOARD_STATIC_DIR=/app/apps/dashboard/dist

# Schriften für die Rank-Cards, tini für sauberes Signal-Handling
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-dejavu-core tini \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/bot/package.json ./apps/bot/
COPY --from=build /app/apps/bot/dist ./apps/bot/dist
COPY --from=build /app/apps/bot/scripts/reset-admin.mjs ./apps/bot/scripts/
COPY --from=build /app/apps/dashboard/dist ./apps/dashboard/dist
# Native Bibliotheken einmal laden: Fehlt eine, scheitert der Build und nicht erst der laufende Bot
RUN node -e "for (const m of ['@matrix-org/matrix-sdk-crypto-nodejs','@napi-rs/canvas','sharp','onnxruntime-node']) require(m)"

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# CRLF entfernen (falls unter Windows ausgecheckt) und ausführbar machen; setpriv kommt aus util-linux
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
 && chmod 755 /usr/local/bin/docker-entrypoint.sh \
 && command -v setpriv \
 && mkdir -p /data && chown node:node /data
# Kein "USER node": das Startskript korrigiert erst die Rechte von /data und wechselt dann selbst zu "node".
VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.DASHBOARD_PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "--enable-source-maps", "apps/bot/dist/index.js"]
