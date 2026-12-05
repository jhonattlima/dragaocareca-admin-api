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
HEALTHCHECK --interval=10s --timeout=5s --start-period=120s --retries=3 CMD node -e "if(process.env.RUNTIME_ROLE==='worker'){process.exit(require('./dist/runtime/worker-health').checkWorkerHealth()?0:1)}else{fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))}"
CMD ["node", "dist/server.js"]

FROM python:3.12-slim AS caption-aligner

ENV PYTHONUNBUFFERED=1 \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    HF_DATASETS_OFFLINE=1
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/requirements-trailer-captions.txt ./requirements-trailer-captions.txt
RUN python3 -m pip install --no-cache-dir \
    --extra-index-url https://download.pytorch.org/whl/cpu \
    torch==2.8.0+cpu torchaudio==2.8.0+cpu \
  && python3 -m pip install --no-cache-dir transformers==4.48.3 \
  && python3 -m pip install --no-cache-dir -r requirements-trailer-captions.txt \
  && python3 -m pip uninstall -y torchvision
COPY --from=build /app/scripts/whisperx_align.py ./scripts/whisperx_align.py
COPY --from=build /app/scripts/trailer_caption_aligner_server.py ./scripts/trailer_caption_aligner_server.py
RUN useradd --create-home --uid 10001 aligner
USER aligner
EXPOSE 8090
CMD ["python3", "scripts/trailer_caption_aligner_server.py"]

# Keep the default target backward-compatible for existing API builds.
FROM api-runtime AS api
