# Browser worker: Chromium + PulseAudio loopback + ffmpeg capture.
# Keep this isolated from the public web container; the worker exposes no port.
FROM mcr.microsoft.com/playwright:v1.56.0-noble

USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg pulseaudio pulseaudio-utils \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data /tmp/runtime-pwuser /home/pwuser \
  && chown -R pwuser:pwuser /data /tmp/runtime-pwuser /home/pwuser \
  && chmod 700 /tmp/runtime-pwuser \
  && usermod -a -G audio pwuser

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY tsconfig.json ./tsconfig.json
COPY lib ./lib
COPY services/bot-worker ./services/bot-worker

ENV NODE_ENV=production \
    BOLINOTE_DATA_DIR=/data \
    HOME=/home/pwuser \
    XDG_RUNTIME_DIR=/tmp/runtime-pwuser \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

USER pwuser
# Shared data files stay private to the app/worker groups (no world access).
CMD ["/bin/sh", "-c", "umask 0007; exec node --import tsx services/bot-worker/main.ts"]
