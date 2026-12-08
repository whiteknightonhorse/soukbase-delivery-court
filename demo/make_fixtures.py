#!/usr/bin/env python3
"""Build the two demo artifacts, byte-for-byte reproducible, and write fixtures.json.

Both are stand-ins for the file a buyer of the Soukbase listing below would receive.
The real paid copy carries the buyer's order number and wallet and its licence forbids
public redistribution, so it is not used here.

  correct/  a small, working TypeScript webhook verifier (what the listing promises)
  wrong/    a Python CSV tool of about the same size (what a bad seller might ship)

Usage: python3 demo/make_fixtures.py
"""
import hashlib
import hmac
import json
import os
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "fixtures")

SLUG = "apibase-webhook-verifier-ts-signature-idempotency-response-ba6d0e"
ORDER = "b812eafd-a57b-4866-b2f1-a0c6bbb2b1ef"  # public receipt, live
TX = "0x33e9ede246f851669123c7c2d92e0ccf09d22391906cef4d9b54880de81b0048"
TARGET = 29111  # size.bytes the listing promises
DATE = (2026, 12, 1, 0, 0, 0)

VERIFY_TS = '''import { createHmac, timingSafeEqual } from "node:crypto";

export const TOLERANCE_SECONDS = 300;

/** Header format: t=UNIX_TIME,v1=HEX. HMAC-SHA256 over `${t}.${rawBody}`. */
export function verifySignature(header: string, rawBody: Buffer, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isInteger(t) || typeof v1 !== "string" || !/^[0-9a-f]{64}$/.test(v1)) return false;
  if (Math.abs(nowSeconds - t) > TOLERANCE_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest();
  const given = Buffer.from(v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
'''

INDEX_TS = '''import { verifySignature } from "./verify.js";

/** Runs a step once per order_id and gives a retry the same stored answer. */
export function createWebhookHandler(opts: { secret: string; onOrderPaid: (e: { order_id: string }) => Promise<unknown> }) {
  const done = new Map<string, Promise<unknown>>();
  return async function handle(header: string, rawBody: Buffer): Promise<{ status: number; body: unknown }> {
    if (!verifySignature(header, rawBody, opts.secret)) return { status: 401, body: { error: "bad_signature" } };
    const event = JSON.parse(rawBody.toString("utf8"));
    if (!done.has(event.order_id)) done.set(event.order_id, opts.onOrderPaid(event));
    return { status: 200, body: await done.get(event.order_id) };
  };
}
export { verifySignature };
'''

TEST_TS = '''import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifySignature } from "../src/verify.js";

const sign = (t: number, body: string, secret: string) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

test("accepts a good signature", () => {
  assert.equal(verifySignature(sign(1000, "{}", "s"), Buffer.from("{}"), "s", 1000), true);
});
test("rejects a stale timestamp", () => {
  assert.equal(verifySignature(sign(1000, "{}", "s"), Buffer.from("{}"), "s", 1400), false);
});
test("rejects a wrong secret", () => {
  assert.equal(verifySignature(sign(1000, "{}", "x"), Buffer.from("{}"), "s", 1000), false);
});
'''

EXAMPLE_TS = '''import { createServer } from "node:http";
import { createWebhookHandler } from "../src/index.js";

const handle = createWebhookHandler({ secret: process.env.WHSEC ?? "", onOrderPaid: async (e) => ({ text: `delivered ${e.order_id}` }) });
createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const out = await handle(String(req.headers["x-apibase-signature"] ?? ""), Buffer.concat(chunks));
  res.writeHead(out.status, { "content-type": "application/json" }).end(JSON.stringify(out.body));
}).listen(8080);
'''

README_OK = '''# apibase-webhook-verifier (stand-in for the demo)

A TypeScript library for the receiving side of an APIbase Integrator shop's webhook.
It checks the X-APIbase-Signature (t=UNIX_TIME,v1=HEX, HMAC-SHA256 over t + "." + the raw
body) in constant time, rejects timestamps more than 300 seconds from now, and runs your
step once per order_id.

Node 20 or newer. No runtime dependencies. Do not put a JSON body parser in front of the
handler: the signature is over the raw bytes.

docs/test-vectors.json holds signed sample deliveries computed with the secret "whsec_demo".
'''

