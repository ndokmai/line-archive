FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium xvfb x11vnc openbox python3 ca-certificates tini fonts-noto-cjk fonts-thai-tlwg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
RUN npm run build && mkdir -p /data /profile /opt/line /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix && chown -R node:node /data /profile /opt/line
ENV BIND_HOST=0.0.0.0 DISPLAY=:99 DATA_DIR=/data CDP_URL=http://127.0.0.1:9222
USER node
EXPOSE 8787
ENTRYPOINT ["/usr/bin/tini","--"]
CMD ["bash","scripts/start.sh"]
