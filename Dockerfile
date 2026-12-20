# MailCheap's server for Cloudflare Containers (cloudflare/worker.js), or any host that runs a container. Secrets come
# from the environment it starts with, never from the image: a build needs none.
FROM --platform=linux/amd64 node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG IMAGES_CDN_URL=""
ARG MAILCHEAP_CLOUD=""
RUN npm run build && npm prune --omit=dev

FROM --platform=linux/amd64 node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build /app ./
# The server writes only its cache and the pages it regenerates. On Cloudflare every process has root's rights whatever
# its user, so this keeps other hosts' containers from changing the app, not Cloudflare's.
RUN chown -R node:node .next
USER node
EXPOSE 8080
CMD ["node_modules/.bin/next", "start", "--hostname", "0.0.0.0", "--port", "8080"]
