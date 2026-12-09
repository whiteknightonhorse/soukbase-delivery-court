// Shared by scripts/demo.mjs (Node) and web/index.html (browser): one place that knows how to
// file a case, ask for the ruling, and follow both transactions to the end.
// The caller creates the genlayer-js client; this file only uses the client it is given.
//
// Some RPCs (GenLayer Bradbury at the time of writing) have no gen_call, so readContract and
// fee simulation fail there. Nothing below depends on a contract read. Where the receipt has a
// return value (Studio) it is used. Where it has none (Bradbury) the verdict is decoded from the
// rule transaction's eqBlocksOutputs and the case id is derived from the court's NewTransaction
// log queue, both by plain eth_call / eth_getLogs. A contract read (GENLAYER_READ_RPC) is only an
// optional cross-check, and its failure is reported, not hidden.

import { abi } from "genlayer-js";

export const VERDICT_TEXT = {
  AS_LISTED: "The file matches the listing.",
  NOT_AS_LISTED: "The file does not match the listing.",
  UNDETERMINED: "The court could not decide (see the code).",
  INVALID_EVIDENCE: "The filing does not match the facts (see the code).",
};

/**
 * Fees for one write. Tries the simulation-based quote, then the network's default estimate
 * (no simulation, the same thing the genlayer CLI sends), then gives up and lets the SDK use
 * its own default. Returns { fees | undefined, source }.
 */
export async function quoteFees(client, { account, address, functionName, args }) {
  const pick = (q) => ({ distribution: q.distribution, messageAllocations: q.messageAllocations, feeValue: q.feeValue });
  try {
    return { fees: pick(await client.estimateTransactionFeesForWrite({ account, address, functionName, args })), source: "simulation" };
  } catch { /* no gen_call on this RPC */ }
  try {
    return { fees: pick(await client.estimateTransactionFees()), source: "network-default" };
  } catch { /* fall through */ }
  return { fees: undefined, source: "sdk-default" };
}

/** The value a write method returned, read from the receipt. undefined when absent. */
export function returnValue(tx) {
  const lr = tx?.consensus_data?.leader_receipt;
  const result = (Array.isArray(lr) ? lr[0] : lr)?.result;
  const readable = result?.status === "return" ? result.payload?.readable : undefined;
  if (typeof readable !== "string") return undefined;
  try { return JSON.parse(readable); } catch { return undefined; }
}

const DECIDED = new Set(["ACCEPTED", "FINALIZED", "UNDETERMINED", "CANCELED", "VALIDATORS_TIMEOUT", "LEADER_TIMEOUT"]);
const GOOD = new Set(["ACCEPTED", "FINALIZED"]);
const IS_GHOST = "0xaa923c02"; // selector of isGhostContract(address)
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const mget = (m, k) => (m instanceof Map ? m.get(k) : m?.[k]);

/** Calldata Maps and nested values as plain objects. */
export function toPlain(v) {
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [k, toPlain(x)]));
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  return Array.isArray(v) ? v.map(toPlain) : v;
}

/** { method, args } of a decoded call transaction, or null (deploys, unreadable data). */
export function callOf(tx) {
  const d = tx?.txDataDecoded;
  if (d?.type !== "call" || !d.callData) return null;
  return { method: mget(d.callData, ""), args: mget(d.callData, "args") ?? [] };
}

/** Throws unless the consensus contract this SDK addresses knows `address` as a GenVM contract. */
export async function assertRegistered(client, chain, address) {
  const main = chain?.consensusMainContract?.address;
  if (!main) throw new Error("court preflight: this chain has no consensus contract address in the SDK");
  const r = await client.call({ to: main, data: IS_GHOST + address.toLowerCase().replace(/^0x/, "").padStart(64, "0") });
  if (!/[1-9a-f]/i.test((r?.data ?? "0x").slice(2))) {
    throw new Error(`court is not registered on the consensus contract this SDK uses (court ${address}, consensus ${main}, ${chain.name ?? "chain"}). Check the SDK version and COURT_ADDRESS.`);
  }
}

