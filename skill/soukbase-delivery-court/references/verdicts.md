# Verdict codes

Order in which the court decides. The first rule that applies ends the review.

| Step | Condition | Verdict | Code | Model called |
|---|---|---|---|---|
| 1 | Receipt for `order_id` not found | INVALID_EVIDENCE | ORDER_NOT_FOUND | no |
| 1 | Receipt names another order, listing or transaction | INVALID_EVIDENCE | RECEIPT_MISMATCH | no |
| 1 | Order state is not `paid`, or `is_test` is true, or `counted` is false | INVALID_EVIDENCE | ORDER_NOT_PAID | no |
| 1 | The filed SHA-256 is not in `receipt.deliveries` | INVALID_EVIDENCE | FILE_NOT_OF_ORDER | no |
| 2 | Listing not found | UNDETERMINED | LISTING_NOT_FOUND | no |
| 2 | Listing seller differs from receipt seller | INVALID_EVIDENCE | SELLER_MISMATCH | no |
| 3 | Delivery URL answers 4xx | UNDETERMINED | ARTIFACT_UNREACHABLE | no |
| 3 | SHA-256 of the fetched bytes differs from the filing | INVALID_EVIDENCE | SHA_MISMATCH | no |
| 4 | Size differs from `size.bytes` by more than 10 percent and 4096 bytes | NOT_AS_LISTED | SIZE_MISMATCH | no |
| 4 | File over 4 MiB | UNDETERMINED | ARTIFACT_TOO_LARGE_TO_REVIEW | no |
| 5 | `evidence_sufficient` is false | UNDETERMINED | LLM_EVIDENCE_INSUFFICIENT | yes |
| 5 | `violates_do_not_use_for` is true | NOT_AS_LISTED | LLM_VIOLATES_DO_NOT_USE_FOR | yes |
| 5 | `category_matches` is false | NOT_AS_LISTED | LLM_CATEGORY_MISMATCH | yes |
| 5 | `purpose_matches` is false | NOT_AS_LISTED | LLM_PURPOSE_MISMATCH | yes |
| 5 | `works_with_consistent` is false | NOT_AS_LISTED | LLM_WORKS_WITH_MISMATCH | yes |
| 5 | all checks pass | AS_LISTED | LLM_AS_LISTED | yes |

Failures that record nothing (the transaction fails and the case stays FILED, so anyone can ask again):
`[TRANSIENT]` a source answered 5xx or 429 or could not be reached; `[LLM_ERROR]` the model call failed or its answer was not the rubric JSON.

Tally rules. Reputation is one vote per purchase, keyed by `order_id`.
- `INVALID_EVIDENCE` never moves `seller_record`. That covers `ORDER_NOT_FOUND`, `RECEIPT_MISMATCH`, `ORDER_NOT_PAID`, `FILE_NOT_OF_ORDER`, `SELLER_MISMATCH` and `SHA_MISMATCH`: these return no seller.
- Only a ruling reached after the order is paid and the file is in `receipt.deliveries` counts. `UNDETERMINED` then counts as inconclusive.
- A later case for the same order counts only if it judges a delivery with a higher `seq` than the one already counted. The tally moves from the old verdict to the new one and the number of judged purchases stays the same. An equal or lower `seq` is ruled `INVALID_EVIDENCE` with code `NOT_A_NEWER_DELIVERY` and moves nothing.
- `counted_case_for_order(order_id)` returns the case id that currently counts for the order, or an empty string.
