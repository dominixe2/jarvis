# VANTAEON envelope verifier (JARVIS adapter)

JARVIS implements a transport-level Ed25519 verifier for the canonical Micro Helper contract in [PR #75](https://github.com/dominixe2/springtrap-/pull/75). The adapter is deliberately separate from route dispatch until device pairing and a durable replay store are wired into the local bridge.

- `verifyActionEnvelope` checks audience, issuer metadata, strict RFC 3339 timestamps, bounded verifier lifetime, SHA-256 argument binding, Ed25519 signature and one-time nonce consumption.
- The nonce store must be atomic and durable across processes. An in-memory Set is suitable only for unit tests.
- The function returns an authenticated principal and requested capability; it never returns `authorized: true`.
- The caller must independently evaluate capability/resource/risk and require explicit user approval for elevated operations.
- The request signature uses recursively key-sorted JSON for the current constrained envelope. Production interoperability must use a conforming RFC 8785 implementation and cross-language test vectors before release.

Not yet integrated into the live bridge; no pairing UI, persistent public-key registry, durable nonce store, or OS transport is claimed.