/** The leader's output (verdict record) from a tx's eqBlocksOutputs: { nd_outs: [0x00 + calldata] }. */
export function decodeNdOut(hex) {
  const bytes = Uint8Array.from((String(hex ?? "").replace(/^0x/, "").match(/../g) ?? []).map((h) => parseInt(h, 16)));
  let outs;
  try { outs = mget(abi.calldata.decode(bytes), "nd_outs"); } catch (e) { throw new Error(`eqBlocksOutputs is not readable calldata (${e.message})`); }
  if (!Array.isArray(outs) || outs.length === 0) throw new Error("no nondet output in eqBlocksOutputs (the leader returned nothing to read)");
  if (outs.length !== 1) throw new Error(`expected exactly one nondet output, found ${outs.length}`);
  if (outs[0][0] !== 0) throw new Error(`nondet output does not start with the return byte 00 (first byte ${outs[0][0]})`);
  return toPlain(abi.calldata.decode(outs[0].slice(1)));
}

/**
 * The verdict record of a `rule` tx, read from the chain. Checks status, result, recipient and that
 * the call was rule(caseId). Returns { ruling, bindingConfirmed }; bindingConfirmed is false when
 * the court stopped before fetching the file (facts.artifact_sha256 is null).
 */
export function rulingFromChain(tx, { court, caseId, fileSha }) {
  if (!GOOD.has(tx?.statusName)) throw new Error(`rule tx is ${tx?.statusName}, not ACCEPTED or FINALIZED`);
  if (!["AGREE", "MAJORITY_AGREE"].includes(tx.resultName)) throw new Error(`rule tx result is ${tx.resultName}, not AGREE or MAJORITY_AGREE`);
  if (tx.txExecutionResultName !== "FINISHED_WITH_RETURN") throw new Error(`rule tx did not finish with a return (${tx.txExecutionResultName})`);
  if (!same(tx.recipient, court)) throw new Error(`rule tx recipient ${tx.recipient} is not the court ${court}`);
  const call = callOf(tx);
  if (call?.method !== "rule" || String(call.args[0]) !== String(caseId)) throw new Error(`tx is not rule(${caseId})`);
  const out = decodeNdOut(tx.eqBlocksOutputs);
  const ruling = { case_id: String(caseId), ...out, seller: out.facts?.seller_handle || "" };
  const bound = ruling.facts?.artifact_sha256;
  if (bound != null && !same(bound, fileSha)) throw new Error(`the ruling's facts name file ${bound}, the filing named ${fileSha}`);
  return { ruling, bindingConfirmed: bound != null };
}

/** Successful file_case txs of a court queue, numbered from 1 in queue order: [{ id, tx, sha }]. */
export function numberFilings(txs, court, stopTxId) {
  const out = [];
  for (const tx of txs) {
    if (!DECIDED.has(tx.statusName)) {
      if (stopTxId) throw new Error(`queue not settled: ${tx.txId} (${tx.statusName}) is before the filing and not decided yet; retry later`);
      break;
    }
    const call = callOf(tx);
    if (call?.method === "file_case" && GOOD.has(tx.statusName) && tx.txExecutionResultName === "FINISHED_WITH_RETURN" && same(tx.recipient, court)) {
      out.push({ id: String(out.length + 1), tx, sha: call.args[3] });
    }
    if (stopTxId && same(tx.txId, stopTxId)) break;
  }
  return out;
}

/** The case id of `fileTx`: how many successful filings precede it in the queue, plus one. */
export function caseIdFromQueue(txs, fileTx, court = fileTx.recipient) {
  const hit = numberFilings(txs, court, fileTx.txId).find((f) => same(f.tx.txId, fileTx.txId));
  if (!hit) throw new Error(`file_case ${fileTx.txId} is not a successful filing in the court queue (status ${fileTx.statusName}, result ${fileTx.txExecutionResultName})`);
  return hit.id;
}

/** Every tx sent to `court`, in log order, from `fromBlock` to latest (10 000-block chunks). */
export async function listCourtTxs(client, chain, court, fromBlock) {
  const main = chain.consensusMainContract;
  const event = main.abi.find((x) => x.type === "event" && x.name === "NewTransaction");
  const latest = await client.getBlockNumber();
  const ids = [];
  for (let from = BigInt(fromBlock); from <= latest; from += 10000n) {
    const to = from + 9999n < latest ? from + 9999n : latest;
    const logs = await client.getLogs({ address: main.address, event, args: { recipient: court }, fromBlock: from, toBlock: to });
    ids.push(...logs.map((l) => l.args.txId));
  }
  const txs = [];
  for (const hash of ids) txs.push(await client.getTransaction({ hash }));
  return txs;
}

