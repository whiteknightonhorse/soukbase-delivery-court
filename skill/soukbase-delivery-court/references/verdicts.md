# Verdict codes

Order in which the court decides. The first rule that applies ends the review.

| Step | Condition | Verdict | Code | Model called |
|---|---|---|---|---|
| 1 | Receipt for `order_id` not found | INVALID_EVIDENCE | ORDER_NOT_FOUND | no |
| 1 | Receipt names another order, listing or transaction | INVALID_EVIDENCE | RECEIPT_MISMATCH | no |
| 1 | Order state is `refunded` | UNDETERMINED | ORDER_REFUNDED | no |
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
