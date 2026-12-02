# Independent_Evaluator image (M5-4C candidate; NOT built). Discovery-loop spec, design "Independent_Evaluator", D3.
# Independent of the discovery-runtime image: no packages/, no lease, no runtime entry point. Shares only the pinned base.
#
# Build (C2, needs its own approval): docker build --pull=false --network none ... with the context
# <build-context-dir> (a directory outside the repository) that holds exactly: .dockerignore, package.json, dist/**.
# NOTE: `--network none` restricts the network of RUN instructions only. It does NOT prove that BuildKit itself makes no
# registry request (for example metadata resolution of the FROM line). Complete offline operation is not claimed; the
# build log is inspected after the build and the result is reported as measured or not measured.
# The base image must already exist locally; the plan never pulls.

FROM docker.io/library/node:26.13.0-trixie-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072

# Fail the build if the base does not contain the pinned Node.js.
RUN test "$(node --version)" = "v26.13.0"

# Unprivileged evaluator user (uid/gid 10001), no home directory, no login shell.
RUN groupadd --gid 10001 phoenix-eval \
 && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin phoenix-eval

# Compiled JavaScript only. package.json is the byte-identical repo file; it supplies "type": "module" for /app/dist.
# Owned by root and not writable by the evaluator user. There is no node_modules directory: the evaluator has no runtime dependency.
COPY --chown=0:0 package.json /app/package.json
COPY --chown=0:0 dist/ /app/dist/
RUN find /app -type d -exec chmod 0755 {} + \
 && find /app -type f -exec chmod 0644 {} + \
 && test -z "$(find /app -type l)" \
 && test -z "$(find /app -name node_modules)"

LABEL phoenix.discovery.role="evaluator" \
      phoenix.discovery.task="m5-4c" \
      phoenix.discovery.base="node:26.13.0-trixie-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072"

ENV NODE_ENV=production \
    HOME=/nonexistent

WORKDIR /app
USER 10001:10001

# The CLI reads /in/config.json by default (DEFAULT_CONFIG_PATH); only an optional `--config <path>` is accepted.
ENTRYPOINT ["node", "/app/dist/cli/main.js"]
CMD []
