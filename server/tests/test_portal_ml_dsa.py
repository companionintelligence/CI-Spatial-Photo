"""Portal tokens signed ML-DSA-65: which are taken, and the setting that takes no other."""

import base64
import json
import threading
from pathlib import Path

import httpx
import jwt
import pytest
from app import auth as auth_module
from app import portal_ml_dsa
from app.config import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.mldsa import MLDSA65PrivateKey
from fastapi import HTTPException

ISSUER = "https://hub.example.test"
AUDIENCE = "ci-photo-time-machine"
CLAIMS = {"iss": ISSUER, "aud": AUDIENCE, "azp": AUDIENCE, "sub": "wearer", "iat": 1700000000,
          "exp": 4102444800}


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _token(key: MLDSA65PrivateKey, claims=None, **header) -> str:
    head = {"alg": "ML-DSA-65", "kid": "pq-1", **header}
    signed = ".".join(_b64(json.dumps(part).encode()) for part in (head, claims or CLAIMS))
    return f"{signed}.{_b64(key.sign(signed.encode()))}"


def _jwk(key: MLDSA65PrivateKey, kid="pq-1", **members) -> dict:
    return {"kty": "AKP", "alg": "ML-DSA-65", "kid": kid,
            "pub": _b64(key.public_key().public_bytes_raw()), **members}


def _ed25519_jwk(key: Ed25519PrivateKey, kid="ed-1") -> dict:
    raw = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return {"kty": "OKP", "crv": "Ed25519", "alg": "EdDSA", "kid": kid, "x": _b64(raw)}


class Portal:
    """A Portal's discovery and key set, served to both key clients."""

    def __init__(self):
        self.pq = MLDSA65PrivateKey.generate()
        self.ed = Ed25519PrivateKey.generate()
        self.keys = [_ed25519_jwk(self.ed), _jwk(self.pq)]
        self.jwks_fetches = 0

    def get(self, url, timeout):
        if url.endswith("/.well-known/openid-configuration"):
            body = {"issuer": ISSUER, "jwks_uri": f"{ISSUER}/api/auth/jwks"}
        else:
            assert url == f"{ISSUER}/api/auth/jwks"
            self.jwks_fetches += 1
            body = {"keys": self.keys}
        return httpx.Response(200, json=body, request=httpx.Request("GET", url))


def _forget_keys():
    auth_module._jwk_client.cache_clear()
    auth_module._ml_dsa_keys.cache_clear()


@pytest.fixture
def portal(monkeypatch):
    portal = Portal()
    monkeypatch.setattr(httpx, "get", portal.get)
    # PyJWT fetches with urllib, not httpx.
    monkeypatch.setattr(jwt.PyJWKClient, "fetch_data", lambda _self: {"keys": portal.keys})
    _forget_keys()
    yield portal
    _forget_keys()


def _settings(**kw) -> Settings:
    return Settings(**{"auth_disabled": False, "companion_oidc_issuer": ISSUER,
                       "companion_oidc_audience": AUDIENCE, "portal_ml_dsa_required": "", **kw})


def _refused(token: str, settings: Settings) -> str:
    with pytest.raises(HTTPException) as error:
        auth_module._verify(token, settings)
    assert error.value.status_code == 401
    return error.value.detail


def _ed25519_token(portal: Portal) -> str:
    return jwt.encode(CLAIMS, portal.ed, algorithm="EdDSA", headers={"kid": "ed-1"})


@pytest.mark.parametrize("value", ["off", " OFF "])
def test_both_signatures_are_taken_when_ml_dsa_is_not_required(portal, value):
    settings = _settings(portal_ml_dsa_required=value)
    assert auth_module._verify(_token(portal.pq), settings).owner_key == "wearer"
    assert auth_module._verify(_ed25519_token(portal), settings).owner_key == "wearer"


@pytest.mark.parametrize("value", ["", "on", "a typo"])
def test_a_valid_ed25519_token_is_refused_unless_turned_off(portal, value):
    settings = _settings(portal_ml_dsa_required=value)
    assert auth_module._verify(_token(portal.pq), settings).owner_key == "wearer"
    assert "not signed ML-DSA-65" in _refused(_ed25519_token(portal), settings)


def test_the_setting_is_read_from_the_environment(monkeypatch):
    monkeypatch.setenv("PORTAL_ML_DSA_REQUIRED", "off")
    assert Settings().ml_dsa_required is False


