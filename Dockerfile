# Chess Sense for one person on a Linux server. NOT YET BUILT OR TESTED: see docs/going-live.md.
#
#   docker build -t chess-sense .
#   docker run -d --init --name chess-sense -p 127.0.0.1:3001:3001 -v chess-sense:/data \
#     -e CHESS_PLAYER=<Chess.com name> -e CHESS_OWNER_TOKEN=<openssl rand -hex 32> chess-sense
#
# Put a web server with HTTPS (Caddy, for example) in front of port 3001: the key must never travel without it.
FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git build-essential procps lsof \
  && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@10.27.0
WORKDIR /srv

# Grove, the Git storage behind Nemesis. package.json looks for it in ../ai/grove.
ARG GROVE=c77c3d37397c34eaba7fe5549b4b4f83d8abdbbb
RUN git clone https://github.com/nebler/grove.git ai/grove && git -C ai/grove checkout "$GROVE" \
  && curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none \
  && export PATH="/root/.cargo/bin:$PATH" && cd ai/grove \
  && pnpm install --frozen-lockfile && scripts/build-addon.sh --release \
  && rm -rf target /root/.rustup /root/.cargo

# Stockfish 19 exactly: reviews are only comparable from the same engine.
ARG TARGETARCH=amd64
RUN set -eu; case "$TARGETARCH" in \
    amd64) name=x86-64; sum=9defc0d4e55d49c65a6d042f3e571a39fcea499ade6dbe741b53b8c65e03611f;; \
    arm64) name=arm64; sum=fe26cfd1d9db4c8af3d21e24d9ff34cacb31c1f940085a7583da11796f2bac01;; \
    *) echo "no Stockfish for $TARGETARCH"; exit 1;; esac; \
  curl -fsSL -o /tmp/sf.tgz "https://github.com/official-stockfish/Stockfish/releases/download/sf_19/stockfish-linux-$name-universal.tar.gz"; \
  echo "$sum  /tmp/sf.tgz" | sha256sum -c -; mkdir /opt/stockfish; tar -xzf /tmp/sf.tgz -C /opt/stockfish --strip-components=1; \
  ln -s "/opt/stockfish/stockfish-linux-$name-universal" /usr/local/bin/stockfish; rm /tmp/sf.tgz

WORKDIR /srv/chess-sense
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build:web && mkdir /data && chown node:node /data

# lc0 and the Maia models are not in here: without them Nemesis plays a limited Stockfish.
USER node
VOLUME /data
ENV HOST=0.0.0.0 PORT=3001 RIVETKIT_STORAGE_PATH=/data/rivet CHESS_STUDY_DIR=/data/studies \
  CHESS_RIVET_ANALYSIS_CACHE=/data/analysis-cache CHESS_PUZZLES_DIR=/data/puzzles
EXPOSE 3001
HEALTHCHECK --start-period=90s CMD curl -fs http://127.0.0.1:3001/health
CMD ["node", "--import", "tsx", "src/server/main.ts"]
