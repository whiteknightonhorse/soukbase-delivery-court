#!/usr/bin/env node
// File a Delivery Court case for a Soukbase purchase and follow it to the verdict.
//
//   COURT_ADDRESS=0x... GENLAYER_PRIVATE_KEY=0x... node scripts/demo.mjs \
//     --slug <listing-slug> --order <order-id> --tx <payment-tx> \
//     --url https://host/file.zip [--sha <sha256> | --file ./file.zip] \
//     --claim "what looks wrong" [--no-finalize]
//   COURT_FROM_BLOCK=<n> COURT_ADDRESS=0x... GENLAYER_PRIVATE_KEY=0x... node scripts/demo.mjs --file-tx <txid>
//   COURT_FROM_BLOCK=<n> COURT_ADDRESS=0x... node scripts/demo.mjs --rule-tx <txid>     (read-only, no key)
//
// --file-tx resumes from a filing that is already on chain: it never sends file_case, and sends
// `rule` only if the court queue holds no successful ruling for that case. --rule-tx only reads.
// A typed case id is not accepted: the id is always derived from the chain queue.
//
// Environment (never committed, never printed):
//   COURT_ADDRESS            deployed SoukbaseDeliveryCourt
//   GENLAYER_PRIVATE_KEY     key of the account that pays the GenLayer fees
//   GENLAYER_NETWORK         bradbury (default) | studionet | localnet
//   GENLAYER_RPC             optional RPC override
//   COURT_FROM_BLOCK         block at or before the deploy's NewTransaction log; required on Bradbury
//   GENLAYER_READ_RPC        optional RPC that answers gen_call; used to cross-check the chain reading
//   COURT_EXPLORER_TX        optional tx link prefix, e.g. https://host/tx/ ; set only after a browser
//                            has shown the court address and a tx id there

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { createAccount, createClient } from "genlayer-js";
import { localnet, studionet, testnetBradbury } from "genlayer-js/chains";
import { fileAndRule, readRule, VERDICT_TEXT } from "../web/court.js";

const CHAINS = { bradbury: testnetBradbury, studionet, localnet };

export function parseCli(argv, env) {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      slug: { type: "string" }, order: { type: "string" }, tx: { type: "string" }, url: { type: "string" },
      sha: { type: "string" }, file: { type: "string" }, claim: { type: "string" },
      "no-finalize": { type: "boolean", default: false },
      "file-tx": { type: "string" }, "rule-tx": { type: "string" },
    },
  });
  const need = (k, val) => { if (!val) throw new Error(`missing --${k}`); return val; };
  const hex32 = (k, val) => { if (val !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(val)) throw new Error(`--${k} must be a transaction id (0x + 64 hex)`); return val; };
  const sha256 = v.sha ?? (v.file ? createHash("sha256").update(readFileSync(v.file)).digest("hex") : null);
  const network = env.GENLAYER_NETWORK ?? "bradbury";
  if (!CHAINS[network]) throw new Error(`GENLAYER_NETWORK must be one of ${Object.keys(CHAINS).join(", ")}`);
  const fileTx = hex32("file-tx", v["file-tx"]), ruleTx = hex32("rule-tx", v["rule-tx"]);
  const key = env.GENLAYER_PRIVATE_KEY;
  if (!ruleTx && (!key || !/^0x[0-9a-fA-F]{64}$/.test(key))) throw new Error("GENLAYER_PRIVATE_KEY must be set (0x + 64 hex)");
  if (!/^0x[0-9a-fA-F]{40}$/.test(env.COURT_ADDRESS ?? "")) throw new Error("COURT_ADDRESS must be set (0x + 40 hex)");
  const fromBlock = env.COURT_FROM_BLOCK;
  if (fromBlock !== undefined && !/^\d+$/.test(fromBlock)) throw new Error("COURT_FROM_BLOCK must be a block number");
  if ((fileTx || ruleTx) && fromBlock === undefined) throw new Error("--file-tx and --rule-tx need COURT_FROM_BLOCK (a block at or before the court deploy's NewTransaction log)");
  if (network === "bradbury" && fromBlock === undefined) throw new Error("COURT_FROM_BLOCK is required on bradbury");
  const common = { network, key, address: env.COURT_ADDRESS, rpc: env.GENLAYER_RPC, readRpc: env.GENLAYER_READ_RPC, fromBlock, explorerTx: env.COURT_EXPLORER_TX, waitFinalized: !v["no-finalize"] };
  if (ruleTx) return { ...common, ruleTx };
  if (fileTx) return { ...common, fileTx };
  return {
    ...common,
    filing: {
      slug: need("slug", v.slug), orderId: need("order", v.order), paymentTx: need("tx", v.tx),
      deliveryUrl: need("url", v.url), sha256: need("sha (or --file)", sha256),
      claim: need("claim", v.claim),
    },
  };
}

