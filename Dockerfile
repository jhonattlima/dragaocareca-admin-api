FROM node:22-bookworm AS build

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS api-runtime

ARG RELEASE_SHA=unknown
ENV NODE_ENV=production
ENV RELEASE_SHA=${RELEASE_SHA}
LABEL org.opencontainers.image.revision=${RELEASE_SHA}
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/assets/fonts ./assets/fonts
COPY --from=build /app/requirements-vps.txt ./requirements-vps.txt
RUN python3 -m pip install --no-cache-dir --break-system-packages -r requirements-vps.txt
COPY --from=build /app/src/scripts/spotify-metrics.py ./src/scripts/spotify-metrics.py
USER node
EXPOSE 3000
# The worker uses the same image with RUNTIME_ROLE=worker and command dist/worker.js.
HEALTHCHECK --interval=10s --timeout=5s --start-period=120s --retries=3 CMD node -e "if(process.env.RUNTIME_ROLE==='worker'){process.exit(require('./dist/runtime/worker-health').checkWorkerHealth()?0:1)}else{const endpoint=process.env.RUNTIME_ROLE==='http'?'health':'ready';fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/'+endpoint).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))}"
CMD ["node", "dist/server.js"]

# Keep the default target backward-compatible for existing API builds. Trailer
# captions are timestamped by the persistent speech worker; this image only
# needs the API renderer and FFmpeg.
FROM api-runtime AS api
