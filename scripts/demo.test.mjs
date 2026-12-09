import { format } from "node:util";
import test from "node:test";
import assert from "node:assert/strict";
import { parseCli, printVerdict } from "./demo.mjs";
import { readFileSync } from "node:fs";
import { abi, simplifyTransactionReceipt } from "genlayer-js";
import { fileAndRule, decodeNdOut, caseIdFromQueue, assertRegistered, rulingFromChain, readRule, toPlain, numberFilings } from "../web/court.js";

const ENV = { COURT_ADDRESS: "0x" + "ab".repeat(20), GENLAYER_PRIVATE_KEY: "0x" + "11".repeat(32), COURT_FROM_BLOCK: "100" };
const ARGS = ["--slug", "s", "--order", "ord_12345678", "--tx", "0x" + "cd".repeat(32), "--url", "https://h.example.org/f.zip",
  "--sha", "e".repeat(64), "--claim", "wrong file"];

test("parseCli reads a full filing and defaults to bradbury", () => {
  const c = parseCli(ARGS, ENV);
  assert.equal(c.network, "bradbury");
  assert.equal(c.filing.sha256, "e".repeat(64));
  assert.equal(c.waitFinalized, true);
});

test("parseCli refuses missing key, address and fields", () => {
  assert.throws(() => parseCli(ARGS, { COURT_ADDRESS: ENV.COURT_ADDRESS }), /GENLAYER_PRIVATE_KEY/);
  assert.throws(() => parseCli(ARGS, { GENLAYER_PRIVATE_KEY: ENV.GENLAYER_PRIVATE_KEY }), /COURT_ADDRESS/);
  assert.throws(() => parseCli(ARGS.slice(2), ENV), /missing --slug/);
  assert.throws(() => parseCli(ARGS, { ...ENV, GENLAYER_NETWORK: "mainnet" }), /GENLAYER_NETWORK/);
});

const rx = (value) => ({ statusName: "ACCEPTED", txExecutionResultName: "FINISHED_WITH_RETURN",
  consensus_data: { leader_receipt: [{ result: { status: "return", payload: { readable: JSON.stringify(value) } } }] } });
const RULING = { case_id: "1", verdict: "NOT_AS_LISTED", code: "LLM_PURPOSE_MISMATCH", seller: "s", facts: { size_check: "within_tolerance" } };

const CHAIN = { name: "fake", consensusMainContract: { address: "0x" + "99".repeat(20), abi: [{ type: "event", name: "NewTransaction" }] } };
const REGISTERED = { data: "0x" + "0".repeat(63) + "1" };

function fakeClient({ gen_call }) {
  const calls = [];
  const client = {
    calls,
    call: async () => REGISTERED,
    estimateTransactionFeesForWrite: async (a) => { if (!gen_call) throw new Error("-32601 gen_call"); calls.push(["sim-quote", a.functionName]); return { distribution: {}, feeValue: 7n }; },
    estimateTransactionFees: async () => { calls.push(["default-quote"]); return { distribution: {}, feeValue: 3n }; },
    writeContract: async (a) => { calls.push(["write", a.functionName, a.fees?.feeValue]); return "0x" + a.functionName.length.toString(16).padStart(64, "0"); },
    waitForDecision: async ({ hash }) => (calls.filter((c) => c[0] === "write").length === 1 ? rx("1") : rx(JSON.stringify(RULING))),
    waitForFinalization: async () => { calls.push(["finalized"]); return rx(JSON.stringify(RULING)); },
    readContract: async (a) => {
      if (!gen_call) throw new Error("-32601 gen_call does not exist");
      return a.functionName === "get_case" ? { commentary_unverified: { reasons: ["r"] } } : "";
    },
  };
  return client;
}
const run = (client, extra = {}) => { const steps = []; return fileAndRule(client, { account: {}, address: ENV.COURT_ADDRESS, filing: parseCli(ARGS, ENV).filing, chain: CHAIN, ...extra }, (s) => steps.push(s)).then((out) => ({ out, steps })); };

test("with gen_call: simulated fees, receipt verdict, stored case read", async () => {
  const c = fakeClient({ gen_call: true });
  const { out, steps } = await run(c);
  assert.equal(out.caseId, "1");
  assert.equal(out.final.verdict, "NOT_AS_LISTED");
  assert.deepEqual(c.calls.filter((x) => x[0] === "write").map((x) => [x[1], x[2]]), [["file_case", 7n], ["rule", 7n]]);
  assert.deepEqual(out.storedCase, { commentary_unverified: { reasons: ["r"] } });
  assert.ok(steps.some((s) => s.step === "read-case"));
});

