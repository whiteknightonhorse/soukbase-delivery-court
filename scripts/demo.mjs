#!/usr/bin/env node
// File a Delivery Court case for a Soukbase purchase and follow it to the verdict.
//
//   COURT_ADDRESS=0x... GENLAYER_PRIVATE_KEY=0x... node scripts/demo.mjs \
//     --slug <listing-slug> --order <order-id> --tx <payment-tx> \
//     --url https://host/file.zip [--sha <sha256> | --file ./file.zip] \
//     --claim "what looks wrong" [--no-finalize]
//
// Environment (never committed, never printed):
//   COURT_ADDRESS            deployed SoukbaseDeliveryCourt
//   GENLAYER_PRIVATE_KEY     key of the account that pays the GenLayer fees
//   GENLAYER_NETWORK         bradbury (default) | studionet | localnet
//   GENLAYER_RPC             optional RPC override

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { createAccount, createClient } from "genlayer-js";
import { localnet, studionet, testnetBradbury } from "genlayer-js/chains";
import { fileAndRule, VERDICT_TEXT } from "../web/court.js";

const CHAINS = { bradbury: testnetBradbury, studionet, localnet };

export function parseCli(argv, env) {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      slug: { type: "string" }, order: { type: "string" }, tx: { type: "string" }, url: { type: "string" },
      sha: { type: "string" }, file: { type: "string" }, claim: { type: "string" },
      "no-finalize": { type: "boolean", default: false },
    },
  });
  const need = (k, val) => { if (!val) throw new Error(`missing --${k}`); return val; };
  const sha256 = v.sha ?? (v.file ? createHash("sha256").update(readFileSync(v.file)).digest("hex") : null);
  const network = env.GENLAYER_NETWORK ?? "bradbury";
  if (!CHAINS[network]) throw new Error(`GENLAYER_NETWORK must be one of ${Object.keys(CHAINS).join(", ")}`);
  const key = env.GENLAYER_PRIVATE_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("GENLAYER_PRIVATE_KEY must be set (0x + 64 hex)");
  if (!/^0x[0-9a-fA-F]{40}$/.test(env.COURT_ADDRESS ?? "")) throw new Error("COURT_ADDRESS must be set (0x + 40 hex)");
  return {
    network, key, address: env.COURT_ADDRESS, rpc: env.GENLAYER_RPC, waitFinalized: !v["no-finalize"],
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
  const account = createAccount(cfg.key);
  const client = createClient({ chain, account, ...(cfg.rpc ? { endpoint: cfg.rpc } : {}) });
  console.log(`network ${cfg.network}, court ${cfg.address}, filer ${account.address}`);

  const out = await fileAndRule(client, { account, address: cfg.address, filing: cfg.filing, waitFinalized: cfg.waitFinalized }, printStep);
  const c = out.final ?? out.provisional;
  console.log("\nVERDICT", c.verdict, "(" + c.code + ")", out.final ? "[finalized]" : "[decided, not yet finalized]");
  console.log(VERDICT_TEXT[c.verdict] ?? "");
  console.log("seller", c.seller);
  console.log("observed facts", JSON.stringify(c.facts));
  if (out.storedCase) {
    console.log("model commentary (not agreed by validators)", JSON.stringify(out.storedCase.commentary_unverified));
    try {
      const rec = await client.readContract({ address: cfg.address, functionName: "seller_record", args: [c.seller], jsonSafeReturn: true });
      console.log("seller record", JSON.stringify(rec));
    } catch { /* optional */ }
  } else {
    console.log("this RPC cannot read contract state (no gen_call): commentary and seller record are not shown; the verdict above is from the transaction receipt");
  }
  const ex = chain.blockExplorers?.default?.url;
  if (ex) {
    console.log("file_case tx", `${ex}/tx/${out.fileHash}`);
    console.log("rule tx     ", `${ex}/tx/${out.ruleHash}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error("error:", String(e.message ?? e).slice(0, 500)); process.exit(1); });
}
