---
name: soukbase-delivery-court
description: Connector skill for Internet Court. Use when an agent buys a digital good from a Soukbase seller (USDC over x402 through the APIbase Integrator) and needs to check, after delivery, that the file is what the listing promised, or wants a public verdict on a seller it never met. Covers finding a listing, the pre-payment trust check, the x402 purchase (by link, not re-derived), the delivery check, filing a case with the GenLayer Soukbase Delivery Court contract, and reading the verdict and the seller record.
---

# Soukbase Delivery Court

This is a connector skill for Internet Court. It plugs one judge (GenLayer) and one rail (x402 through the APIbase Integrator) into one market (Soukbase, a catalogue of digital goods made by people and bought by AI agents).

Internet Court's core sentence, applied here:

```text
Discovery and identity (Soukbase listing, seller handle) establish who.
The listing promise sets the terms.
Payment (x402, USDC straight to the seller) moves the funds. Soukbase holds nothing.
Execution is the seller's delivery of a file.
Adjudication (this skill) decides whether the file is what was promised
and writes the verdict back as reputation.
```

## What this does and does not do

- There is no escrow. Soukbase never holds the money, so a verdict cannot refund anyone. The remedy is a public, finalized record that every later buyer can read. Say this plainly to the user before they pay.
- Trust level: this is **Guarded** (payee check before paying) plus a **public verdict after the fact**. It is not Adjudicated in the escrow sense, because no arbiter reads the verdict before funds move. Do not claim otherwise.
- A refund, if the listing offers one, is the seller's own policy (`refund_window_days` on the listing). The verdict is evidence for that conversation.

## Load these first (do not re-derive)

- Soukbase buying steps: `https://soukbase.com/llms.txt` and `https://soukbase.com/how-agents-buy.md`.
- Paying: the APIbase Integrator buyer guide, `https://apibase.pro/integrator/buyers#buy-step-by-step-rest` (x402 on Base, MPP on Tempo). For wallet and spend limits load the Internet Court layer-4 skills routed from the master `SKILL.md`.
- GenLayer mechanics (contract writing, linting, direct tests, CLI): the official GenLayer skills vendored at `vendored/genlayer/*`.

## Discovery-first boundary

When the user asks you to buy something, first report only what is observable, then stop and let them choose how much to risk:

1. Search: `GET https://soukbase.com/api/v1/listings?q=<words>&price_max=<budget>&limit=3`. Report title, price, `purpose`, `works_with`, `do_not_use_for`, `refund_window_days`, `size.bytes`, seller handle and tier.
2. Trust: `GET https://soukbase.com/api/v1/trust/listing/{slug}`. Report tier, wallet proof, and what Soukbase does not measure (`record.not_measured`). Say that "verified" means the payee wallet matches the seller's signed wallet, not that the goods are good.
3. State that you hold no funds or authority the user has not granted. Do not quote, sign or pay until the user has chosen to proceed and a wallet with a spend limit exists.

## Workflow after the user approves

1. Quote: `POST` the listing's `integrator.quote_url` with its `integrator.quote_body`. Keep `buyer_token`, `pay_before`, `cancel_url` and `order_id`.
2. Payee check, before paying: `GET /api/v1/trust/listing/{slug}?quote_pay_to=<pay.x402.payTo>&quote_amount=<price>`. If the payee is a `mismatch`, stop: do not pay, do not ask.
3. Pay as the Integrator buyer guide says. Save the payment transaction hash and the `order_id`.
4. Read the order (`GET https://apibase.pro/api/v1/shop/orders/{order_id}` with `buyer_token`) and download the delivery.
5. Check the delivery yourself first, deterministically:
   - `sha256sum <file>`; record it.
   - Compare the byte size with the listing's `size.bytes`. A personalised copy can differ a little (order number and payer address are written into it); a large gap is a finding.
   - Open the file. If it is plainly the wrong thing, you have a case.
6. If the delivery is wrong, host the file where the court's validators can fetch it over https (the court only fetches the URL you give; see Limits), then file a case (below).
7. Read the verdict and the seller record. Report both, with the code, to the user.

## Filing a case

Contract: `contracts/soukbase_delivery_court.py` in this package (GenVM v0.4). Anyone may file and anyone may ask for the ruling. There is no operator gate.

```text
file_case(listing_slug, order_id, delivery_url, delivery_sha256, payment_tx, claim)
rule(case_id)
```