/** One write call, followed to a decided state. Calls onStep({step, ...}) at each stage. */
export async function send(client, { account, address, functionName, args }, onStep = () => {}) {
  onStep({ step: "estimating-fees", functionName });
  const { fees, source } = await quoteFees(client, { account, address, functionName, args });
  onStep({ step: "fees", functionName, feeSource: source, feeValue: fees ? fees.feeValue.toString() : "sdk default" });
  onStep({ step: "signing", functionName });
  const hash = await client.writeContract({ account, address, functionName, args, value: 0n, ...(fees ? { fees } : {}) });
  onStep({ step: "submitted", functionName, hash });
  const decided = await client.waitForDecision({ hash, retries: 200, interval: 3000 }); // LLM rulings can take minutes
  const ok = decided.txExecutionResultName === "FINISHED_WITH_RETURN";
  onStep({ step: "decided", functionName, hash, ok, status: decided.statusName ?? decided.status_name, result: decided.txExecutionResultName });
  if (!ok) throw new Error(`${functionName} did not finish: ${decided.txExecutionResultName ?? "unknown result"}`);
  return { hash, tx: decided, returned: returnValue(decided) };
}

/** `rule` returns its verdict record as a JSON string. */
export function rulingFrom(tx) {
  const v = returnValue(tx);
  if (typeof v !== "string") return undefined;
  try { return JSON.parse(v); } catch { return undefined; }
}

/** Optional read of the full stored case; null when the RPC cannot do reads. */
export async function tryReadCase(client, address, caseId) {
  try {
    return await client.readContract({ address, functionName: "get_case", args: [caseId], jsonSafeReturn: true });
  } catch { return null; }
}

function resumeHint(fileHash, ruleHash, fromBlock) {
  const h = [];
  if (fileHash) h.push(`file_case tx ${fileHash}`);
  if (ruleHash) h.push(`rule tx ${ruleHash}`);
  if (!h.length) return "";
  return ` [${h.join(", ")}. Resume: COURT_FROM_BLOCK=${fromBlock ?? "<block>"} node scripts/demo.mjs --file-tx ${fileHash}${ruleHash ? " (read-only: --rule-tx " + ruleHash + ")" : ""}]`;
}

/** Fields of a file_case tx's calldata as a filing. */
export function filingFromTx(tx) {
  const c = callOf(tx);
  if (c?.method !== "file_case") throw new Error(`tx ${tx?.txId} is not a file_case call`);
  const [slug, orderId, deliveryUrl, sha256, paymentTx, claim] = c.args;
  return { slug, orderId, deliveryUrl, sha256, paymentTx, claim };
}

function crossCheck(stored, ruling) {
  if (stored?.verdict != null && (stored.verdict !== ruling.verdict || stored.code !== ruling.code)) {
    throw new Error(`read cross-check failed: the contract view says ${stored.verdict}/${stored.code}, the transaction says ${ruling.verdict}/${ruling.code}`);
  }
}

/**
 * Files a case, asks for the ruling, returns
 * { fileHash, ruleHash, caseId, caseIdSource, provisional, final, storedCase, bindingConfirmed }.
 * Sources, in order: the receipt return value (Studio), then the chain (eqBlocksOutputs and the
 * court's log queue; needs `chain` and `fromBlock`). `fileTx` resumes from an existing filing: it
 * sends no file_case and sends `rule` only if the queue holds no successful ruling for that case.
 * `readClient` (optional, an RPC with gen_call) is used for the stored case and as a cross-check.
 * `provisional` is the ruling from the decided tx; `final` the same from the finalized tx (null
 * when waitFinalized is false). Anyone may call this; there is no operator gate.
 */
