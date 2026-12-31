# The version shown in the player, read from the clone this is built from. Nothing else of .git reaches the image.
# (".gi[t]" lets the build go on without one, as from a source archive, where build-version.txt is already filled in.)
FROM node:24-slim AS version
WORKDIR /src
COPY build-version.txt .gi[t] ./
RUN if [ -f HEAD ] && [ -d objects ]; then \
      apt-get update -qq && apt-get install -y -qq --no-install-recommends git >/dev/null \
      && { git -c safe.directory='*' --git-dir=/src log -1 --decorate-refs=refs/tags --format='%H %D' > /tmp/line \
           && mv /tmp/line build-version.txt || echo 'No version could be read from .git' >&2; }; \
    fi

FROM node:24-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY *.js ./
COPY admin.html ./
COPY config.example.json ./config.json
COPY LICENSE THIRD-PARTY-NOTICES.md ./
COPY licenses ./licenses
COPY public ./public
COPY --from=version /src/build-version.txt ./

# Mount external plugins at runtime and configure their paths explicitly.

RUN mkdir -p /app/data && chown node:node /app/data && chmod 700 /app/data
ENV NODE_ENV=production HOST=0.0.0.0 DATA_DIR=/app/data
USER node

EXPOSE 3000

CMD ["node", "server.js"]
