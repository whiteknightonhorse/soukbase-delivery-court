// Shared by scripts/demo.mjs (Node) and web/index.html (browser): one place that knows how to
// file a case, ask for the ruling, and follow both transactions to the end.
// The caller creates the genlayer-js client; this file only uses the client it is given.
//
// Some RPCs (GenLayer Bradbury at the time of writing) have no gen_call, so readContract and
// fee simulation fail there. Nothing below depends on a read: the case id and the verdict are
// taken from the return value that the contract puts in the transaction receipt. Reads are
// tried only as an optional extra and their failure is reported, not hidden.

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
  onStep({ step: "decided", functionName, hash, ok, status: decided.statusName, result: decided.txExecutionResultName });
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

/**
 * Files a case, asks for the ruling, returns
 * { fileHash, ruleHash, caseId, provisional, final, storedCase }.
 * `provisional` is the ruling from the decided receipt; `final` is the same ruling taken from the
 * finalized receipt (null when waitFinalized is false). `storedCase` is the full record from a
 * read, or null when reads are unavailable. Anyone may call this; there is no operator gate.
 */
export async function fileAndRule(client, { account, address, filing, waitFinalized = true }, onStep = () => {}) {
  const f = await send(client, {
    account, address, functionName: "file_case",
    args: [filing.slug, filing.orderId, filing.deliveryUrl, filing.sha256, filing.paymentTx, filing.claim],
  }, onStep);
  const caseId = typeof f.returned === "string" ? f.returned : "";
  if (!caseId) throw new Error("file_case returned no case id in its receipt; check the filing fields and the contract version");
  onStep({ step: "case-filed", caseId });

  const r = await send(client, { account, address, functionName: "rule", args: [caseId] }, onStep);
  const provisional = rulingFrom(r.tx);
  if (!provisional) throw new Error("rule returned no verdict in its receipt");
  onStep({ step: "provisional-verdict", caseId, verdict: provisional.verdict, code: provisional.code, ruling: provisional });

  let final = null;
  if (waitFinalized) {
    onStep({ step: "waiting-finalization", hash: r.hash });
    const fin = await client.waitForFinalization({ hash: r.hash, retries: 600, interval: 5000 });
    final = rulingFrom(fin) ?? provisional;
    onStep({ step: "finalized", caseId, verdict: final.verdict, code: final.code, ruling: final });
  }
  const storedCase = await tryReadCase(client, address, caseId);
  onStep({ step: storedCase ? "read-case" : "read-unavailable", caseId });
  return { fileHash: f.hash, ruleHash: r.hash, caseId, provisional, final, storedCase };
}

export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
