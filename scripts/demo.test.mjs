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

test("fileAndRule follows both transactions and reads the verdict", async () => {
  const calls = [];
  const client = {
    estimateTransactionFeesForWrite: async (a) => { calls.push(["quote", a.functionName]); return { distribution: {}, feeValue: 7n }; },
    writeContract: async (a) => { calls.push(["write", a.functionName, a.fees.feeValue]); return "0x" + a.functionName.length.toString(16).padStart(64, "0"); },
    waitForDecision: async () => ({ statusName: "ACCEPTED", txExecutionResultName: "FINISHED_WITH_RETURN" }),
    waitForFinalization: async () => { calls.push(["finalized"]); return {}; },
    readContract: async (a) => {
      if (a.functionName === "case_id_for_order") return "1";
      return { verdict: "NOT_AS_LISTED", code: "LLM_PURPOSE_MISMATCH" };
    },
  };
  const steps = [];
  const out = await fileAndRule(client, { account: {}, address: ENV.COURT_ADDRESS, filing: parseCli(ARGS, ENV).filing }, (s) => steps.push(s.step));
  assert.equal(out.final.verdict, "NOT_AS_LISTED");
  assert.deepEqual(calls.filter((c) => c[0] === "write").map((c) => c[1]), ["file_case", "rule"]);
  assert.ok(calls.every((c) => c[0] !== "write" || c[2] === 7n), "every write carries the quoted fee");
  assert.deepEqual(steps.filter((s) => ["case-filed", "provisional-verdict", "finalized"].includes(s)), ["case-filed", "provisional-verdict", "finalized"]);
});

test("a transaction that does not finish with a return is an error", async () => {
  const client = {
    estimateTransactionFeesForWrite: async () => ({ distribution: {}, feeValue: 1n }),
    writeContract: async () => "0x" + "0".repeat(64),
    waitForDecision: async () => ({ statusName: "ACCEPTED", txExecutionResultName: "FINISHED_WITH_ERROR" }),
  };
  await assert.rejects(fileAndRule(client, { account: {}, address: ENV.COURT_ADDRESS, filing: parseCli(ARGS, ENV).filing }), /did not finish/);
});
