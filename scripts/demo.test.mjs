import test from "node:test";
import assert from "node:assert/strict";
import { parseCli } from "./demo.mjs";
import { fileAndRule } from "../web/court.js";

const ENV = { COURT_ADDRESS: "0x" + "ab".repeat(20), GENLAYER_PRIVATE_KEY: "0x" + "11".repeat(32) };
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

function fakeClient({ gen_call }) {
  const calls = [];
  const client = {
    calls,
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
const run = (client, extra = {}) => { const steps = []; return fileAndRule(client, { account: {}, address: ENV.COURT_ADDRESS, filing: parseCli(ARGS, ENV).filing, ...extra }, (s) => steps.push(s)).then((out) => ({ out, steps })); };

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
  await assert.rejects(run(c), /no case id/);
});

test("a transaction that does not finish with a return is an error", async () => {
  const c = fakeClient({ gen_call: true });
  c.waitForDecision = async () => ({ statusName: "ACCEPTED", txExecutionResultName: "FINISHED_WITH_ERROR" });
  await assert.rejects(run(c), /did not finish/);
});
