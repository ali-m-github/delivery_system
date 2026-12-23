# Libanex zone-training preview

## Overview

Add a reviewed training workflow to the Zones page. It reads Libanex orders without importing them into the PWA, aggregates address/zone votes, and lets an administrator approve proposed zone mappings before saving them. The existing exact/phrase/fuzzy auto-assign engine remains unchanged.

## Mermaid architecture

```mermaid
flowchart TD
    A[Zones page] --> B[Protected preview route]
    B --> C[Read-only Libanex API client]
    C --> D[Filtered address and zone votes]
    D --> E[Three-vote strict-majority proposals]
    E --> F[Administrator review]
    F --> G[Protected apply route]
    G --> H[Recompute proposals and validate zones]
    H --> I[Revalidate reviewed mapping state in a transaction]
    I --> J[Create or update approved verified ZoneMapping rows]
    J --> K[Existing auto-assign matcher]
```

## Current State Analysis

| Area | Current behavior | Required change |
| --- | --- | --- |
| Libanex client | Order rows include address, city and zone; seller orders are capped at 10,000 per seller. | Reuse the read-only client; add bounded seller pagination and explicit caps/warnings. |
| Training upload | Counts occurrences by normalized address only and can mishandle mixed-zone rows in one upload. | Leave the existing upload route unchanged; implement vote aggregation separately for Libanex data. |
| Zone mappings | Auto-assign uses verified mappings. | Save only explicitly approved proposals as verified mappings; protect other verified rows unless overwrite is confirmed. |
| Zones page | File upload and auto-assign dialogs. | Add a Libanex preview/review/apply dialog without changing auto-assign. |

## Implementation plan

1. Add a pure aggregation module and focused tests for filtering, normalization, three-vote threshold, strict-majority selection, ties and mixed zones.
2. Add a server service that enumerates sellers with pagination, fetches orders in bounded pages, resolves zones by current database name, and returns aggregate proposals and conflicts without customer PII.
3. Add protected preview and apply route handlers using `MANAGE_ZONES`.
4. For apply, require explicit overwrite confirmation. Recompute proposals from current Libanex data, accept only scope-bound reviewed keys, revalidate full mapping state (including raw label and update timestamp), and use compare-and-swap updates in a retrying transaction. Never write conflicts or proposals for deleted/unknown zones.
5. Add the Zones-page dialog with seller selection, progress/error states, proposal/conflict lists, and separate apply safeguards.
6. Run focused type checking, the mocked test suite, and lint on the changed files; regenerate the AI context inventory from the current worktree.

## Safety decisions

- No PWA orders or Libanex links are created by this feature.
- Raw customer names, phone numbers and full street addresses are not returned by the preview APIs.
- Existing verified mappings are protected unless the administrator explicitly confirms overwriting them.
- Conflicts and ties are never auto-assigned.
- Preview and apply recompute data on the server; the browser cannot supply arbitrary mapping writes.
- A reviewed create/update approval verifies the mapping so the existing auto-assign matcher can use it. Unchanged proposals are revalidated but never written.
- Seller IDs and order limit are bound into review keys. Changed or stale proposals are skipped and require a fresh preview.
- Address-fallback labels are pseudonymized; normalized addresses, storage addresses, and mapping timestamps are not returned to the browser.
- Focused mocked tests: `node --no-warnings --experimental-strip-types --test scripts/test-libanex-zone-training.mjs`. No live Libanex request or production database write is made by the tests.
