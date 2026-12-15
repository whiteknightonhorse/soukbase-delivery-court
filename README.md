# Soukbase Delivery Court

A GenLayer Intelligent Contract that rules, in public, whether a digital good an agent bought on Soukbase is what the listing promised. Built as an [Internet Court](https://internetcourt.org/skill.md) connector, with x402 as the payment rail.

Partner: **x402** (USDC on Base through the APIbase Integrator). Judge: **GenLayer**. Market: **Soukbase**.

Demo video (44 s): https://www.youtube.com/watch?v=xZa7ZbLiZGg. Rebuild it with `bash demo/video/build.sh` (narration text in `demo/video/narration.txt`, synthetic voice).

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
- every observed fact used to build the stored record: order status and state, the seq of the delivery being judged, listing status, listing `updated_at`, a hash of the promise fields, seller handle, whether the listing was edited after the order, artifact status, byte count, SHA-256, the listing's `size.bytes`, the size check result, and a hash of the exact text shown to the model.

**What they do not compare:** the model's wording (`commentary`). It is stored under `commentary_unverified` and labelled advisory. An earlier GenLayer contract of ours was sent back with "validators must verify the fetch state and every observation field used to build the persistent record". Every field that reaches storage as a fact is in the compared set; a test forges each of them one at a time and the validator rejects every forgery (`test_validator_rejects_any_forged_observation_field`).

Cheap checks come first and never reach the model: unknown order, receipt for another listing or seller, an order that is not paid (`ORDER_NOT_PAID`: state other than `paid`, a test order, or `counted` false), a file whose SHA-256 is not in the receipt's `deliveries` (`FILE_NOT_OF_ORDER`), hash mismatch (all `INVALID_EVIDENCE`), size far from the promise (`NOT_AS_LISTED`). The model runs only when the facts are consistent. Transient failures (5xx, 429, network) fail the transaction and record nothing; model failures never count as agreement, so the network rotates the leader.

## How it plugs into Internet Court and x402

- Internet Court layer 6 (verification, adjudication, disputes): this contract is the GenLayer judge for a Soukbase delivery. `skill/soukbase-delivery-court/SKILL.md` follows the layout of `integrations/genlayer-intelligent-contracts`: review input, rubric, decision output, effect path, limits.
- x402 (layer 4, payment): the buyer pays through the APIbase Integrator as its buyer guide says. The skill links to it and does not re-derive it. The x402 payment transaction hash is part of the filing and must equal the hash on Soukbase's public receipt.
- The effect path is reputation only: `seller_record(handle)`. No escrow arbiter or delegation controller reads it yet. The skill says so.

To route it from the master skill, add one row under layer 6 of `internet-court-skill/SKILL.md`: `integrations/soukbase-delivery-court/SKILL.md` (Soukbase delivery rulings, x402 purchases).

## Layout

```
contracts/soukbase_delivery_court.py   the Intelligent Contract (GenVM v0.4, py-genlayer:kzybg...)
tests/                                 54 direct-mode tests (mocked web and model)
scripts/demo.mjs, demo.test.mjs        CLI that files a case and follows it to FINALIZED (genlayer-js 2.2.0)
scripts/live-studionet.mjs             deploys on Studio with a throwaway account and runs both demo cases
web/index.html, web/court.js           static page: paste a filing, connect a wallet, watch the lifecycle
skill/soukbase-delivery-court/         the Internet Court connector skill
demo/make_fixtures.py, demo/fixtures/  two reproducible demo files with their SHA-256
```

## Run, test, deploy

Tests (Python 3.12 or newer):

```bash
python3.12 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
python -m pytest tests -q            # 54 tests, direct mode, no network needed after the first SDK download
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

The script quotes fees (simulation first, then the network default estimate, then the SDK default), passes them as `fees`, waits for a decision, prints the provisional verdict, then waits for FINALIZED and prints the verdict, the observed facts and the transaction ids. `--no-finalize` stops at the decision. Where the receipt carries the return value (Studio) the script uses it. Where it does not (Bradbury) the script reads the chain instead, see "Bradbury read path" below. Before the first write it checks `isGhostContract(court)` on the consensus contract the SDK addresses and stops with a named error if the court is not registered there.

Resuming and re-reading (no typed case id is accepted; the id is always derived from the chain):

```bash
COURT_FROM_BLOCK=904273 COURT_ADDRESS=0x... GENLAYER_PRIVATE_KEY=0x... node scripts/demo.mjs --file-tx <file_case tx id>
COURT_FROM_BLOCK=904273 COURT_ADDRESS=0x... node scripts/demo.mjs --rule-tx <rule tx id>     # read-only, needs no key
```

`--file-tx` reads the filing from the transaction calldata and never sends `file_case`. If the court queue already holds a successful `rule` for that case it reads that transaction, otherwise it sends `rule`. Transaction links are printed only when `COURT_EXPLORER_TX` is set (a prefix such as `https://host/tx/`, for Bradbury `COURT_EXPLORER_TX=https://scan.bradbury.genlayer.com/tx/`), which is done after a browser has shown the court address and the transaction id on that explorer.

Browser: serve `web/` with any static server (`python3 -m http.server -d web`) and open it with the network and contract address in the query string. It uses genlayer-js 2.2.0 from esm.sh and a wallet. On Bradbury the page has no log reader, so it stops after `file_case` with an error that shows the transaction id and the `--file-tx` command; the page is measured on Studio only.

## Demo fixtures

`demo/fixtures/fixtures.json` names a real Soukbase listing, its real public receipt, and two stand-in files:

- `correct/apibase-webhook-verifier.zip` (28,915 bytes): a small working TypeScript webhook verifier with tests and signed sample deliveries.
- `wrong/apibase-webhook-verifier.zip` (30,255 bytes): a Python CSV tool of about the same size, so the size check passes and the model has to judge.

The listing promises 29,111 bytes. Both files are rebuilt byte for byte by `python3 demo/make_fixtures.py`. They are stand-ins: the real paid copy carries the buyer's order number and wallet and its licence forbids public redistribution. Host the two files at the URLs you give the script; the court fetches them itself.

## Live runs

### GenLayer Studio (studionet), 2026-12-08

Run by `node scripts/live-studionet.mjs`. The filer is a throwaway account created in the script and discarded; no key of ours was used. Studio is gasless. Fixtures were fetched by the validators from raw.githubusercontent.com at commit `6f5ebd2`.

- Court contract: `0x7267E047ec843503dD6e3B290e8F43da7E630D98` (trusted hosts `files.soukbase.com,raw.githubusercontent.com`)
- Deploy tx: [`0xc2f8070c569e2eed228497ba75c26a8dc382fd4a8e51716200b023bc608b8513`](https://genlayer-explorer.vercel.app/tx/0xc2f8070c569e2eed228497ba75c26a8dc382fd4a8e51716200b023bc608b8513)
- Filer (throwaway): `0x559fC6f4c415203BF086b22E65b92c3F297D6eFd`

| File | Expected | Verdict | Case | file_case tx | rule tx |
|---|---|---|---|---|---|
| wrong | NOT_AS_LISTED | **NOT_AS_LISTED** (LLM_PURPOSE_MISMATCH) | 1 | [`0xb018b3bc1f...`](https://genlayer-explorer.vercel.app/tx/0xb018b3bc1fcc26d7b3240d777984dc697a17f49ae4a3408eff69271fb61f7144) | [`0x9b74347616...`](https://genlayer-explorer.vercel.app/tx/0x9b743476161ed52c5efed3a7b276c89ea64c06a0fc953e4371537bb83d64200b) |
| correct | AS_LISTED | **AS_LISTED** (LLM_AS_LISTED) | 2 | [`0xe4517d01f8...`](https://genlayer-explorer.vercel.app/tx/0xe4517d01f8c95eacda927aa023766b79b2c45efabc2c70139d89a80f295985b2) | [`0x4cb5254fec...`](https://genlayer-explorer.vercel.app/tx/0x4cb5254fecd2c88c217b0cd9bb88aa87d64f1a155811ecf2f1600a72186763c1) |

Seller record after both rulings, read from the contract: `{"as_listed": 1, "handle": "webhook-verifier-lab", "inconclusive": 0, "not_as_listed": 1}`. The full record (observed facts and the model's reasons for each case) is in `demo/live-runs.json`.

Both rulings were taken at the decided (ACCEPTED) stage. The run did not wait for FINALIZED, so the appeal window was still open when it was recorded. Run `scripts/demo.mjs` without `--no-finalize` to wait for it.

What the first live run taught us, both fixed here:

- The model first judged the correct stand-in `NOT_AS_LISTED`, because the listing's long free-text description lists features (29 tests, file store, Fetch adapter) that a small stand-in cannot have. The court now judges against the structured promise fields only (purpose, category, works_with, requirements, do_not_use_for, formats, licence, size), not the description.
- A ruling can take longer than the SDK's default wait. One run timed out at "decided" while the network was still working; the scripts now wait up to 10 minutes per transaction.

### GenLayer Bradbury testnet

A court was deployed on Bradbury at `0x36b23468c7ED56Ad767cFF2f1FFf2547787257F2` (trusted hosts `files.soukbase.com,raw.githubusercontent.com`) from the first commit. It belongs to an older consensus deployment (see below) and cannot be used with the scripts here.

A second court was deployed on 2026-12-08 at `0x0C65260D1D9FBB1a64420575CC7732485947E5Ed` (same trusted hosts) with the same contract file (sha256 `02b2d0856b55177623e16c4887e4cbff68691c8659ac665726821e6491aaa7ae`). Deploy tx `0x0b862f967dee978e9154d67a9cf1402bc5cadfd6f40ceaeb5356ac2c8f889f73` is FINALIZED, MAJORITY_AGREE, FINISHED_WITH_RETURN, and its decoded code hash matches.

#### Live runs on Bradbury, 2026-12-09 (FINALIZED)

Run with `node scripts/demo.mjs`, filer `0x2c111FCD3082083C9B287DD9DA5995f190968Ef9`, court `0x0C65260D1D9FBB1a64420575CC7732485947E5Ed`. On 2026-12-09 at 14:30Z both rule transactions read FINALIZED with the fixed script (`--rule-tx`): lifecycle stored Finalized, projected Finalized, resolution action NoOp. Log: `demo/evidence/live-reads-20261209T1430Z.log`.

| File | Expected | Verdict | Case | file_case tx | rule tx |
|---|---|---|---|---|---|
| wrong | NOT_AS_LISTED | **NOT_AS_LISTED** (LLM_CATEGORY_MISMATCH) | 1 | [`0x604234d7f09c3e48ac7e29c07f907c5b46e6a2990d269223d1712129f8152a69`](https://scan.bradbury.genlayer.com/tx/0x604234d7f09c3e48ac7e29c07f907c5b46e6a2990d269223d1712129f8152a69) | [`0x238f79d83d88fe71e52aaf35186db0a1f086f0a9e99910d654b54254fabb6a93`](https://scan.bradbury.genlayer.com/tx/0x238f79d83d88fe71e52aaf35186db0a1f086f0a9e99910d654b54254fabb6a93) |
| correct | AS_LISTED | **AS_LISTED** (LLM_AS_LISTED) | 2 | [`0x9c9e80693c1fb49eb6e52409c523a6dcc4fee435168dbfbf53d6025c67163a7e`](https://scan.bradbury.genlayer.com/tx/0x9c9e80693c1fb49eb6e52409c523a6dcc4fee435168dbfbf53d6025c67163a7e) | [`0xebd00a398780d9bf05c172f03f65544461358c12fbbb5f8900034d53084bee86`](https://scan.bradbury.genlayer.com/tx/0xebd00a398780d9bf05c172f03f65544461358c12fbbb5f8900034d53084bee86) |

How these were obtained:

- The four writes were sent by commit `88c6bfb` on 2026-12-09 between 13:33Z and 13:36Z. That run exited 1 after the decision, because of a defect in the script that was fixed in T-SDC-02 (commit `ca5c77f`).
- The verdicts were read afterwards, read-only, with `ca5c77f`: `--rule-tx` at 13:51Z, and `--file-tx --no-finalize` at 13:52Z. The second read found the existing rulings and sent nothing. The filer balance was 14969472039331912239 wei before and after.
- The table comes from the output of the fixed script only. Logs: `demo/evidence/live-reads-20261209T1351Z.log` and `demo/evidence/live-filetx-20261209T1352Z.log`. The transaction dump read at block 921714 is `demo/evidence/dump-five-txs-20261209T1348Z.json`.

What was recorded:

- Both file_case and both rule transactions: status ACCEPTED, result MAJORITY_AGREE, FINISHED_WITH_RETURN. At the first read (13:51Z) the lifecycle was stored Accepted, projected Accepted, resolution action NoOp.
- Votes in the dump: the case 1 rule tx has 3 of 5 validators FINISHED_WITH_RETURN and 2 NONDET_DISAGREE. The case 2 rule tx has 5 of 5 FINISHED_WITH_RETURN.
- The wrong file got LLM_CATEGORY_MISMATCH here and LLM_PURPOSE_MISMATCH on Studio. The verdict is the same, NOT_AS_LISTED.
- Fee: 4000000000010352 wei per write (network default estimate), 16000000000041408 wei for the four writes.
- Seller record read from the contract: `{"as_listed":1,"handle":"webhook-verifier-lab","inconclusive":0,"not_as_listed":1}`.
- The deploy tx is FINALIZED (dump 13:48Z, block 921714).

Explorer: the pages were confirmed in a browser on 2026-12-09 14:31Z. The address page `https://scan.bradbury.genlayer.com/address/0x0C65260D1D9FBB1a64420575CC7732485947E5Ed` lists all five transactions (deploy, 2 file_case, 2 rule) as FINALIZED, fee 0,004 GEN each. The tx pages show "Finalized • Succeeded" for both rule transactions. Screenshots: `demo/evidence/bradbury-address-0x0C65-finalized-20261209T1431Z.jpg`, `demo/evidence/bradbury-rule1-0x238f79d8-finalized-20261209T1431Z.jpg`, `demo/evidence/bradbury-rule2-0xebd00a39-finalized-20261209T1431Z.jpg`.

#### Redeploy of `a1ab16b` and the steward cases on Bradbury, 2026-12-15

Court `0x7cF6e2C53cBCA8d703D53EBaFE9fE075F7242Ef6` runs the contract at commit `a1ab16b` (file sha256 `109da591cb859952fb8ba573d3df2c57aa2a14f7607279acf480cd57987d317b`, trusted host `files.soukbase.com`). Deployed with genlayer CLI 0.40.3 (the CLI that worked on 2026-12-08; the older 0.40.0-rc.5 addresses the old consensus set and its deploy tx never became visible), keystore account `0x2c111FCD3082083C9B287DD9DA5995f190968Ef9`, network default fees, 2026-12-15 about 02:00Z.

- Deploy tx: [`0xf12d9ad0e109b152337dbef6a152078490f934af94610a9a2c3e5f351f53f340`](https://scan.bradbury.genlayer.com/tx/0xf12d9ad0e109b152337dbef6a152078490f934af94610a9a2c3e5f351f53f340) (ACCEPTED, MAJORITY_AGREE, FINISHED_WITH_RETURN; FINALIZED).
- Explorer address page (HTTP 200): https://scan.bradbury.genlayer.com/address/0x7cF6e2C53cBCA8d703D53EBaFE9fE075F7242Ef6
- Writes: the CLI patched to take `s#` plain-string arguments (`index.strarg.js`, one line in `parseScalar`); each write confirmed FINISHED_WITH_RETURN before the next. Reads: raw `gen_call` on `https://rpc.bradbury.genlayer.com`. Tally read: `seller_record("webhook-verifier-lab")`, which was `{"as_listed":0,"inconclusive":0,"not_as_listed":0}` before every case and after every case.

All eight transactions (deploy, 3 file_case, 3 rule, the reverted case 4 file_case) read lifecycle stored Finalized, projected Finalized, resolution action NoOp at 2026-12-15 02:45Z, read with genlayer-js `getTransactionLifecycle`.

Cases that must not move the seller tally (filer `0x2c11...8Ef9`, file URL `https://files.soukbase.com/d/bUPFN-LJK3CWq7pv7yEgoy07_2qzLbmOG4x0nJll4aY`, listing `apibase-webhook-verifier-ts-signature-idempotency-response-ba6d0e`):

| # | Case | Expected | Actual | file_case tx | rule tx |
|---|---|---|---|---|---|
| 1 | Unpaid order `eeeeea57-6a47-4422-b57a-3d4741892659` (a fresh free quote) | refusal, tally unchanged | case 1 `INVALID_EVIDENCE` / `ORDER_NOT_FOUND` (the public receipt answers 404 for an order that was only quoted), seller empty, tally unchanged | [`0x687ff3e9...`](https://scan.bradbury.genlayer.com/tx/0x687ff3e99cefa730f4a5c0a022d9ef499d4dc94c0f5e836514a1d9ef48fe9fe3) | [`0x434e6560...`](https://scan.bradbury.genlayer.com/tx/0x434e656086c60cf4fb8533c690e2823f977532317fdc573787615b38e1b3bd43) |
| 2 | Unrelated file: order `7dbfa6e3-4ee1-4eed-b619-db67d0ecc594`, sha256 `681cd4ad...dcf2c` (not in its deliveries) | refusal (file not of the order), tally unchanged | case 2 `INVALID_EVIDENCE` / `ORDER_NOT_PAID`, seller empty, tally unchanged. The paid-order check runs before the file check and this order is uncounted (see case 3), so it stops there | [`0x882f90ee...`](https://scan.bradbury.genlayer.com/tx/0x882f90ee4b9d1adba9ca7084ce58df1d01189160198e824ac2fd0c8ea4b4a651) | [`0xf829dd9b...`](https://scan.bradbury.genlayer.com/tx/0xf829dd9b9856cb17ec977ecca02f4e3546191d9d18a243c56100bcf827de5795) |
| 3 | Real order `7dbfa6e3-...`, real delivered sha256 `1a1453ef...b733e` (seq 1 in the receipt), payer is the operator's own wallet | refusal `ORDER_NOT_PAID` class (receipt `counted:false`), tally unchanged | case 3 `INVALID_EVIDENCE` / `ORDER_NOT_PAID` (receipt state `paid`, `counted:false`), `delivery_seq` null, seller empty, tally unchanged | [`0x5080fa74...`](https://scan.bradbury.genlayer.com/tx/0x5080fa74fd02a5e875840802bc58637551cbd4ead786145fe120719e7267977e) | [`0x7cbe7d51...`](https://scan.bradbury.genlayer.com/tx/0x7cbe7d513db1a91a1e099bd73784d0c1693c53cade97d602e00ed59985819d4e) |
| 4 | Repeated filing of case 3 (same order and sha256) | duplicate guard, tally unchanged | `file_case` tx decided ACCEPTED with leader FINISHED_WITH_ERROR; `get_config.cases` stayed 3, `case_id_for_order` still `3`, tally unchanged | [`0xe3ce2d64...`](https://scan.bradbury.genlayer.com/tx/0xe3ce2d6430bfedddf5e34498e9a5211c5b4157e1ba0e08bb88a83d60bd25579c) | none (no new case) |

Not shown by these four: a paid, counted order with a delivered file (the positive path and the authenticated replacement). Every paid order available had `counted:false` because the payer was the operator's own wallet, so no live case could move the tally; the positive path and the replacement rule are covered by the direct-mode tests. The text of the case 4 revert was not read from the chain (the CLI receipt does not print it); the contract's only revert for a repeated `order_id:sha256` key is `a case for this order and this file already exists`.

Measured by the dispatcher on 2026-12-08:

- Two consensus deployments exist for chain 4221. genlayer-js 2.2.0 addresses `0x0f4F0e05475723790E4a2ed0598370783C300926`; 2.0.0 addressed `0x2E2766cbc3E5e61Ce93bBcdCBb3eAcB82082A019`. The first court, `0x36b23468c7ED56Ad767cFF2f1FFf2547787257F2`, belongs to the older set and cannot be used with this SDK. `0x0C65...` is registered on the new one (`isGhostContract` is true). This repo uses 2.2.0 only.
- The preset RPC has no `gen_call`, so `readContract` and fee simulation fail there. Reads that go through `gen_call` work on `https://rpc.bradbury.genlayer.com` (measured `GENLAYER_READ_RPC` value on 2026-12-08: `get_config` answered `{"cases":0,"trusted_delivery_hosts":"files.soukbase.com,raw.githubusercontent.com"}`). It is optional: when set, the script cross-checks the chain reading against `get_case` and stops on a mismatch.
- Bradbury receipts carry no return value. The CLI cannot file a case either: it turns a `0x...` argument into a number and keeps the quote characters of a quoted one, so the transaction hash and the SHA-256 fail the contract's format checks. Use `scripts/demo.mjs`.
- `COURT_FROM_BLOCK` for this court is **904273**, not the deploy's `activationBlock` 904274: the deploy's `NewTransaction` log sits one block before its activation block, and a scan from 904274 finds nothing. A scan from 894274 in 10 000-block chunks finds exactly one log, the deploy. No range limit error appeared at 10 000 blocks.

### Bradbury read path

- **Verdict.** `getTransaction` on the `rule` tx (eth_call only). The script requires ACCEPTED or FINALIZED, AGREE or MAJORITY_AGREE, FINISHED_WITH_RETURN, recipient = court, and call `rule(<case id>)`. It decodes `eqBlocksOutputs` (a calldata map `{nd_outs: [bytes]}`; one element, first byte `00` = return, the rest is the leader's `{verdict, code, facts, commentary}`) and requires `facts.artifact_sha256` to equal the filed sha (null prints "binding not confirmed by facts"). This is the leader's output that validators voted to agree with on verdict, code and facts; the stored record equals it by the deployed code but is not read back, and the commentary is not agreed.
- **Case id.** `file_case` is deterministic, so its return value is nowhere in the stored transaction. The id is derived: `eth_getLogs` for `NewTransaction` with `recipient` = court from `COURT_FROM_BLOCK` in 10 000-block chunks, every transaction fetched in log order, an undecided earlier transaction is a "queue not settled" error, and the id is the number of successful `file_case` transactions up to and including ours. It is reported as `derived-from-chain-queue`.
- Measured on 2026-12-09: the decoder read the non-empty `eqBlocksOutputs` of two real `rule` transactions on the new set (see Live runs on Bradbury). The decoder is also tested on the empty value and on a sample built with the SDK's calldata encoder.

## Limits

- Testnet. A verdict moves no money and has no legal force. It is evidence and reputation.
- No escrow and no refund. Soukbase holds no funds; a refund is the seller's own policy.
- The court trusts the delivery URL's host only as far as `trusted_delivery_hosts` restricts it. With an open list, a person who is not the buyer could host a wrong file and file against a seller. On a public deployment restrict the list to the real delivery host.
- A receipt shows an order was paid, not who filed. The filer's GenLayer account is not linked to the payer wallet. What is authenticated is the file, not the filer: the judged SHA-256 must be one of the copies Soukbase lists in `receipt.deliveries` for that order. Trust in the receipt is trust in soukbase.com.
- File text is passed to a model. It is framed as untrusted and the label comes from fixed checks, but a model can still be misled by hostile text.
- Listings can be edited. The court judges against the listing at ruling time and records `listing_edited_after_order`.
- Coverage is zip and text files up to 4 MiB. Other binary formats become `UNDETERMINED`.
- The tests run in direct mode. Direct mode runs the leader and lets the test call the validator function by hand; it does not run a multi-validator network. The full flow has run on Studio and on Bradbury (see Live runs; Bradbury rulings read FINALIZED on 2026-12-09).
- `genvm-lint check` cannot finish its semantic pass: genvm-linter 0.11.0 cannot load the v0.4 runner. The AST lint passes.
- The `file_case` signature has one more argument than the first sketch, `order_id`, because the public receipt is what proves a purchase.

## Decisions

- **Receipt first.** Without a paid receipt for this listing and this transaction there is no case. This is what keeps the court from being a free reputation weapon, and it uses live Soukbase data.
- **The promise is the structured fields, not the description.** The long description is prose that a fixed rubric would hold the file to feature by feature; a live run showed it flipping an honest stand-in to NOT_AS_LISTED.
- **Write methods return their result.** `file_case` returns the case id and `rule` returns the verdict as a JSON string; on Studio the receipt carries both. On Bradbury the receipt has no return value and the scripts read the chain instead (see above).
- **Label from checks, not from prose.** Validators compare a derived label. Small differences in model wording cannot split consensus.
- **Facts, not commentary, are agreed.** Commentary is stored and labelled advisory.
- **Size tolerance of 10 percent and 4096 bytes.** A personalised copy can differ slightly from the listing. Beyond the band the size check decides alone and the model is skipped.
- **One vote per purchase.** The reputation key is the order id alone. Several cases may be filed for an order (the same file cannot be filed twice), but only one counts toward `seller_record`. The first ruled case counts. A later case replaces it only if it judges a delivery with a higher `seq` in `receipt.deliveries`; the tally then moves from the old verdict to the new one and the number of judged purchases does not change. An equal or lower `seq` is ruled `NOT_A_NEWER_DELIVERY` and moves nothing. `counted_case_for_order(order_id)` shows which case counts.
- **Refusals move no tally.** An unpaid, test or uncounted order, a receipt that does not match the filing, a seller mismatch, a file that is not in `receipt.deliveries`, and a hash mismatch all return no seller, so the seller's record is unchanged.
- **UNDETERMINED does not count against a seller.** It appears as `inconclusive` once the order and file are authenticated (a dead link, too little evidence). `INVALID_EVIDENCE` never reaches the tally.
- **Anyone may file and rule.** No operator gate. Input is checked before consensus; the receipt check is inside it.
- **`gl.vm.run_nondet` with a hand-written validator**, not `prompt_comparative`, because the compared set is a record of facts plus a label.
- **No dependencies beyond the SDK.** `zipfile` and `hashlib` are in the runner; a 30-line reader replaces `io`, which the linter forbids.

## License

MIT.