test("without gen_call: default fee estimate, case id and verdict from receipts, reads reported unavailable", async () => {
  const c = fakeClient({ gen_call: false });
  const { out, steps } = await run(c);
  assert.equal(out.caseId, "1");
  assert.equal(out.provisional.code, "LLM_PURPOSE_MISMATCH");
  assert.equal(out.final.verdict, "NOT_AS_LISTED");
  assert.equal(out.storedCase, null);
  assert.deepEqual(c.calls.filter((x) => x[0] === "write").map((x) => [x[1], x[2]]), [["file_case", 3n], ["rule", 3n]]);
  assert.ok(steps.some((s) => s.step === "fees" && s.feeSource === "network-default"));
  assert.ok(steps.some((s) => s.step === "read-unavailable"));
});

test("when no fee estimate works at all the write is sent without fees", async () => {
  const c = fakeClient({ gen_call: false });
  c.estimateTransactionFees = async () => { throw new Error("no"); };
  const { steps } = await run(c, { waitFinalized: false });
  assert.deepEqual(c.calls.filter((x) => x[0] === "write").map((x) => x[2]), [undefined, undefined]);
  assert.ok(steps.some((s) => s.feeSource === "sdk-default"));
});

test("a receipt without a case id is an error, not a guess", async () => {
  const c = fakeClient({ gen_call: true });
  c.waitForDecision = async () => ({ txExecutionResultName: "FINISHED_WITH_RETURN" });
  await assert.rejects(run(c), /no return value and COURT_FROM_BLOCK is not set/);
});

test("a transaction that does not finish with a return is an error", async () => {
  const c = fakeClient({ gen_call: true });
  c.waitForDecision = async () => ({ statusName: "ACCEPTED", txExecutionResultName: "FINISHED_WITH_ERROR" });
  await assert.rejects(run(c), /did not finish/);
});

// ---------- T-SDC-01: one SDK version, preflight, chain reading ----------

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
test("the browser import map names the same genlayer-js version as package.json", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const versions = [...html.matchAll(/genlayer-js@([0-9.]+)/g)].map((m) => m[1]);
  assert.ok(versions.length >= 3);
  for (const v of versions) assert.equal(v, pkg.dependencies["genlayer-js"]);
});

test("the dead RPC name does not appear in the repo sources", () => {
  for (const f of ["../README.md", "../web/index.html", "../web/court.js", "./demo.mjs"]) {
    assert.ok(!readFileSync(new URL(f, import.meta.url), "utf8").includes("rpc-bradbury" + ".genlayer.com"), f);
  }
});

test("preflight: an unregistered court stops the run before any write", async () => {
  const c = fakeClient({ gen_call: true });
  c.call = async () => ({ data: "0x" + "0".repeat(64) });
  await assert.rejects(run(c), /court is not registered on the consensus contract this SDK uses/);
  assert.equal(c.calls.filter((x) => x[0] === "write").length, 0);
});

test("assertRegistered sends isGhostContract(court) to the consensus address", async () => {
  let sent;
  await assertRegistered({ call: async (a) => { sent = a; return REGISTERED; } }, CHAIN, ENV.COURT_ADDRESS);
  assert.equal(sent.to, CHAIN.consensusMainContract.address);
  assert.equal(sent.data, "0xaa923c02" + "0".repeat(24) + "ab".repeat(20));
});