export async function fileAndRule(client, { account, address, filing, chain, fromBlock, fileTx, readClient, waitFinalized = true }, onStep = () => {}) {
  let fileHash = fileTx, ruleHash;
  try {
    if (!chain) throw new Error("fileAndRule needs `chain` for the registration preflight");
    await assertRegistered(client, chain, address);
    onStep({ step: "registered" });

    let fileTxObj, caseId, caseIdSource, queue;
    const fromQueue = async () => {
      if (fromBlock === undefined || fromBlock === "") throw new Error("the receipt has no return value and COURT_FROM_BLOCK is not set, so the case id cannot be derived from the chain queue (no log reader)");
      queue = await listCourtTxs(client, chain, address, fromBlock);
      return caseIdFromQueue(queue, fileTxObj, address);
    };
    if (fileTx) {
      fileTxObj = await client.getTransaction({ hash: fileTx });
      filing = filingFromTx(fileTxObj);
      caseId = await fromQueue(); caseIdSource = "derived-from-chain-queue";
    } else {
      const f = await send(client, {
        account, address, functionName: "file_case",
        args: [filing.slug, filing.orderId, filing.deliveryUrl, filing.sha256, filing.paymentTx, filing.claim],
      }, onStep);
      fileHash = f.hash; fileTxObj = f.tx;
      if (typeof f.returned === "string" && f.returned) { caseId = f.returned; caseIdSource = "receipt"; }
      else { caseId = await fromQueue(); caseIdSource = "derived-from-chain-queue"; }
    }
    onStep({ step: "case-filed", caseId, caseIdSource });

    let bindingConfirmed = true;
    // A wait result is a signal and the Studio receipt; without a return value the tx is re-read in full.
    const fromChain = async (hash) => { const r = rulingFromChain(await client.getTransaction({ hash }), { court: address, caseId, fileSha: filing.sha256 }); bindingConfirmed = r.bindingConfirmed; return r.ruling; };
    const rulingOf = async (tx, hash) => rulingFrom(tx) ?? fromChain(hash);

    // Resume: a successful rule(caseId) already in the queue is read, not re-sent.
    const done = queue?.find((t) => callOf(t)?.method === "rule" && String(callOf(t).args[0]) === caseId && GOOD.has(t.statusName) && t.txExecutionResultName === "FINISHED_WITH_RETURN" && same(t.recipient, address));
    let ruleTx;
    if (done) { ruleTx = done; ruleHash = done.txId; onStep({ step: "ruling-found", hash: ruleHash }); }
    else {
      const r = await send(client, { account, address, functionName: "rule", args: [caseId] }, onStep);
      ruleTx = r.tx; ruleHash = r.hash;
    }
    const provisional = await rulingOf(ruleTx, ruleHash);
    if (!provisional) throw new Error("rule returned no verdict");
    onStep({ step: "provisional-verdict", caseId, verdict: provisional.verdict, code: provisional.code, ruling: provisional });

    let final = null;
    if (waitFinalized) {
      onStep({ step: "waiting-finalization", hash: ruleHash });
      const fin = await client.waitForFinalization({ hash: ruleHash, retries: 600, interval: 5000 });
      final = (await rulingOf(fin, ruleHash)) ?? provisional;
      onStep({ step: "finalized", caseId, verdict: final.verdict, code: final.code, ruling: final });
    }
    const storedCase = await tryReadCase(readClient ?? client, address, caseId);
    if (storedCase && readClient) crossCheck(storedCase, final ?? provisional);
    onStep({ step: storedCase ? "read-case" : "read-unavailable", caseId });
    return { fileHash, ruleHash, caseId, caseIdSource, provisional, final, storedCase, bindingConfirmed };
  } catch (e) {
    if (fileHash) e.message += resumeHint(fileHash, ruleHash, fromBlock);
    throw e;
  }
}

/**
 * Read-only: the ruling of an existing `rule` tx, plus the filing it answers. Needs no key.
 * Finds the filing by numbering the court queue; the sha in the filing is checked against the facts.
 */
export async function readRule(client, { chain, address, ruleTx, fromBlock }) {
  const tx = await client.getTransaction({ hash: ruleTx });
  const caseId = String(callOf(tx)?.args?.[0] ?? "");
  const queue = await listCourtTxs(client, chain, address, fromBlock);
  const filing = numberFilings(queue, address).find((f) => f.id === caseId);
  if (!filing) throw new Error(`no successful file_case numbered ${caseId} in the court queue`);
  const r = rulingFromChain(tx, { court: address, caseId, fileSha: filing.sha });
  return { caseId, ruling: r.ruling, bindingConfirmed: r.bindingConfirmed, status: tx.statusName, fileTx: filing.tx.txId };
}

export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