function printStep(s) {
  const t = new Date().toISOString().slice(11, 19);
  const extra = s.hash ? ` ${s.hash}` : s.caseId ? ` case ${s.caseId}` : s.feeValue ? ` fee ${s.feeValue} (${s.feeSource})` : "";
  console.log(`${t}  ${s.step}${s.functionName ? " (" + s.functionName + ")" : ""}${extra}${s.verdict ? " -> " + s.verdict + " " + s.code : ""}`);
}

async function main() {
  const cfg = parseCli(process.argv.slice(2), process.env);
  const chain = CHAINS[cfg.network];
  const account = cfg.key ? createAccount(cfg.key) : undefined;
  const client = createClient({ chain, ...(account ? { account } : {}), ...(cfg.rpc ? { endpoint: cfg.rpc } : {}) });
  console.log(`network ${cfg.network}, court ${cfg.address}${account ? ", filer " + account.address : ""}`);
  const txLine = (label, id) => console.log(label, cfg.explorerTx ? cfg.explorerTx + id : id);

  if (cfg.ruleTx) {
    const r = await readRule(client, { chain, address: cfg.address, ruleTx: cfg.ruleTx, fromBlock: cfg.fromBlock });
    txLine("file_case tx", r.fileTx); txLine("rule tx     ", cfg.ruleTx);
    console.log(`case ${r.caseId} (id derived from the chain queue), rule tx ${r.status}`);
    printVerdict(r.ruling, r.status === "FINALIZED");
    if (!r.bindingConfirmed) console.log("binding not confirmed by facts (the court stopped before fetching the file)");
    try {
      const l = await client.advanced.getTransactionLifecycle({ hash: cfg.ruleTx });
      console.log(`lifecycle: stored ${l.storedStatus}, projected ${l.projectedStatus}, resolution action ${l.resolutionAction}`);
    } catch (e) { console.log("lifecycle read failed:", String(e.message ?? e).slice(0, 200)); }
    return;
  }

  const readClient = cfg.readRpc ? createClient({ chain, endpoint: cfg.readRpc }) : undefined;
  const out = await fileAndRule(client, {
    account, address: cfg.address, chain, fromBlock: cfg.fromBlock, fileTx: cfg.fileTx, readClient,
    filing: cfg.filing, waitFinalized: cfg.waitFinalized,
  }, printStep);
  const c = out.final ?? out.provisional;
  printVerdict(c, Boolean(out.final));
  console.log(`case id ${out.caseId} (source: ${out.caseIdSource === "receipt" ? "receipt" : "derived-from-chain-queue"})`);
  if (!out.bindingConfirmed) console.log("binding not confirmed by facts (the court stopped before fetching the file)");
  if (out.storedCase) {
    console.log("model commentary (not agreed by validators)", JSON.stringify(out.storedCase.commentary_unverified));
    if (c.seller) try {
      const rec = await (readClient ?? client).readContract({ address: cfg.address, functionName: "seller_record", args: [c.seller], jsonSafeReturn: true });
      console.log("seller record", JSON.stringify(rec));
    } catch { /* optional */ }
  } else {
    console.log("no contract read available (no gen_call): commentary and seller record are not shown; the verdict above is the leader output read from the rule transaction");
  }
  txLine("file_case tx", out.fileHash); txLine("rule tx     ", out.ruleHash);
  console.log(`re-read later (read-only): COURT_FROM_BLOCK=${cfg.fromBlock ?? "<n>"} COURT_ADDRESS=${cfg.address} node scripts/demo.mjs --rule-tx ${out.ruleHash}`);
}

export function printVerdict(c, finalized) {
  console.log("\nVERDICT", c.verdict, "(" + c.code + ")", finalized ? "[finalized]" : "[decided, not yet finalized]");
  console.log(VERDICT_TEXT[c.verdict] ?? "");
  console.log("seller", c.seller || "seller not established");
  console.log("observed facts", JSON.stringify(c.facts));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error("error:", String(e.message ?? e).slice(0, 500)); process.exit(1); });
}