const hexOf = (u8) => "0x" + [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
const EMPTY = "0x0e076e645f6f75747305"; // measured: the deploy's eqBlocksOutputs on Bradbury, 2026-12-08
const REC = { verdict: "NOT_AS_LISTED", code: "LLM_PURPOSE_MISMATCH", facts: { artifact_sha256: "e".repeat(64) }, commentary: { reasons: ["r"] } };
const ndOut = (rec, first = 0) => { const body = abi.calldata.encode(rec); const o = new Uint8Array(body.length + 1); o[0] = first; o.set(body, 1); return o; };
const eqOut = (rec, first) => hexOf(abi.calldata.encode({ nd_outs: [ndOut(rec, first)] }));

test("decoder: the measured empty value is a 'no nondet output' error", () => {
  assert.throws(() => decodeNdOut(EMPTY), /no nondet output/);
});
test("decoder: a value built with the SDK encoder round-trips", () => {
  assert.deepEqual(decodeNdOut(eqOut(REC)), REC);
});
test("decoder: a first byte other than 00 is an error", () => {
  assert.throws(() => decodeNdOut(eqOut(REC, 1)), /return byte 00/);
});

const COURT = ENV.COURT_ADDRESS;
const mk = (id, method, args, o = {}) => ({
  txId: id, recipient: COURT, statusName: "ACCEPTED", resultName: "AGREE", txExecutionResultName: "FINISHED_WITH_RETURN",
  txDataDecoded: { type: "call", callData: abi.calldata.decode(abi.calldata.encode({ "": method, args })) }, ...o,
});
const fileArgs = ["s", "o", "u", "e".repeat(64), "p", "c"];
const F = (id, o) => mk(id, "file_case", fileArgs, o);
const DEPLOY = { txId: "d", recipient: COURT, statusName: "FINALIZED", txExecutionResultName: "FINISHED_WITH_RETURN", txDataDecoded: { type: "deploy" } };

test("queue: only ours gives 1", () => assert.equal(caseIdFromQueue([DEPLOY, F("a")], F("a"), COURT), "1"));
test("queue: a foreign successful filing before ours gives 2", () => assert.equal(caseIdFromQueue([DEPLOY, F("x"), F("a")], F("a"), COURT), "2"));
test("queue: a failed filing before ours gives 1", () =>
  assert.equal(caseIdFromQueue([DEPLOY, F("x", { txExecutionResultName: "FINISHED_WITH_ERROR" }), F("a")], F("a"), COURT), "1"));
test("queue: an undecided earlier tx is an error", () =>
  assert.throws(() => caseIdFromQueue([DEPLOY, F("x", { statusName: "PROPOSING" }), F("a")], F("a"), COURT), /queue not settled/));
test("queue: ours FINISHED_WITH_ERROR is an error", () => {
  const ours = F("a", { txExecutionResultName: "FINISHED_WITH_ERROR" });
  assert.throws(() => caseIdFromQueue([DEPLOY, ours], ours, COURT), /not a successful filing/);
});

const RULE = (o) => mk("r1", "rule", ["1"], { eqBlocksOutputs: eqOut(REC), ...o });
test("rulingFromChain checks the tx and the file binding", () => {
  assert.deepEqual(rulingFromChain(RULE(), { court: COURT, caseId: "1", fileSha: "e".repeat(64) }), { ruling: { case_id: "1", ...REC, seller: "" }, bindingConfirmed: true });
  assert.throws(() => rulingFromChain(RULE(), { court: COURT, caseId: "1", fileSha: "f".repeat(64) }), /facts name file/);
  assert.throws(() => rulingFromChain(RULE(), { court: COURT, caseId: "2", fileSha: "e".repeat(64) }), /not rule\(2\)/);
  assert.throws(() => rulingFromChain(RULE({ statusName: "PROPOSING" }), { court: COURT, caseId: "1", fileSha: "e".repeat(64) }), /not ACCEPTED/);
  const nul = { ...REC, facts: { artifact_sha256: null } };
  assert.equal(rulingFromChain(RULE({ eqBlocksOutputs: eqOut(nul) }), { court: COURT, caseId: "1", fileSha: "e".repeat(64) }).bindingConfirmed, false);
});

// A Bradbury-shaped fake: receipts have no return value; the queue and the rule tx carry the truth.
function chainClient({ queue, ruleTx }) {
  const c = fakeClient({ gen_call: false });
  const byId = { ...Object.fromEntries(queue.map((t) => [t.txId, t])), [ruleTx.txId]: ruleTx };
  c.waitForDecision = async ({ hash }) => byId[hash] ?? F("0x" + "00".repeat(32));
  c.writeContract = async (a) => { c.calls.push(["write", a.functionName]); return a.functionName === "file_case" ? "ours" : "r1"; };
  c.getBlockNumber = async () => 25000n;
  c.getLogs = async ({ fromBlock, toBlock }) => { c.calls.push(["logs", fromBlock, toBlock]); return fromBlock === 100n ? queue.map((t) => ({ args: { txId: t.txId } })) : []; };
  c.getTransaction = async ({ hash }) => byId[hash];
  c.waitForFinalization = async () => ruleTx;
  return c;
}

test("Bradbury shape: case id from the queue, verdict from the rule tx, no read needed", async () => {
  const queue = [DEPLOY, F("x"), F("ours")];
  const c = chainClient({ queue, ruleTx: mk("r1", "rule", ["2"], { eqBlocksOutputs: eqOut(REC) }) });
  const { out } = await run(c, { fromBlock: "100" });
  assert.equal(out.caseId, "2");
  assert.equal(out.caseIdSource, "derived-from-chain-queue");
  assert.equal(out.final.verdict, "NOT_AS_LISTED");
  assert.deepEqual(c.calls.filter((x) => x[0] === "logs").map((x) => [x[1], x[2]]), [[100n, 10099n], [10100n, 20099n], [20100n, 25000n]]);
});

test("--file-tx with an existing ruling sends no write", async () => {
  const queue = [DEPLOY, F("ours"), mk("r1", "rule", ["1"], { eqBlocksOutputs: eqOut(REC) })];
  const c = chainClient({ queue, ruleTx: queue[2] });
  const { out } = await run(c, { fromBlock: "100", fileTx: "ours", filing: undefined, waitFinalized: false });
  assert.equal(c.calls.filter((x) => x[0] === "write").length, 0);
  assert.equal(out.caseId, "1");
  assert.equal(out.provisional.code, "LLM_PURPOSE_MISMATCH");
});

test("--file-tx without a ruling sends exactly one write, rule", async () => {
  const queue = [DEPLOY, F("ours")];
  const c = chainClient({ queue, ruleTx: mk("r1", "rule", ["1"], { eqBlocksOutputs: eqOut(REC) }) });
  await run(c, { fromBlock: "100", fileTx: "ours", filing: undefined, waitFinalized: false });
  assert.deepEqual(c.calls.filter((x) => x[0] === "write"), [["write", "rule"]]);
});

test("a failure after a sent write prints the tx id and the resume command", async () => {
  const c = chainClient({ queue: [DEPLOY, F("ours")], ruleTx: mk("r1", "rule", ["1"], { eqBlocksOutputs: EMPTY }) });
  await assert.rejects(run(c, { fromBlock: "100", waitFinalized: false }), /rule tx r1.*--file-tx ours/s);
});

test("a read cross-check that disagrees is a named error", async () => {
  const c = chainClient({ queue: [DEPLOY, F("ours")], ruleTx: mk("r1", "rule", ["1"], { eqBlocksOutputs: eqOut(REC) }) });
  const readClient = { readContract: async () => ({ verdict: "AS_LISTED", code: "LLM_AS_LISTED" }) };
  await assert.rejects(run(c, { fromBlock: "100", waitFinalized: false, readClient }), /read cross-check failed/);
});

test("readRule reads a ruling with no key and no write", async () => {
  const ruleTx = mk("r1", "rule", ["1"], { eqBlocksOutputs: eqOut(REC), statusName: "FINALIZED" });
  const c = chainClient({ queue: [DEPLOY, F("ours")], ruleTx });
  const r = await readRule(c, { chain: CHAIN, address: COURT, ruleTx: "r1", fromBlock: "100" });
  assert.equal(r.ruling.verdict, "NOT_AS_LISTED");
  assert.equal(r.fileTx, "ours");
  assert.equal(c.calls.filter((x) => x[0] === "write").length, 0);
});

test("parseCli: --file-tx / --rule-tx need COURT_FROM_BLOCK; bradbury needs it; a case id flag does not exist", () => {
  const { COURT_FROM_BLOCK, ...noBlock } = ENV;
  assert.throws(() => parseCli(["--file-tx", "0x" + "ab".repeat(32)], { ...noBlock, GENLAYER_NETWORK: "studionet" }), /COURT_FROM_BLOCK/);
  assert.throws(() => parseCli(ARGS, noBlock), /COURT_FROM_BLOCK is required on bradbury/);
  assert.equal(parseCli(["--rule-tx", "0x" + "ab".repeat(32)], { COURT_ADDRESS: ENV.COURT_ADDRESS, COURT_FROM_BLOCK: "5" }).ruleTx, "0x" + "ab".repeat(32));
  assert.throws(() => parseCli([...ARGS, "--case", "1"], ENV));
});

// ---------- T-SDC-02: real wait shape, seller, integers, measured data ----------

// Fake waits return what the SDK returns by default: the simplified receipt (status_name, no calldata).
function realShapeClient(queue, ruleTx) {
  const c = chainClient({ queue, ruleTx });
  const byId = { ...Object.fromEntries(queue.map((t) => [t.txId, t])), [ruleTx.txId]: ruleTx };
  c.waitForDecision = async ({ hash }) => simplifyTransactionReceipt(byId[hash] ?? F("0x" + "00".repeat(32)));
  c.waitForFinalization = async ({ hash }) => simplifyTransactionReceipt(byId[hash]);
  return c;
}
const realQueue = () => [DEPLOY, F("ours"), mk("r1", "rule", ["1"], { eqBlocksOutputs: eqOut(REC) })];

test("real wait shape: run mode returns the verdict from a re-read, not from the simplified receipt", async () => {
  const q = realQueue();
  const { out } = await run(realShapeClient(q.slice(0, 2), q[2]), { fromBlock: "100", waitFinalized: false });
  assert.equal(out.provisional.verdict, "NOT_AS_LISTED");
  assert.equal(out.provisional.seller, "");
});

test("real wait shape: the finalization branch re-reads too", async () => {
  const q = realQueue();
  const { out } = await run(realShapeClient(q.slice(0, 2), q[2]), { fromBlock: "100", waitFinalized: true });
  assert.equal(out.final.code, "LLM_PURPOSE_MISMATCH");
});

test("seller: ruling.seller is facts.seller_handle, empty when the handle is null", () => {
  const args = { court: COURT, caseId: "1", fileSha: "e".repeat(64) };
  const withHandle = { ...REC, facts: { artifact_sha256: "e".repeat(64), seller_handle: "acme" } };
  assert.equal(rulingFromChain(RULE({ eqBlocksOutputs: eqOut(withHandle) }), args).ruling.seller, "acme");
  const nul = { ...REC, facts: { artifact_sha256: "e".repeat(64), seller_handle: null } };
  const r = rulingFromChain(RULE({ eqBlocksOutputs: eqOut(nul) }), args).ruling;
  assert.equal(r.seller, "");
  assert.equal(r.case_id, "1");
});

test("integers: calldata BigInts become numbers, or a string above 2^53", () => {
  const facts = new Map([["http_status", 200n], ["bytes_served", 30255n], ["listed", 29111n], ["huge", 2n ** 60n]]); // calldata decodes to Maps
  const o = JSON.parse(JSON.stringify(toPlain(facts)));
  assert.deepEqual(o, { http_status: 200, bytes_served: 30255, listed: 29111, huge: (2n ** 60n).toString() });
  assert.equal(typeof o.http_status, "number");
});

const revive = (x) => {
  if (Array.isArray(x)) return x.map(revive);
  if (x && typeof x === "object") {
    if ("$bigint" in x) return BigInt(x.$bigint);
    if ("$map" in x) return new Map(x.$map.map(([k, v]) => [revive(k), revive(v)]));
    if ("$bytes" in x) return Uint8Array.from(Buffer.from(x.$bytes, "hex"));
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, revive(v)]));
  }
  return x;
};
const DUMP = revive(JSON.parse(readFileSync(new URL("../demo/evidence/dump-five-txs-20261209T1348Z.json", import.meta.url), "utf8")));
const FIX = JSON.parse(readFileSync(new URL("../demo/fixtures/fixtures.json", import.meta.url), "utf8"));
const T = (k) => DUMP.txs[k].tx;
const realQ = ["deploy", "file_case_1", "rule_1", "file_case_2", "rule_2"].map(T);

