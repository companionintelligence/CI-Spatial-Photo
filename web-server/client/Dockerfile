# CI Photo Time Machine — web viewer (build + static serve).
# Node 22 and `npm ci`, the same as .github/workflows/ci.yml and the deploy workflow, so the
# image is built from exactly the dependency tree the lockfile names.
FROM --platform=$BUILDPLATFORM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY . .
# API base is baked in at build time (CRA). Override with --build-arg REACT_APP_API_BASE=...
#
# The Hub image defaults to "prompt", so the viewer asks the person to sign in before
# the first protected API request. Local docker compose passes an empty value, which
# means same-origin and keeps the auth-disabled development flow one click shorter.
# Never build this image with http://localhost:8000: "localhost" is
# the visitor's own device, so every browser but the one on the server machine fails.
ARG REACT_APP_API_BASE=prompt
ENV REACT_APP_API_BASE=$REACT_APP_API_BASE
# Opt in with the pinned face_landmarker.task in the client build context.
ARG REACT_APP_BUNDLE_FACE_LANDMARKER=0
RUN npm run build

FROM nginx:1.27-alpine
# Where nginx sends /api/ and /healthz: scheme://host:port with no path. "server" is the
# processing server's service name in docker-compose.yml; a Hub install sets its own.
# API_RESOLVER is Docker's embedded DNS, present on every user-defined network.
ENV API_UPSTREAM=http://server:8000 \
    API_RESOLVER=127.0.0.11
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/build /usr/share/nginx/html
# Static files may be produced under a restrictive umask. The nginx
# worker needs read access to the bundle, including WASM and the face model.
RUN chmod -R a+rX /usr/share/nginx/html
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:3000/index.html || exit 1
EXPOSE 3000
CMD ["nginx", "-g", "daemon off;"]
