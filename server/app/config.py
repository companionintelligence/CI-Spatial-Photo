"""Runtime configuration, loaded from environment (see .env.example)."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from urllib.parse import urlencode, urlsplit

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# The published viewer. A server reached from it by a tunnel or "This machine" always sees
# this Origin, so it is allowed even when CORS is otherwise narrowed (see Settings.cors_policy).
HOSTED_VIEWER_ORIGIN = "https://photo.ci.computer"

# Any loopback origin, any port: a viewer run from `npm start`, docker compose, or a local
# static server. Loopback cannot be reached by another machine, so allowing it costs nothing.
# It also covers the Android app, whose bundled viewer is served from http://localhost
# (mobile/capacitor.config.ts; https://localhost under Capacitor's default scheme).
LOOPBACK_ORIGIN_REGEX = r"^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$"

# The desktop app's bundled viewer (desktop/, Tauri 2): tauri://localhost on macOS and Linux,
# http://tauri.localhost on Windows, and https://tauri.localhost if the app ever turns on
# Tauri's useHttpsScheme. The same reasoning as loopback: no web page can carry these. The
# custom scheme exists only inside an installed app, and a browser resolves *.localhost to
# this machine, so only software already on the user's own machine can present any of them.
IOS_APP_ORIGIN = "capacitor://localhost"
DESKTOP_APP_ORIGINS = ("tauri://localhost", "http://tauri.localhost", "https://tauri.localhost")


def _https_origin(value: str, name: str) -> str:
    url = urlsplit(value.strip())
    if (url.scheme != "https" or not url.hostname or url.username is not None
            or url.password is not None or url.path not in ("", "/")
            or any(character.isspace() or character in "\\?#" for character in value.strip())):
        raise ValueError(f"{name} must be a bare HTTPS origin for hosted postcards.")
    netloc = url.netloc.lower()
    return f"https://{netloc.removesuffix(':443') if url.port == 443 else netloc}"


class Settings(BaseSettings):
    """Server settings. Every field maps to an environment variable of the same name."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore", case_sensitive=False)

    # Sharing / URLs
    public_base_url: str = "http://localhost:3000"
    postcard_viewer_origin: str = ""
    # Optional capability-only proxy, distinct from the private owner origin.
    postcard_api_origin: str = ""

    # Browser origins allowed to call the REST API when auth is OFF, comma-separated
    # (`https://viewer.example.com`). Ignored when auth is on, where every origin is allowed
    # because the bearer token, not the origin, is what gates a request. See cors_policy.
    allowed_origins: str = ""

    # Auth (Companion OIDC)
    auth_disabled: bool = True
    companion_oidc_issuer: str = ""
    companion_oidc_audience: str = ""
    # Only tokens signed ML-DSA-65 (post-quantum) are taken, as Companion Portal signs all of this
    # app's. `off` takes Ed25519, RS256 and ES256 too, for a Portal without an ML-DSA-65 key or
    # another OIDC provider.
    portal_ml_dsa_required: str = ""

    # Companion Memory MCP uses a bearer key. Its tools derive the user from that
    # key; passing an `owner` argument does not select an account there.
    ci_memory_mcp_url: str = ""
    ci_memory_mcp_token: str = ""
    ci_memory_graphql_url: str = ""
    ci_memory_web_origin: str = ""
    ci_memory_token: str = ""
    # A rotated secret mount takes precedence over a static token, including on revocation.
    ci_memory_token_file: Path | None = None
    # Bind the configured Memory credentials to a single Photo principal.
    ci_memory_owner: str = ""

    # Engines
    default_engine: str = "triposplat"
    sharp_enable_research: bool = False
    model_weights_dir: Path = Path("/models")

    # Depth engines (depth-image / depth-video). See server/app/engines/depth_models.py.
    depth_model: str = "depth-anything-v2-small"
    depth_video_model: str = "depth-anything-v2-small"
    # Depth Anything V2 Base/Large, Video Depth Anything Large and Depth Pro all ship
    # non-commercial weights. Same posture as SHARP: off unless the operator opts in.
    depth_allow_noncommercial: bool = False
    depth_pro_2_enable_research: bool = False
    # Assumed horizontal field of view when the model cannot tell us the real one. 60 deg is
    # close to a phone's main camera; only Depth Pro predicts the true focal length.
    depth_fov_deg: float = 60.0
    # Far/near depth ratio the relative (inverse-depth) models are mapped onto. Higher = more
    # dramatic parallax and more visible stretching at occlusion boundaries.
    depth_range: float = 8.0
    depth_max_points: int = 400_000
    # Percentage of pixels with the steepest depth gradient to discard. Without this, every
    # foreground/background boundary becomes a sheet of Gaussians smeared between the two,
    # which is the single most recognisable artefact of naive monocular-depth splatting.
    depth_edge_drop_percent: float = 2.0
    depth_video_fps: float = 2.0
    depth_video_max_frames: int = 32
    # Let the depth engines participate in *automatic* routing (ahead of the flat Preview
    # fallback). Off by default so installing the optional torch extra cannot silently change
    # which engine every existing upload goes to; `DEFAULT_ENGINE=depth-image` and an explicit
    # per-job `engine=` both work regardless of this flag.
    depth_auto_route: bool = False

    # MCP transport security. The MCP streamable-HTTP transport turns on DNS-rebinding
    # protection whenever its bind host is loopback (which it is here), and the allowlist
    # it derives is loopback-only: ["127.0.0.1:*", "localhost:*", "[::1]:*"]. Behind any
    # reverse proxy the inbound Host is the public hostname instead, so /mcp answers 421
    # "Invalid Host header" to every agent while REST carries on working. These two feed
    # TransportSecuritySettings; list the hostnames the server is reached by —
    # comma-separated, `host:*` to accept any port — e.g.
    #   MCP_ALLOWED_HOSTS=photo.ci.computer,my-server.example.com
    # The loopback patterns are always kept, so local development needs nothing set.
    mcp_allowed_hosts: str = ""
    # Origins allowed to speak MCP from a browser. Agents send no Origin header and are
    # unaffected; this exists for a browser-based MCP client. Defaults to https:// + each
    # allowed host.
    mcp_allowed_origins: str = ""

    # Storage
    asset_dir: Path = Path("./data/assets")

    @property
    def auth_enabled(self) -> bool:
        return not self.auth_disabled

    @property
    def ml_dsa_required(self) -> bool:
        return self.portal_ml_dsa_required.strip().lower() != "off"

    def memory_bearer(self) -> str:
        """Read at the start of each operation so refreshed grants apply without a restart."""
        if self.ci_memory_token_file is None:
            return self.ci_memory_token
        try:
            with self.ci_memory_token_file.open("r", encoding="ascii") as secret:
                token = secret.read(16385)
        except (OSError, UnicodeError):
            return ""
        if len(token) > 16384:
            return ""
        token = token.strip()
        return token if token.isprintable() and " " not in token else ""

    @property
    def memory_enabled(self) -> bool:
        configured = self.memory_mcp_enabled or bool(self.ci_memory_graphql_url and self.memory_bearer())
        return bool(configured and (self.auth_disabled or self.ci_memory_owner))

    @property
    def memory_mcp_enabled(self) -> bool:
        return bool(self.ci_memory_mcp_url and self.ci_memory_mcp_token)

    def share_url(self, asset_id: str) -> str:
        return f"{self.public_base_url.rstrip('/')}/view/{asset_id}"

    @model_validator(mode="after")
    def validate_postcard_viewer(self) -> Settings:
        self.postcard_viewer_origin = self.postcard_viewer_origin.strip()
        self.postcard_api_origin = self.postcard_api_origin.strip()
        if self.postcard_api_origin:
            if not self.postcard_viewer_origin:
                raise ValueError("POSTCARD_API_ORIGIN requires POSTCARD_VIEWER_ORIGIN")
            self.postcard_api_origin = _https_origin(self.postcard_api_origin, "POSTCARD_API_ORIGIN")
        if self.postcard_viewer_origin:
            self.postcard_viewer_origin = _https_origin(self.postcard_viewer_origin, "POSTCARD_VIEWER_ORIGIN")
            if not self.postcard_api_origin:
                self.public_base_url = _https_origin(self.public_base_url, "PUBLIC_BASE_URL")
        return self

    def postcard_url(self, asset_id: str, capability: str) -> str:
        if not self.postcard_viewer_origin:
            return f"{self.share_url(asset_id)}#share={capability}"
        host = self.postcard_api_origin or self.public_base_url.rstrip("/")
        fragment = urlencode({"share": capability, "hub": host})
        return f"{self.postcard_viewer_origin.rstrip('/')}/view/{asset_id}#{fragment}"

    @property
    def cors_policy(self) -> dict:
        """Keyword arguments for Starlette's CORSMiddleware.

        Auth ON: any origin. A request is gated by its bearer token in a header, not by a
        cookie the browser attaches by itself, so a page on an arbitrary origin can do nothing
        it could not already do with the token — and a wildcard is what lets a viewer served
        from anywhere talk to a server behind a tunnel.

        Auth OFF (the default, and what `.env.example` ships): there is no token, so the
        origin is the only thing standing between the server and any web page the owner
        happens to visit. With a wildcard, such a page could read every asset and job on a
        server listening on http://localhost:8000, and send it requests that need a CORS
        preflight (a JSON body, a custom header). So the wildcard narrows to the origins a
        viewer legitimately comes from: loopback, the hosted viewer, the desktop and Android
        apps, PUBLIC_BASE_URL (where share links point, so the viewer the operator runs), and
        anything listed in ALLOWED_ORIGINS. The apps' origins are exact names, not patterns
        (DESKTOP_APP_ORIGINS; Android's is loopback): software installed on a device presents
        them, and such software could make the same request without CORS at all.

        What this is NOT: a write gate. CORS is enforced by the browser on the response, and a
        "simple" cross-origin request (a form-style or multipart POST with no custom header)
        is sent and processed whatever the policy says — the calling page just cannot read
        the answer. So this closes read access, and anything that must not be reachable by
        another page's simple request needs auth on, not a narrower origin list.
        """
        if self.auth_enabled:
            return {"allow_origins": ["*"]}
        origins: list[str] = [HOSTED_VIEWER_ORIGIN, IOS_APP_ORIGIN, *DESKTOP_APP_ORIGINS]
        base = urlsplit(self.public_base_url.strip())
        if base.scheme in ("http", "https") and base.netloc:
            origins.append(f"{base.scheme}://{base.netloc}")
        if self.postcard_viewer_origin:
            origins.append(self.postcard_viewer_origin.rstrip("/"))
        origins.extend(o.strip().rstrip("/") for o in self.allowed_origins.split(",") if o.strip())
        return {
            "allow_origins": list(dict.fromkeys(origins)),
            "allow_origin_regex": LOOPBACK_ORIGIN_REGEX,
        }

    @property
    def mcp_host_allowlist(self) -> list[str]:
        """Loopback patterns plus any operator-configured hostnames."""
        hosts = ["127.0.0.1:*", "localhost:*", "[::1]:*", "127.0.0.1", "localhost"]
        for entry in self.mcp_allowed_hosts.split(","):
            entry = entry.strip()
            if not entry or entry in hosts:
                continue
            hosts.append(entry)
            # A bare hostname is how an operator writes it and how a proxy on :443 sends
            # it, but a proxy on any other port sends "host:port". Accept both.
            if ":" not in entry:
                hosts.append(f"{entry}:*")
        return hosts

    @property
    def mcp_origin_allowlist(self) -> list[str]:
        """Explicitly configured origins, else https:// + each configured host."""
        configured = [o.strip() for o in self.mcp_allowed_origins.split(",") if o.strip()]
        if configured:
            return configured
        return [
            f"https://{h.strip()}"
            for h in self.mcp_allowed_hosts.split(",")
            if h.strip() and not h.strip().endswith(":*")
        ]


@lru_cache
def get_settings() -> Settings:
    return Settings()
