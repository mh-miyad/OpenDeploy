# OpenDeploy in a container, for computers without Linux. It manages other servers, see compose.yaml.
FROM oven/bun:1 AS web
WORKDIR /app
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web/ ./
RUN bun run build

FROM rust:1-slim-bookworm AS build
WORKDIR /source
COPY . .
COPY --from=web /app/dist ./web/dist
RUN cargo build --release --locked

FROM debian:bookworm-slim
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /source/target/release/opendeploy /usr/local/bin/opendeploy
ENV OPENDEPLOY_IN_CONTAINER=yes
EXPOSE 3000
CMD ["opendeploy"]
