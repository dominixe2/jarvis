import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { verifyActionEnvelope } from "../bridge/ecosystem-envelope.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const args = Buffer.from('{"text":"hello"}');
const now = Date.now();
const seen = new Set();

function makeEnvelope(overrides = {}) {
  const base = {
    version: 1,
    request_id: randomUUID(),
    issued_at: new Date(now - 1000).toISOString(),
    expires_at: new Date(now + 20_000).toISOString(),
    nonce: randomBytes(24).toString("base64url"),
    issuer: { device_id: "phone-01", module: "micro-helper" },
    audience: "jarvis",
    capability: "assistant.read",
    operation: "workspace.inspect",
    resource: "workspace:demo",
    arguments_sha256: createHash("sha256").update(args).digest("hex"),
    requested_risk: "low",
    ...overrides,
  };
  const canonical = (value) => value === null || typeof value !== "object"
    ? JSON.stringify(value)
    : Array.isArray(value) ? `[${value.map(canonical).join(",")}]`
      : `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  const value = sign(null, Buffer.from(canonical(base)), privateKey).toString("base64url");
  return { ...base, signature: { algorithm: "Ed25519", key_id: "phone-key-1", value } };
}

async function verify(envelope, options = {}) {
  return verifyActionEnvelope(envelope, {
    audience: "jarvis",
    argumentsBytes: args,
    now,
    resolvePublicKey: async (keyId, deviceId, module) =>
      keyId === "phone-key-1" && deviceId === "phone-01" && module === "micro-helper" ? publicKey : null,
    consumeNonce: async (deviceId, nonce) => {
      const key = deviceId + ":" + nonce;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    },
    ...options,
  });
}

test("accepts a valid signed request but returns no authorization decision", async () => {
  const result = await verify(makeEnvelope());
  assert.equal(result.ok, true);
  assert.equal(result.principal.deviceId, "phone-01");
  assert.equal(result.requestedRisk, "low");
  assert.equal("authorized" in result, false);
});

test("rejects a request for another module", async () => {
  assert.deepEqual(await verify(makeEnvelope({ audience: "vantaeon-os" })), { ok: false, code: "wrong_audience" });
});

test("rejects changed arguments before consuming a nonce", async () => {
  const result = await verify(makeEnvelope(), { argumentsBytes: Buffer.from("tampered") });
  assert.equal(result.code, "arguments_digest_mismatch");
});

test("rejects expired envelopes", async () => {
  const result = await verify(makeEnvelope({ expires_at: new Date(now - 1).toISOString() }));
  assert.equal(result.code, "invalid_time_window");
});

test("rejects replayed nonces", async () => {
  const envelope = makeEnvelope();
  assert.equal((await verify(envelope)).ok, true);
  assert.deepEqual(await verify(envelope), { ok: false, code: "replayed_nonce" });
});

test("rejects tampered signed metadata", async () => {
  const envelope = makeEnvelope();
  envelope.resource = "workspace:other";
  assert.deepEqual(await verify(envelope), { ok: false, code: "invalid_signature" });
});

test("fails closed when replay storage is unavailable", async () => {
  const result = await verify(makeEnvelope(), { consumeNonce: async () => { throw new Error("offline"); } });
  assert.deepEqual(result, { ok: false, code: "replay_store_unavailable" });
});

test("rejects unknown signed fields instead of passing them to callers", async () => {
  const result = await verify(makeEnvelope({ authorization: true }));
  assert.deepEqual(result, { ok: false, code: "unknown_envelope_field" });
});

test("rejects malformed request identifiers", async () => {
  const result = await verify(makeEnvelope({ request_id: "not-a-uuid" }));
  assert.deepEqual(result, { ok: false, code: "invalid_version_or_request_id" });
});

test("rejects unknown nested issuer fields", async () => {
  const result = await verify(makeEnvelope({ issuer: { device_id: "phone-01", module: "micro-helper", admin: true } }));
  assert.deepEqual(result, { ok: false, code: "invalid_issuer" });
});

test("rejects unrecognized requested risk labels", async () => {
  const result = await verify(makeEnvelope({ requested_risk: "trusted" }));
  assert.deepEqual(result, { ok: false, code: "invalid_requested_risk" });
});

test("rejects unknown signature metadata", async () => {
  const envelope = makeEnvelope();
  envelope.signature.key_admin = true;
  assert.deepEqual(await verify(envelope), { ok: false, code: "invalid_signature_metadata" });
});

test("matches the shared contract risk enum and rejects non-contract values", async () => {
  const result = await verify(makeEnvelope({ requested_risk: "medium" }));
  assert.deepEqual(result, { ok: false, code: "invalid_requested_risk" });
});

test("requires approval references to meet the shared contract minimum length", async () => {
  const result = await verify(makeEnvelope({ approval_reference: "short" }));
  assert.deepEqual(result, { ok: false, code: "invalid_approval_reference" });
});

test("rejects permissive non-RFC3339 date strings", async () => {
  const result = await verify(makeEnvelope({ issued_at: "December 7, 2026" }));
  assert.deepEqual(result, { ok: false, code: "invalid_time_window" });
});

test("rejects non-finite or excessive verifier lifetime configuration", async () => {
  const envelope = makeEnvelope();
  assert.deepEqual(await verify(envelope, { maxLifetimeMs: Number.POSITIVE_INFINITY }), {
    ok: false, code: "invalid_time_window",
  });
  assert.deepEqual(await verify(makeEnvelope(), { maxLifetimeMs: 600_000 }), {
    ok: false, code: "invalid_time_window",
  });
});

test("rejects impossible calendar dates instead of accepting Date.parse normalization", async () => {
  const result = await verify(makeEnvelope({ issued_at: "2026-02-31T12:00:00Z" }));
  assert.deepEqual(result, { ok: false, code: "invalid_time_window" });
});

test("rejects out-of-range clock fields in RFC3339 timestamps", async () => {
  const result = await verify(makeEnvelope({ issued_at: "2026-12-09T25:00:00Z" }));
  assert.deepEqual(result, { ok: false, code: "invalid_time_window" });
});

test("rejects elevated requests without an approval reference", async () => {
  const result = await verify(makeEnvelope({ requested_risk: "elevated" }));
  assert.deepEqual(result, { ok: false, code: "approval_reference_required" });
});

test("rejects critical requests without an approval reference", async () => {
  const result = await verify(makeEnvelope({ requested_risk: "critical" }));
  assert.deepEqual(result, { ok: false, code: "approval_reference_required" });
});

test("accepts structurally valid approval metadata without authorizing the action", async () => {
  const result = await verify(makeEnvelope({
    requested_risk: "elevated",
    approval_reference: "approval-ref-123456",
  }));
  assert.equal(result.ok, true);
  assert.equal(result.requestedRisk, "elevated");
  assert.equal("authorized" in result, false);
});


test("does not consume a nonce when signature verification fails", async () => {
  const validEnvelope = makeEnvelope();
  const invalidEnvelope = structuredClone(validEnvelope);
  invalidEnvelope.resource = "workspace:tampered";

  const rejected = await verify(invalidEnvelope);
  assert.deepEqual(rejected, { ok: false, code: "invalid_signature" });

  // The same nonce remains usable by the authentic request. Only an
  // authenticated envelope may reach the atomic replay-store boundary.
  const accepted = await verify(validEnvelope);
  assert.equal(accepted.ok, true);
});