PKG_OK = json.dumps({"name": "apibase-webhook-verifier", "version": "1.0.0", "type": "module",
                     "engines": {"node": ">=20"}, "scripts": {"test": "node --test"}}, indent=2) + "\n"


def sign(secret, t, body):
    return "t=%d,v1=%s" % (t, hmac.new(secret.encode(), ("%d." % t).encode() + body, hashlib.sha256).hexdigest())


def vectors(n):
    out = []
    for i in range(n):
        body = json.dumps({"event": "order.paid", "order_id": "demo-%04d" % i, "amount": "3.00"}, sort_keys=True)
        t = 1800000000 + i * 17
        out.append({"t": t, "body": body, "header": sign("whsec_demo", t, body.encode())})
    return out


README_BAD = '''# csvdedupe

A command line tool that removes duplicate rows from CSV files. Python 3.10 or newer.

    csvdedupe input.csv --key email --out clean.csv

It keeps the first row for each key and prints how many it dropped. This package has
nothing to do with webhooks.
'''

DEDUPE_PY = '''import csv
import sys


def dedupe(path_in, path_out, key):
    seen, dropped = set(), 0
    with open(path_in, newline="") as fi, open(path_out, "w", newline="") as fo:
        rd = csv.DictReader(fi)
        wr = csv.DictWriter(fo, fieldnames=rd.fieldnames)
        wr.writeheader()
        for row in rd:
            if row[key] in seen:
                dropped += 1
                continue
            seen.add(row[key])
            wr.writerow(row)
    return dropped


if __name__ == "__main__":
    print("dropped", dedupe(sys.argv[1], sys.argv[3], sys.argv[2]))
'''


def sample_rows(n):
    lines = ["id,email,name,city"]
    for i in range(n):
        lines.append("%d,user%d@example.org,Name %d,City %d" % (i, i // 2, i, i % 37))
    return "\n".join(lines) + "\n"


def build(path, files):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as z:
        for name in sorted(files):
            zi = zipfile.ZipInfo(name, DATE)
            zi.external_attr = 0o644 << 16
            z.writestr(zi, files[name])
    return os.path.getsize(path)


def grow(path, make_files):
    """Add padding rows until the zip is within 1% of the promised size."""
    n = 10
    while True:
        size = build(path, make_files(n))
        if size >= TARGET * 0.99:
            return size
        n += 5


def main():
    os.makedirs(os.path.join(OUT, "correct"), exist_ok=True)
    os.makedirs(os.path.join(OUT, "wrong"), exist_ok=True)
    ok = os.path.join(OUT, "correct", "apibase-webhook-verifier.zip")
    bad = os.path.join(OUT, "wrong", "apibase-webhook-verifier.zip")
    grow(ok, lambda n: {
        "README.md": README_OK, "package.json": PKG_OK, "src/verify.ts": VERIFY_TS, "src/index.ts": INDEX_TS,
        "test/verify.test.ts": TEST_TS, "examples/server.ts": EXAMPLE_TS,
        "docs/test-vectors.json": json.dumps(vectors(n), indent=1) + "\n"})
    grow(bad, lambda n: {
        "README.md": README_BAD, "pyproject.toml": '[project]\nname = "csvdedupe"\nversion = "0.3.1"\nrequires-python = ">=3.10"\n',
        "csvdedupe/__main__.py": DEDUPE_PY, "docs/sample.csv": sample_rows(n * 12)})
    meta = {"listing_slug": SLUG, "order_id": ORDER, "payment_tx": TX, "listing_size_bytes": TARGET, "files": {}}
    for label, p in (("correct", ok), ("wrong", bad)):
        data = open(p, "rb").read()
        meta["files"][label] = {"path": os.path.relpath(p, HERE), "bytes": len(data),
                                "sha256": hashlib.sha256(data).hexdigest(),
                                "host_as": "<your-host>/demo/%s/apibase-webhook-verifier.zip" % label}
    json.dump(meta, open(os.path.join(OUT, "fixtures.json"), "w"), indent=2)
    open(os.path.join(OUT, "SHA256SUMS"), "w").write(
        "".join("%s  %s\n" % (v["sha256"], v["path"]) for v in meta["files"].values()))
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
