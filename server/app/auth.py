"""Companion OIDC authentication.

Verifies a bearer token against a configured OIDC issuer's JWKS (standard OpenID Connect, so
it works with whatever provider the Companion server runs). A dev bypass (``AUTH_DISABLED=1``)
returns a local principal so hacking on the app locally needs no identity provider.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Optional

import httpx
from fastapi import Depends, Header, HTTPException, status
from pydantic import BaseModel

from .config import Settings, get_settings

# NOTE: PyJWT / cryptography are imported lazily inside the verification helpers so that the
# app (and its tests) run in environments where those native deps aren't present, as long as
# auth is disabled. When AUTH_DISABLED=0 the container image must provide pyjwt + cryptography.


class Principal(BaseModel):
    subject: str
    email: Optional[str] = None

    @property
    def owner_key(self) -> str:
        # The same person may grant only `openid` in the viewer and `email` to an
        # agent. Email can also change; the issuer's subject is the stable key.
        return self.subject


@lru_cache
def _jwk_client(issuer: str):
    import jwt

    # Companion Portal publishes discovery below /api/auth, while the JWT's
    # issuer claim is the bare Hub origin. Also accept a standard OIDC provider.
    for path in ("/api/auth/.well-known/openid-configuration", "/.well-known/openid-configuration"):
        response = httpx.get(f"{issuer.rstrip('/')}{path}", timeout=10)
        if response.status_code == 404:
            continue
        response.raise_for_status()
        disc = response.json()
        if disc.get("issuer", "").rstrip("/") != issuer.rstrip("/"):
            raise ValueError("OIDC discovery issuer does not match configured issuer")
        return jwt.PyJWKClient(disc["jwks_uri"])
    raise ValueError("OIDC discovery endpoint not found")


def _verify(token: str, settings: Settings) -> Principal:
    import jwt

    if not settings.companion_oidc_issuer or not settings.companion_oidc_audience:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="OIDC issuer and audience must be configured when authentication is enabled",
        )
    try:
        signing_key = _jwk_client(settings.companion_oidc_issuer).get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256", "ES256", "EdDSA"],
            audience=settings.companion_oidc_audience or None,
            issuer=settings.companion_oidc_issuer or None,
            options={"verify_aud": bool(settings.companion_oidc_audience)},
        )
    except Exception as e:  # noqa: BLE001 — any verification failure is a 401
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail=f"Invalid token: {e}"
        ) from e
    subject = claims.get("sub")
    if not isinstance(subject, str) or not subject:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token has no subject")
    return Principal(subject=subject, email=claims.get("email"))


def principal_from_authorization(authorization: Optional[str], settings: Settings) -> Principal:
    """Resolve one HTTP caller; shared by REST dependencies and the MCP mount."""
    if settings.auth_disabled:
        return Principal(subject="dev@local", email="dev@local")
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing bearer token"
        )
    return _verify(authorization.split(" ", 1)[1].strip(), settings)


def require_principal(
    authorization: Optional[str] = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> Principal:
    return principal_from_authorization(authorization, settings)
