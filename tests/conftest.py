"""Shared fixtures for the direct-mode tests (genlayer-test 0.30.0, GenVM executor v0.4)."""
import json
import os
import re
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parent.parent
CONTRACT = ROOT / "contracts" / "soukbase_delivery_court.py"

SLUG = "apibase-webhook-verifier-ts-signature-idempotency-response-ba6d0e"
ORDER = "b812eafd-a57b-4866-b2f1-a0c6bbb2b1ef"
TX = "0x33e9ede246f851669123c7c2d92e0ccf09d22391906cef4d9b54880de81b0048"
SELLER = "webhook-verifier-lab"
DELIVERY = "https://files.example.org/copy/webhook-verifier.zip"
ARTIFACT = b"PK-not-a-real-zip-but-bytes"  # replaced per test where a zip matters


def listing_json(size_bytes=len(ARTIFACT), updated_at="2026-12-07T13:45:27.125Z"):
    return {
        "slug": SLUG, "category": "software", "title": "apibase-webhook-verifier",
        "delivery_mode": "hosted_file", "description": "A TypeScript library that checks webhook signatures.",
        "seller": {"handle": SELLER, "tier": "T1"}, "updated_at": updated_at,
        "attributes": {
            "purpose": "A TypeScript library for the receiving side of an APIbase Integrator webhook.",
            "works_with": ["Node.js 20 or newer"], "requirements": "Node 20 or newer.",
            "do_not_use_for": "Not for verifying webhooks of providers that do not sign their payloads.",
            "formats": ["ZIP"], "licence": {"spdx": "custom"}, "size": {"bytes": size_bytes},
        },
    }


def receipt_json(slug=SLUG, tx=TX, seller=SELLER, state="paid", order_id=ORDER,
                 is_test=False, counted=True, deliveries=()):
    """Shape of GET /api/v1/receipts/<order> as documented at soukbase.com/docs/api.
    `deliveries` is a list of (seq, sha256) pairs."""
    return {
        "order_id": order_id, "listing": {"slug": slug}, "seller": {"handle": seller},
        "tx_hash": tx, "state": state, "is_test": is_test, "counted": counted,
        "created_at": "2026-11-23T10:50:59.634Z",
        "deliveries": [{"seq": q, "sha256": h, "at": "2026-11-23T10:51:59.000Z"} for q, h in deliveries],
    }


GOOD_JUDGEMENT = {
    "evidence_sufficient": True, "purpose_matches": True, "category_matches": True,
    "works_with_consistent": True, "violates_do_not_use_for": False,
    "reasons": ["The README and sources implement HMAC checks for webhooks."],
}
BAD_JUDGEMENT = dict(GOOD_JUDGEMENT, purpose_matches=False, reasons=["This is a CSV tool."])


def sha(b: bytes) -> str:
    import hashlib
    return hashlib.sha256(b).hexdigest()


class World:
    """Sets the web and model mocks a ruling will see."""

    def __init__(self, vm):
        self.vm = vm

    def web(self, pattern, status=200, body=b""):
        if isinstance(body, (dict, list)):
            body = json.dumps(body)
        self.vm.mock_web(pattern, {"status": status, "body": body})

    def llm(self, pattern, answer):
        # The v0.4 SDK decodes a json-format answer from text. The mock helper parses a JSON
        # string once before handing it over, so the answer is dumped twice to arrive as text.
        self.vm.mock_llm(pattern, json.dumps(json.dumps(answer)))

    def all(self, *, receipt=None, receipt_status=200, listing=None, listing_status=200,
            artifact=ARTIFACT, artifact_status=200, judgement=GOOD_JUDGEMENT):
        self.vm.clear_mocks()
        self.web(r"soukbase\.com/api/v1/receipts/", receipt_status, receipt or receipt_json(deliveries=[(1, sha(artifact))]))
        self.web(r"soukbase\.com/api/v1/listings/", listing_status, listing or listing_json(len(artifact)))
        self.web(r"files\.example\.org/", artifact_status, artifact)
        if judgement is not None:
            self.llm(r".*LISTING PROMISE.*", judgement)


@pytest.fixture
def court(direct_vm, direct_deploy, direct_alice):
    direct_vm.sender = direct_alice
    return direct_deploy(str(CONTRACT), "files.example.org")


@pytest.fixture
def world(direct_vm):
    return World(direct_vm)


def file_default(court, artifact=ARTIFACT, **over):
    args = dict(listing_slug=SLUG, order_id=ORDER, delivery_url=DELIVERY,
                delivery_sha256=sha(artifact), payment_tx=TX, claim="This is not the verifier I paid for.")
    args.update(over)
    court.file_case(*args.values())
    return court.case_id_for_order(args["order_id"], args["delivery_sha256"])


def make_zip(files: dict) -> bytes:
    import io
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        for name, text in files.items():
            z.writestr(zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)), text)
    return buf.getvalue()


VERIFIER_ZIP = make_zip({
    "README.md": "# apibase-webhook-verifier\nChecks X-APIbase-Signature (HMAC-SHA256) on Node 20.",
    "package.json": '{"name":"apibase-webhook-verifier","engines":{"node":">=20"}}',
    "src/verify.ts": "export function verify(sig: string, body: Buffer) { /* timingSafeEqual */ }",
})
