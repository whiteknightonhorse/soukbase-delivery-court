#!/usr/bin/env node
// Full live proof on GenLayer Studio (studionet): deploy the court, then rule on the wrong and
// the correct demo file. Studio is gasless and has gen_call. The account is created here, in
// memory, and thrown away: no key is read from the environment, written to disk or printed.
//
//   node scripts/live-studionet.mjs [--base <https url of demo/fixtures/>] [--hosts "a,b"]
//
// Writes demo/live-runs.json (addresses, hashes, verdicts, explorer links) and prints it.

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createAccount, createClient, generatePrivateKey } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { fileAndRule, quoteFees } from "../web/court.js";

const ROOT = new URL("../", import.meta.url);
const { values: v } = parseArgs({ options: { base: { type: "string" }, hosts: { type: "string" } } });
const meta = JSON.parse(readFileSync(new URL("demo/fixtures/fixtures.json", ROOT), "utf8"));
const base = (v.base ?? "https://raw.githubusercontent.com/whiteknightonhorse/soukbase-delivery-court/6f5ebd2c003942beeb4c22ad28f46d2d3e473a94/demo/fixtures/").replace(/\/?$/, "/");
const hosts = v.hosts ?? "files.soukbase.com,raw.githubusercontent.com";
const explorer = (h) => `${studionet.blockExplorers.default.url}/tx/${h}`;
const say = (s) => console.log(`${new Date().toISOString().slice(11, 19)}  ${s.step ?? s}${s.functionName ? " (" + s.functionName + ")" : ""}${s.hash ? " " + s.hash : ""}${s.verdict ? " -> " + s.verdict + " " + s.code : ""}`);

const account = createAccount(generatePrivateKey()); // throwaway
const client = createClient({ chain: studionet, account });
console.log("network studionet, throwaway filer", account.address);

const code = readFileSync(new URL("contracts/soukbase_delivery_court.py", ROOT), "utf8");
const { fees } = await quoteFees(client, { account, address: undefined, functionName: "deploy", args: [] });
const deployHash = await client.deployContract({ code, args: [hosts], leaderOnly: false, ...(fees ? { fees } : {}) });
const dep = await client.waitForDecision({ hash: deployHash, retries: 100, interval: 3000 });
const address = dep.to_address ?? dep.data?.contract_address;
if (dep.txExecutionResultName !== "FINISHED_WITH_RETURN" || !address) throw new Error("deploy failed: " + dep.txExecutionResultName);
say({ step: "deployed", hash: deployHash });
console.log("court", address);

const runs = [];
for (const [label, expected, claim] of [
  ["wrong", "NOT_AS_LISTED", "This is a CSV tool, not a webhook verifier."],
  ["correct", "AS_LISTED", "Checking a delivery that should match the listing."],
]) {
  const f = meta.files[label];
  const out = await fileAndRule(client, {
    chain: studionet,
    account, address, waitFinalized: false,
    filing: { slug: meta.listing_slug, orderId: meta.order_id, paymentTx: meta.payment_tx,
              deliveryUrl: `${base}${label}/apibase-webhook-verifier.zip`, sha256: f.sha256, claim },
  }, say);
  const c = out.provisional;
  runs.push({
    file: label, expected, verdict: c.verdict, code: c.code, matches_expected: c.verdict === expected,
    case_id: out.caseId, file_case_tx: out.fileHash, rule_tx: out.ruleHash,
    file_case_explorer: explorer(out.fileHash), rule_explorer: explorer(out.ruleHash),
    facts: c.facts, commentary: out.storedCase?.commentary_unverified ?? null,
  });
}
const record = await client.readContract({ address, functionName: "seller_record", args: [runs[0].facts.seller_handle], jsonSafeReturn: true });
const result = { network: "studionet", court: address, trusted_hosts: hosts, deploy_tx: deployHash, deploy_explorer: explorer(deployHash),
  fixtures_base: base, filer: account.address, runs, seller_record: record };
writeFileSync(new URL("demo/live-runs.json", ROOT), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
if (!runs.every((r) => r.matches_expected)) process.exitCode = 2;
