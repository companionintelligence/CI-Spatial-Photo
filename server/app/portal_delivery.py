"""Short, client-bound delivery of an approved private Hub sign-in."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import math
from dataclasses import dataclass

from cryptography.fernet import Fernet
from fastapi.responses import JSONResponse


@dataclass(frozen=True)
class _Pending:
    sealed: bytes
    expires: float
    discard: asyncio.TimerHandle


def _receipt(issuer: str, code: str, key: str) -> bytes:
    # Keep neither the device code nor the viewer's key in the lookup table.
    return hashlib.sha256(json.dumps([issuer, code, key]).encode()).digest()


def _box(key: str) -> Fernet:
    return Fernet(base64.urlsafe_b64encode(bytes.fromhex(key)))


class PortalDeliveries:
    """One Photo app/event loop. Never share grants across processes or persist to disk."""

    def __init__(self, lifetime: float = 60, limit: int = 256):
        self.lifetime = lifetime
        self.limit = limit
        self._pending: dict[bytes, _Pending] = {}
        self._busy: set[bytes] = set()

    def acknowledge(self, issuer: str, code: str, key: str) -> None:
        saved = self._pending.pop(_receipt(issuer, code, key), None)
        if saved:
            saved.discard.cancel()

    async def deliver(self, issuer: str, code: str, key: str, exchange) -> JSONResponse:
        receipt = _receipt(issuer, code, key)
        loop = asyncio.get_running_loop()
        headers = {"Cache-Control": "no-store"}
        saved = self._pending.get(receipt)
        if saved:
            remaining = math.floor(saved.expires - loop.time())
            if remaining > 0 and saved.discard.when() > loop.time():
                return JSONResponse({"access_token": _box(key).decrypt(saved.sealed).decode(),
                                     "expires_in": remaining}, headers=headers)
            self.acknowledge(issuer, code, key)

        if receipt in self._busy:
            return JSONResponse({"error": "temporarily_unavailable"}, status_code=503, headers=headers)
        self._busy.add(receipt)
        try:
            response = await exchange()
            if response.status_code != 200:
                return response
            body = json.loads(response.body)
            token = body.get("access_token") if isinstance(body, dict) else None
            seconds = body.get("expires_in") if isinstance(body, dict) else None
            if (not isinstance(token, str) or not token or type(seconds) is not int or
                    not 0 < seconds <= 2**31 - 1):
                return JSONResponse({"error": "invalid_response"}, status_code=502, headers=headers)
            # Store only the sealed access token. The client supplies its key again on
            # redelivery and immediately acknowledges successful receipt. No refresh tokens.
            if len(token) <= 65536:
                if len(self._pending) >= self.limit:
                    self._pending.pop(next(iter(self._pending))).discard.cancel()
                sealed = _box(key).encrypt(token.encode())
                discard = loop.call_later(min(self.lifetime, seconds), self._pending.pop, receipt, None)
                self._pending[receipt] = _Pending(sealed, loop.time() + seconds, discard)
            return JSONResponse({"access_token": token, "expires_in": seconds}, headers=headers)
        finally:
            self._busy.discard(receipt)
