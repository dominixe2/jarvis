# Dependency audit validation

The JARVIS validation workflow includes `npm audit --audit-level=high` on Ubuntu after `npm ci`.

The audit must be run by GitHub Actions on this branch and the Ubuntu and Windows test/lint/build matrix must complete before this PR can be considered validated. A workflow file change alone is not evidence that the audit ran.


## Trigger regression test

The Node test suite now checks that this workflow keeps the security/CI branch push filters, pull-request events, manual dispatch, read-only token permission, Ubuntu/Windows matrix, and the npm audit/test/lint/build steps. This protects the workflow configuration from accidental removal; it does not replace an actual hosted Actions run.
