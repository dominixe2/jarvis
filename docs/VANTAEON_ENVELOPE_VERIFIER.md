# VANTAEON envelope verifier (JARVIS adapter)

JARVIS contains two deliberately separate transport-verification paths while the repositories converge on one canonical protocol:

- `verifyVantaeonActionEnvelopeV1` implements the current signed action-envelope shape proposed in [Micro Helper PR #79](https://github.com/dominixe2/springtrap-/pull/79): `protocol`, product-module issuer, integer epoch timestamps and a nested action.
- `verifyActionEnvelope` retains the earlier [PR #75](https://github.com/dominixe2/springtrap-/pull/75) proposal as a legacy compatibility path. It must not be used as the current cross-repository v1 adapter.
- [Micro Helper PR #77](https://github.com/dominixe2/springtrap-/pull/77) defines the outer assistant-message envelope (source/target/message kind). It is complementary to the signed action envelope, not a competing action schema.

## Security boundary

Both verifier functions authenticate transport metadata only. They never authorize a capability, execute an action or infer user consent. A caller must independently resolve a locally paired key, enforce audience and operation policy, check a revocable least-privilege grant, recompute risk and bind any human confirmation to the exact operation.

- Ed25519 signatures are checked over the envelope with the `signature` member omitted; canonical payloads above 65,536 UTF-8 bytes are rejected.
- The nonce callback must atomically and durably consume the issuer/nonce pair across processes. An in-memory Set is suitable only for unit tests.
- The functions return a principal and a sanitized action summary; they do not return `authorized: true`.
- The current canonical adapter uses recursively key-sorted JSON. RFC 8785 cross-language signing fixtures and duplicate-key rejection at the raw JSON parsing boundary are still required before production interoperability.
- `confirmation_ref` is untrusted metadata, not proof of approval.

## Rollout blockers

Neither adapter is connected to live bridge routes. Pairing/key rotation/revocation, persistent public-key registry, durable replay storage, receiver-side capability policy, raw JSON duplicate-key checks and Micro Helper/JARVIS shared fixtures remain outstanding. Keep the VANTAEON OS bridge disabled until those gates and OS-side QEMU tests pass.
