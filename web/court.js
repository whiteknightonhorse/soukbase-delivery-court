// Shared by scripts/demo.mjs (Node) and web/index.html (browser): one place that knows how to
// file a case, ask for the ruling, and follow both transactions to the end.
// The caller creates the genlayer-js client; this file only uses the client it is given.

export const VERDICT_TEXT = {
  AS_LISTED: "The file matches the listing.",
  NOT_AS_LISTED: "The file does not match the listing.",
  UNDETERMINED: "The court could not decide (see the code).",
  INVALID_EVIDENCE: "The filing does not match the facts (see the code).",
};

/** Ask the network for a fee quote for this exact call, then pass it back as `fees`. */
export async function quoteFees(client, { account, address, functionName, args }) {
  const q = await client.estimateTransactionFeesForWrite({ account, address, functionName, args });
  return { distribution: q.distribution, messageAllocations: q.messageAllocations, feeValue: q.feeValue };
}

/** One write call, followed to a decided state. Calls onStep({step, ...}) at each stage. */
export async function send(client, { account, address, functionName, args }, onStep = () => {}) {
  onStep({ step: "estimating-fees", functionName });
  const fees = await quoteFees(client, { account, address, functionName, args });
  onStep({ step: "fees", functionName, feeValue: fees.feeValue.toString() });
  onStep({ step: "signing", functionName });
  const hash = await client.writeContract({ account, address, functionName, args, value: 0n, fees });
  onStep({ step: "submitted", functionName, hash });
  const decided = await client.waitForDecision({ hash });
  const ok = decided.txExecutionResultName === "FINISHED_WITH_RETURN";
  onStep({ step: "decided", functionName, hash, ok, status: decided.statusName, result: decided.txExecutionResultName });
  if (!ok) throw new Error(`${functionName} did not finish: ${decided.txExecutionResultName ?? "unknown result"}`);
  return { hash };
}

export async function readCase(client, address, caseId) {
  return client.readContract({ address, functionName: "get_case", args: [caseId], jsonSafeReturn: true });
}

/**
 * Files a case, asks for the ruling, returns { fileHash, ruleHash, caseId, provisional, final }.
 * `provisional` is read when the ruling is decided; `final` after finalization (null when
 * waitFinalized is false). Anyone may call this; there is no operator gate.
 */
export async function fileAndRule(client, { account, address, filing, waitFinalized = true }, onStep = () => {}) {
  const f = await send(client, {
    account, address, functionName: "file_case",
    args: [filing.slug, filing.orderId, filing.deliveryUrl, filing.sha256, filing.paymentTx, filing.claim],
  }, onStep);
  const caseId = await client.readContract({
    address, functionName: "case_id_for_order", args: [filing.orderId, filing.sha256],
  });
  if (!caseId) throw new Error("case was not stored; check the filing fields");
  onStep({ step: "case-filed", caseId });

  const r = await send(client, { account, address, functionName: "rule", args: [caseId] }, onStep);
  const provisional = await readCase(client, address, caseId);
  onStep({ step: "provisional-verdict", caseId, verdict: provisional.verdict, code: provisional.code });

  let final = null;
  if (waitFinalized) {
    onStep({ step: "waiting-finalization", hash: r.hash });
    await client.waitForFinalization({ hash: r.hash });
    final = await readCase(client, address, caseId);
    onStep({ step: "finalized", caseId, verdict: final.verdict, code: final.code });
  }
  return { fileHash: f.hash, ruleHash: r.hash, caseId, provisional, final };
}

export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
