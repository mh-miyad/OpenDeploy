# OpenDeploy in a container, for computers without Linux. It manages other servers, see compose.yaml.
FROM oven/bun:1 AS web
WORKDIR /app
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web/ ./
RUN bun run build

FROM rust:1-slim-bookworm AS build
WORKDIR /source
COPY Cargo.toml Cargo.lock build_script.rs ./
RUN --mount=type=cache,target=/root/.cargo/registry sh -c "mkdir -p src && printf 'fn main() {}\n' > src/main.rs && cargo fetch --locked"
COPY . .
COPY --from=web /app/dist ./web/dist
RUN --mount=type=cache,target=/root/.cargo/registry --mount=type=cache,target=/source/target cargo build --release --locked --offline && cp target/release/opendeploy /usr/local/bin/opendeploy

FROM debian:bookworm-slim
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /usr/local/bin/opendeploy /usr/local/bin/opendeploy
ENV OPENDEPLOY_IN_CONTAINER=yes
EXPOSE 3000
CMD ["opendeploy"]
