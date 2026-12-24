"""Checks a Portal token signed ML-DSA-65 (FIPS 204, in JOSE as RFC 9964).

ML-DSA-65 is the post-quantum signature Companion Portal can use instead of Ed25519 (Companion Hub
ADR 004). PyJWT does not know it yet, so this module registers it: ``cryptography`` 48 and later
checks the signature, and PyJWT still parses the token and checks its claims. PyJWT's key client
drops the key types it does not know, so the Portal's ML-DSA-65 keys are read here too.

Import this lazily, as ``auth.py`` does PyJWT: the app runs without either while auth is disabled.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Optional

import httpx
import jwt
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.mldsa import MLDSA65PublicKey
from jwt.algorithms import Algorithm

ML_DSA_65 = "ML-DSA-65"

# As PyJWT's own key client does: keep the published keys for five minutes, and fetch again for an
# unknown key id at most every 30 seconds, so made-up ids cannot make this server flood the Portal.
_KEYS_LIFESPAN_SECONDS = 300
_REFETCH_COOLDOWN_SECONDS = 30


class _MlDsa65(Algorithm):
    """Verifies only; this server signs nothing with it."""

    def prepare_key(self, key: Any) -> MLDSA65PublicKey:
        if not isinstance(key, MLDSA65PublicKey):
            raise jwt.InvalidKeyError("Not an ML-DSA-65 public key")
        return key

    def sign(self, msg: bytes, key: Any) -> bytes:
        raise NotImplementedError

    def verify(self, msg: bytes, key: MLDSA65PublicKey, sig: bytes) -> bool:
        try:
            # Pure ML-DSA with an empty context, as RFC 9964 requires.
            key.verify(sig, msg)
        except InvalidSignature:
            return False
        return True

    @staticmethod
    def to_jwk(key_obj: Any, as_dict: bool = False) -> Any:
        raise NotImplementedError

    @staticmethod
    def from_jwk(jwk: Any) -> MLDSA65PublicKey:
        return MLDSA65PublicKey.from_public_bytes(jwt.utils.base64url_decode(jwk["pub"]))


jwt.register_algorithm(ML_DSA_65, _MlDsa65())


def _is_ml_dsa_key(jwk: Any) -> bool:
    return (
        isinstance(jwk, dict)
        and jwk.get("kty") == "AKP"
        and jwk.get("alg") == ML_DSA_65
        and isinstance(jwk.get("pub"), str)
        and jwk.get("use", "sig") == "sig"
        and "verify" in jwk.get("key_ops", ["verify"])
    )


class PortalMlDsaKeys:
    """The ML-DSA-65 keys the Portal publishes in its JWKS, fetched when needed and kept a while."""

    def __init__(self, uri: str) -> None:
        self._uri = uri
        self._keys: list[dict[str, Any]] = []
        self._fetched_at: Optional[float] = None
        self._lock = threading.Lock()

    def key(self, kid: Any) -> MLDSA65PublicKey:
        """The one published key with this id. Raises when there is none, or more than one."""
        with self._lock:
            age = None if self._fetched_at is None else time.monotonic() - self._fetched_at
            if age is None or age > _KEYS_LIFESPAN_SECONDS:
                self._fetch()
                age = 0.0
            found = self._named(kid)
            if not found and age >= _REFETCH_COOLDOWN_SECONDS:
                self._fetch()
                found = self._named(kid)
        if len(found) != 1:
            raise jwt.InvalidKeyError("Portal publishes no single ML-DSA-65 key with this id")
        return _MlDsa65.from_jwk(found[0])

    def _named(self, kid: Any) -> list[dict[str, Any]]:
        return [jwk for jwk in self._keys if isinstance(kid, str) and jwk.get("kid") == kid]

    def _fetch(self) -> None:
        response = httpx.get(self._uri, timeout=10)
        response.raise_for_status()
        self._keys = [jwk for jwk in response.json()["keys"] if _is_ml_dsa_key(jwk)]
        self._fetched_at = time.monotonic()