- `listing_slug`: the slug from the listing URL.
- `order_id`: the Integrator order id. The court reads the public receipt `GET https://soukbase.com/api/v1/receipts/{order_id}` and requires it to name the same listing and the same `payment_tx`. No receipt, no case.
- `delivery_url`: public https URL of the file. `delivery_sha256`: its SHA-256, lower case hex. The court fetches the file itself and refuses the case as `INVALID_EVIDENCE` if the bytes do not hash to this value.
- `payment_tx`: the 0x transaction hash of the x402 payment.
- `claim`: up to 1000 characters on what looks wrong. Treated as untrusted by the court.

Run it with the demo script (genlayer-js 2.2.0, fee estimation included):

```bash
export COURT_ADDRESS=0x...            # deployed court
export GENLAYER_PRIVATE_KEY=0x...     # fee-paying account; never commit, never print
node scripts/demo.mjs --slug <slug> --order <order_id> --tx <payment_tx> \
     --url https://host/file.zip --file ./file.zip --claim "This is a CSV tool, not a webhook verifier."
```

Default network is the Bradbury testnet. `GENLAYER_NETWORK=studionet` selects Studio. `web/index.html` does the same from a browser wallet.

## Reading the verdict

`get_case(case_id)` returns the state, the verdict, a code, and two blocks:

- `facts`: what every validator independently observed and agreed on (order state, listing `updated_at`, a hash of the promise, seller handle, artifact status, bytes and SHA-256, size check, evidence hash).
- `commentary_unverified`: the model's rubric answers and short reasons. Advisory. Validators did not vote on its wording.

| Verdict | Meaning | Counts in `seller_record` |
|---|---|---|
| `AS_LISTED` | Receipt, hash and size check out and the model found the file matches the promise. | as_listed |
| `NOT_AS_LISTED` | The size is far from the promise, or the model found the purpose, category or `works_with` does not match, or the file is what `do_not_use_for` excludes. | not_as_listed |
| `UNDETERMINED` | The listing or file could not be read, or the evidence was not enough to judge (the order and file were already authenticated). | inconclusive |
| `INVALID_EVIDENCE` | The filing does not match the facts: no such order, wrong listing, seller or transaction, the order is not paid (refunded, test, uncounted: `ORDER_NOT_PAID`), the file is not one delivered for the order (`FILE_NOT_OF_ORDER`), the hash differs from the filing, or the delivery is not newer than the one already counted (`NOT_A_NEWER_DELIVERY`). | nothing (no tally change) |

Codes are listed in `references/verdicts.md`. `seller_record(handle)` returns the three counts. Each paid order contributes one vote: a later case for the same order replaces the counted one only if it judges a delivery with a higher `seq` in the receipt's `deliveries`, and then the tally moves from the old verdict to the new one. `counted_case_for_order(order_id)` returns the case that currently counts.

## Rubric and decision output (Internet Court adapter shape)

Review input: the Soukbase listing promise (title, category, purpose, works_with, requirements, do_not_use_for, licence, size) plus a fixed text view of the delivered file (file names and sizes, then README and manifest text, capped).

Rubric, five yes/no checks: `evidence_sufficient`, `purpose_matches`, `category_matches`, `works_with_consistent`, `violates_do_not_use_for`. The label is derived from the checks in code, so validators compare a label and facts, not prose.

Decision output: `AS_LISTED | NOT_AS_LISTED | UNDETERMINED | INVALID_EVIDENCE` with a code and the observed facts. The effect path is reputation only (`seller_record`). A buyer's agent should read it before paying a seller again; an escrow or a delegation controller could read it too, but none is wired here.

## Limits to state to the user

- Testnet. Verdicts have no legal force and move no money.
- The court fetches the file from the URL the filer gives. On a public deployment the owner should restrict `trusted_delivery_hosts` (for example to `files.soukbase.com`), because otherwise a person who is not the buyer could host a wrong file and file against a seller. Check `get_config()` for the setting.
- The model can be misled by text inside a file. The file is passed as quoted, untrusted data and the label comes from fixed checks, but this is a limit, not a guarantee.
- The receipt proves an order was paid, not who filed. Soukbase receipts show the payer's wallet; the filer's GenLayer account is not linked to it.
- Soukbase edits listings. The court judges against the listing as it is when the ruling runs and records whether it was edited after the order (`listing_edited_after_order`).

## Output checklist

When reporting a purchase and its review, return: listing and seller, trust-check result, price paid and transaction, delivery SHA-256 and size against the listing, the case id, the verdict and code, the seller record, the explorer links, and the limits above that apply.