def test_a_token_portals_own_code_signed_is_taken(portal):
    """The fixture is Portal's own output, so this pins the real format."""
    path = Path(__file__).parent / "fixtures/portal-ml-dsa-65-token.json"
    fixture = json.loads(path.read_text())
    key = MLDSA65PrivateKey.from_seed_bytes(b"\x01" * 32)
    portal.keys = [_jwk(key, kid=fixture["kid"])]
    claims = jwt.decode(fixture["token"], options={"verify_signature": False})
    keys = portal_ml_dsa.PortalMlDsaKeys(f"{ISSUER}/api/auth/jwks")
    taken = jwt.decode(fixture["token"], keys.key(fixture["kid"]), algorithms=["ML-DSA-65"],
                       audience=claims["aud"], issuer=claims["iss"])
    assert taken["sub"] == claims["sub"]


@pytest.mark.parametrize("claims", [
    {**CLAIMS, "aud": "other-app"},
    {**CLAIMS, "iss": "https://other.example.test"},
    {**CLAIMS, "exp": 1700000001},
    {key: value for key, value in CLAIMS.items() if key != "aud"},
], ids=["another app", "another issuer", "expired", "no audience"])
def test_a_good_signature_does_not_excuse_the_claims(portal, claims):
    _refused(_token(portal.pq, claims), _settings())


def test_a_changed_or_foreign_signature_is_refused(portal):
    head, claims, signature = _token(portal.pq).split(".")
    other = _b64(json.dumps({**CLAIMS, "sub": "someone-else"}).encode())
    _refused(f"{head}.{other}.{signature}", _settings())
    _refused(f"{head}.{claims}.", _settings())
    _refused(_token(MLDSA65PrivateKey.generate()), _settings())


def test_an_ml_dsa_token_cannot_be_checked_with_another_kind_of_key(portal):
    """Neither key may stand in for the other, whatever the token's header names."""
    settings = _settings(portal_ml_dsa_required="off")
    _refused(_token(portal.pq, kid="ed-1"), settings)
    _refused(jwt.encode(CLAIMS, portal.ed, algorithm="EdDSA", headers={"kid": "pq-1"}), settings)
    signed_ed = jwt.encode(CLAIMS, portal.ed, algorithm="EdDSA", headers={"kid": "pq-1"})
    claims, signature = signed_ed.split(".")[1:]
    head = _b64(json.dumps({"alg": "ML-DSA-65", "kid": "pq-1"}).encode())
    _refused(f"{head}.{claims}.{signature}", settings)


@pytest.mark.parametrize("header", [{"kid": None}, {"kid": "unknown"}, {"crit": ["exp"]}])
def test_a_header_without_a_known_key_or_with_a_critical_member_is_refused(portal, header):
    _refused(_token(portal.pq, **header), _settings())


@pytest.mark.parametrize("change", [
    {"use": "enc"}, {"key_ops": ["sign"]}, {"alg": "ML-DSA-87"}, {"kty": "OKP"},
    {"pub": 5}, {"pub": "AAAA"},
])
def test_a_published_key_that_is_not_an_ml_dsa_65_signing_key_is_not_used(portal, change):
    portal.keys = [{**_jwk(portal.pq), **change}]
    _refused(_token(portal.pq), _settings())


def test_two_keys_with_one_id_are_refused(portal):
    portal.keys = [_jwk(portal.pq), _jwk(MLDSA65PrivateKey.generate())]
    _refused(_token(portal.pq), _settings())


def test_keys_are_kept_and_an_unknown_id_cannot_make_the_server_flood_portal(portal, monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(portal_ml_dsa.time, "monotonic", lambda: now[0])
    keys = portal_ml_dsa.PortalMlDsaKeys(f"{ISSUER}/api/auth/jwks")

    keys.key("pq-1")
    keys.key("pq-1")
    assert portal.jwks_fetches == 1
    for _ in range(3):
        with pytest.raises(jwt.InvalidKeyError):
            keys.key("made-up")
    assert portal.jwks_fetches == 1

    # A key the Portal adds is found once the cooldown has passed, without waiting out the lifespan.
    added = MLDSA65PrivateKey.generate()
    portal.keys = [_jwk(portal.pq), _jwk(added, kid="pq-2")]
    now[0] += 31
    assert keys.key("pq-2").public_bytes_raw() == added.public_key().public_bytes_raw()
    assert portal.jwks_fetches == 2

    # One the Portal withdraws stops working when the kept set is five minutes old.
    portal.keys = [_jwk(added, kid="pq-2")]
    now[0] += 301
    with pytest.raises(jwt.InvalidKeyError):
        keys.key("pq-1")
    assert portal.jwks_fetches == 3


def test_requests_at_the_same_time_share_one_fetch(portal):
    keys = portal_ml_dsa.PortalMlDsaKeys(f"{ISSUER}/api/auth/jwks")
    threads = [threading.Thread(target=keys.key, args=("pq-1",)) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert portal.jwks_fetches == 1
