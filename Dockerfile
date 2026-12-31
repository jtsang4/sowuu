FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /src
RUN npm install -g pnpm@10.33.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/cli/package.json packages/cli/
COPY packages/core/package.json packages/core/
COPY packages/sdk/package.json packages/sdk/
COPY packages/server/package.json packages/server/
RUN pnpm --filter sowuu --filter @sowuu/server install --frozen-lockfile
COPY packages/server/src packages/server/src
COPY packages/cli/src/server.ts packages/cli/src/
WORKDIR /src/packages/cli
ARG VERSION=0.0.0
RUN echo 'import {serverCommand} from "./src/server.ts"; await serverCommand.parseAsync()' | \
    pnpm exec esbuild --bundle --platform=node --format=esm --target=node24 \
      "--define:__SOWUU_VERSION__=\"$VERSION\"" --outfile=/server.mjs
RUN mkdir /data

# Nothing runs in this stage, so one computer can build it for every architecture.
FROM node:24-alpine
COPY --from=build /server.mjs /
COPY --from=build --chown=node:node --chmod=700 /data /data
USER node
VOLUME /data
EXPOSE 7411
# Not /health: a proxy stops sending requests to a container that fails here, also those that need no storage.
HEALTHCHECK --interval=30s --start-period=10s --timeout=5s \
  CMD node -e "fetch('http://127.0.0.1:7411/v1').then(r => process.exit(r.ok ? 0 : 1))"
ENTRYPOINT ["node", "/server.mjs", "--host", "0.0.0.0", "--data", "/data", "--no-print-token"]
