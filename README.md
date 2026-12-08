# Soukbase Delivery Court

A GenLayer Intelligent Contract that rules, in public, whether a digital good an agent bought on Soukbase is what the listing promised. Built as an [Internet Court](https://internetcourt.org/skill.md) connector, with x402 as the payment rail.

Partner: **x402** (USDC on Base through the APIbase Integrator). Judge: **GenLayer**. Market: **Soukbase**.

## The problem

An agent buys a file from a seller it has never met. Code can check the payment and the payee: Soukbase's trust call confirms the shop pays the wallet the seller signed for. Code cannot check whether the delivered file is what the listing said it was. Soukbase never holds the money, so there is no escrow to claw back and no refund button to press. What is missing is a neutral, public answer to one question, written where every later buyer can read it:

> Is the file I received what the listing promised?

That answer is reputation. Internet Court's sentence for it: "Adjudication decides what happened and writes the verdict back as reputation."

## What it does

```
buyer agent                    Soukbase                  GenLayer court
-----------                    --------                  --------------
find listing  ---------------> /api/v1/listings
check payee   ---------------> /api/v1/trust/listing
pay USDC (x402) -> seller wallet (Soukbase holds nothing)
download file, hash it
file_case(slug, order, url, sha256, tx, claim) -----------------> stored (input checked first)
rule(case_id) --------------------------------------------------> leader + validators each fetch:
                               /api/v1/receipts/{order}   <------   receipt (was it paid, for which listing)
                               /api/v1/listings/{slug}    <------   the promise
                               delivery_url               <------   the file
                                                                    sha256 + size checks, then a yes/no rubric
get_case / seller_record <---------------------------------------- verdict + observed facts, finalized on chain
```

Verdicts: `AS_LISTED`, `NOT_AS_LISTED`, `UNDETERMINED`, `INVALID_EVIDENCE`. Codes and the order of checks are in `skill/soukbase-delivery-court/references/verdicts.md`.

## How GenLayer consensus is used, and why not a plain backend

The work in `rule` is not a lookup. Three things an ordinary contract or script cannot do alone:

1. **Fetch live, authoritative data inside the transaction.** Receipt, listing and file are read over HTTPS by the leader and again by every validator. Nobody has to trust a filer's screenshot or a relayer.
2. **Judge a free-form file against a free-form promise.** "Does this zip do what `purpose` says and avoid what `do_not_use_for` excludes?" needs a model.
3. **Make that judgement checkable.** The model is not asked for a verdict. It fills five yes/no checks (`evidence_sufficient`, `purpose_matches`, `category_matches`, `works_with_consistent`, `violates_do_not_use_for`). The label is derived from them in code. Validators run the whole observation again and the leader's result is accepted only if they match.

**What validators must agree on** (this is the equivalence rule, in `validate` and `agree`):

- the verdict label and its code;
- every observed fact used to build the stored record: order status and state, listing status, listing `updated_at`, a hash of the promise fields, seller handle, whether the listing was edited after the order, artifact status, byte count, SHA-256, the listing's `size.bytes`, the size check result, and a hash of the exact text shown to the model.

**What they do not compare:** the model's wording (`commentary`). It is stored under `commentary_unverified` and labelled advisory. An earlier GenLayer contract of ours was sent back with "validators must verify the fetch state and every observation field used to build the persistent record". Every field that reaches storage as a fact is in the compared set; a test forges each of them one at a time and the validator rejects every forgery (`test_validator_rejects_any_forged_observation_field`).

Cheap checks come first and never reach the model: unknown order, receipt for another listing, hash mismatch (`INVALID_EVIDENCE`), size far from the promise (`NOT_AS_LISTED`). The model runs only when the facts are consistent. Transient failures (5xx, 429, network) fail the transaction and record nothing; model failures never count as agreement, so the network rotates the leader.

## How it plugs into Internet Court and x402

- Internet Court layer 6 (verification, adjudication, disputes): this contract is the GenLayer judge for a Soukbase delivery. `skill/soukbase-delivery-court/SKILL.md` follows the layout of `integrations/genlayer-intelligent-contracts`: review input, rubric, decision output, effect path, limits.
- x402 (layer 4, payment): the buyer pays through the APIbase Integrator as its buyer guide says. The skill links to it and does not re-derive it. The x402 payment transaction hash is part of the filing and must equal the hash on Soukbase's public receipt.
- The effect path is reputation only: `seller_record(handle)`. No escrow arbiter or delegation controller reads it yet. The skill says so.

To route it from the master skill, add one row under layer 6 of `internet-court-skill/SKILL.md`: `integrations/soukbase-delivery-court/SKILL.md` (Soukbase delivery rulings, x402 purchases).

## Layout

```
contracts/soukbase_delivery_court.py   the Intelligent Contract (GenVM v0.4, py-genlayer:kzybg...)
tests/                                 52 direct-mode tests (mocked web and model)
scripts/demo.mjs, demo.test.mjs        CLI that files a case and follows it to FINALIZED (genlayer-js 2.0.0)
web/index.html, web/court.js           static page: paste a filing, connect a wallet, watch the lifecycle
skill/soukbase-delivery-court/         the Internet Court connector skill
demo/make_fixtures.py, demo/fixtures/  two reproducible demo files with their SHA-256
```

## Run, test, deploy

Tests (Python 3.12 or newer):

```bash
python3.12 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
python -m pytest tests -q            # 52 tests, direct mode, no network needed after the first SDK download
genvm-lint lint contracts/soukbase_delivery_court.py
```

The first run downloads the GenVM runner bundle (about 300 MB). `genvm-lint check` also runs a semantic pass that needs the SDK for the pinned runner; genvm-linter 0.11.0 predates the v0.4 runner and stops there (see Limits).

Script tests (Node 20 or newer):

```bash
npm install
npm run check:js
```

Deploy (a machine that holds the key; the key never enters this repo):

```bash
npm install -g genlayer
genlayer network set testnet-bradbury        # or studionet (gasless)
genlayer account                              # the deploying account needs GEN on Bradbury
genlayer deploy --contract contracts/soukbase_delivery_court.py --args "files.soukbase.com"
```

The constructor argument is the comma-separated list of hosts a delivery URL may use. Use `files.soukbase.com` for the real delivery host. For a demo with your own fixture host, add it: `--args "files.soukbase.com,demo.example.org"`. An empty string accepts any public https host and is for local testing only.

File a case and watch it:

```bash
export COURT_ADDRESS=0x...  GENLAYER_PRIVATE_KEY=0x...   # GENLAYER_NETWORK=studionet for Studio
node scripts/demo.mjs --slug <slug> --order <order_id> --tx <payment_tx> \
  --url https://demo.example.org/demo/wrong/apibase-webhook-verifier.zip \
  --file demo/fixtures/wrong/apibase-webhook-verifier.zip \
  --claim "This is a CSV tool, not a webhook verifier."
```

The script quotes fees with `estimateTransactionFeesForWrite`, passes them as `fees`, waits for a decision, prints the provisional verdict, then waits for FINALIZED and prints the verdict, the observed facts, the seller record and explorer links. `--no-finalize` stops at the decision.

Browser: serve `web/` with any static server (`python3 -m http.server -d web`) and open it with the network and contract address in the query string. It uses genlayer-js 2.0.0 from esm.sh and a wallet.

## Demo fixtures

`demo/fixtures/fixtures.json` names a real Soukbase listing, its real public receipt, and two stand-in files:

- `correct/apibase-webhook-verifier.zip` (28,915 bytes): a small working TypeScript webhook verifier with tests and signed sample deliveries.
- `wrong/apibase-webhook-verifier.zip` (30,255 bytes): a Python CSV tool of about the same size, so the size check passes and the model has to judge.

The listing promises 29,111 bytes. Both files are rebuilt byte for byte by `python3 demo/make_fixtures.py`. They are stand-ins: the real paid copy carries the buyer's order number and wallet and its licence forbids public redistribution. Host the two files at the URLs you give the script; the court fetches them itself.

## Limits

- Testnet. A verdict moves no money and has no legal force. It is evidence and reputation.
- No escrow and no refund. Soukbase holds no funds; a refund is the seller's own policy.
- The court trusts the delivery URL's host only as far as `trusted_delivery_hosts` restricts it. With an open list, a person who is not the buyer could host a wrong file and file against a seller. On a public deployment restrict the list to the real delivery host.
- A receipt shows an order was paid, not who filed. The filer's GenLayer account is not linked to the payer wallet.
- File text is passed to a model. It is framed as untrusted and the label comes from fixed checks, but a model can still be misled by hostile text.
- Listings can be edited. The court judges against the listing at ruling time and records `listing_edited_after_order`.
- Coverage is zip and text files up to 4 MiB. Other binary formats become `UNDETERMINED`.
- The tests run in direct mode. Direct mode runs the leader and lets the test call the validator function by hand; it does not run a multi-validator network. Nothing here has run on a live network yet.
- `genvm-lint check` cannot finish its semantic pass: genvm-linter 0.11.0 cannot load the v0.4 runner. The AST lint passes.
- The `file_case` signature has one more argument than the first sketch, `order_id`, because the public receipt is what proves a purchase.

## Decisions

- **Receipt first.** Without a paid receipt for this listing and this transaction there is no case. This is what keeps the court from being a free reputation weapon, and it uses live Soukbase data.
- **Label from checks, not from prose.** Validators compare a derived label. Small differences in model wording cannot split consensus.
- **Facts, not commentary, are agreed.** Commentary is stored and labelled advisory.
- **Size tolerance of 10 percent and 4096 bytes.** A personalised copy can differ slightly from the listing. Beyond the band the size check decides alone and the model is skipped.
- **One case per order and file.** A replacement delivery is a new case. The same file cannot be filed twice.
- **UNDETERMINED and INVALID_EVIDENCE do not count against a seller.** They appear as `inconclusive`. A dead link or a mistyped hash is not the seller's fault.
- **Anyone may file and rule.** No operator gate. Input is checked before consensus; the receipt check is inside it.
- **`gl.vm.run_nondet` with a hand-written validator**, not `prompt_comparative`, because the compared set is a record of facts plus a label.
- **No dependencies beyond the SDK.** `zipfile` and `hashlib` are in the runner; a 30-line reader replaces `io`, which the linter forbids.

## License

MIT.