test("measured data: the queue numbers the two filings 1 and 2", () => {
  assert.deepEqual(numberFilings(realQ, DUMP.court).map((f) => [f.id, f.tx.txId]), [["1", T("file_case_1").txId], ["2", T("file_case_2").txId]]);
});

const sha = { 1: FIX.files.wrong.sha256, 2: FIX.files.correct.sha256 };
const readReal = (n) => rulingFromChain(T("rule_" + n), { court: DUMP.court, caseId: String(n), fileSha: sha[n] });

test("measured data: rule 1 is NOT_AS_LISTED / LLM_CATEGORY_MISMATCH, rule 2 AS_LISTED / LLM_AS_LISTED, bound to the fixture shas", () => {
  const [a, b] = [readReal(1), readReal(2)];
  assert.deepEqual([a.ruling.verdict, a.ruling.code], ["NOT_AS_LISTED", "LLM_CATEGORY_MISMATCH"]);
  assert.deepEqual([b.ruling.verdict, b.ruling.code], ["AS_LISTED", "LLM_AS_LISTED"]);
  assert.equal(a.ruling.facts.artifact_sha256, FIX.files.wrong.sha256);
  assert.equal(b.ruling.facts.artifact_sha256, FIX.files.correct.sha256);
  assert.ok(a.bindingConfirmed && b.bindingConfirmed);
  for (const r of [a, b]) assert.doesNotThrow(() => JSON.stringify(r.ruling.facts)); // calldata integers arrive as BigInt
});

test("printed output: both real rulings print without 'undefined' and without throwing", () => {
  const lines = [];
  const log = console.log; console.log = (...a) => lines.push(format(...a));
  try { for (const n of [1, 2]) printVerdict(readReal(n).ruling, false); } finally { console.log = log; }
  const text = lines.join("\n");
  assert.ok(!text.includes("undefined"), text);
  assert.match(text, /VERDICT NOT_AS_LISTED/);
  assert.match(text, /VERDICT AS_LISTED/);
});
