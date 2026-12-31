import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { verifyActionEnvelope, verifyVantaeonActionEnvelopeV1 } from "../bridge/ecosystem-envelope.mjs";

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

test("keeps the legacy verifier from accepting the canonical action-envelope format", async () => {
  const proposedV1 = {
    protocol: "vantaeon.action-envelope/1",
    request_id: randomUUID(),
    issuer: "micro-helper",
    audience: "jarvis",
    issued_at: Math.floor(now / 1000),
    expires_at: Math.floor(now / 1000) + 30,
    nonce: randomBytes(24).toString("base64url"),
    action: {
      name: "assistant.read",
      capability: "read",
      risk: "low",
      arguments: {},
    },
    signature: { algorithm: "Ed25519", key_id: "phone-key-1", value: randomBytes(64).toString("base64url") },
  };
  assert.deepEqual(await verify(proposedV1), { ok: false, code: "unknown_envelope_field" });
});



const canonicalSeen = new Set();
function makeCanonicalEnvelope(overrides = {}) {
  const base = {
    protocol: "vantaeon.action-envelope/1",
    request_id: randomUUID(),
    issuer: "micro-helper",
    audience: "jarvis",
    issued_at: Math.floor(now / 1000) - 1,
    expires_at: Math.floor(now / 1000) + 30,
    nonce: randomBytes(24).toString("base64url"),
    action: {
      name: "assistant.read",
      capability: "read",
      risk: "low",
      arguments: { scope: "status" },
    },
    ...overrides,
  };
  const canonical = (value) => value === null || typeof value !== "object"
    ? JSON.stringify(value)
    : Array.isArray(value) ? \`[\${value.map(canonical).join(",")}]\`
      : \`{\${Object.keys(value).sort().map((key) => \`\${JSON.stringify(key)}:\${canonical(value[key])}\`).join(",")}}\`;
  const value = sign(null, Buffer.from(canonical(base)), privateKey).toString("base64url");
  return { ...base, signature: { algorithm: "Ed25519", key_id: "phone-key-1", value } };
}
async function verifyCanonical(envelope, options = {}) {
  return verifyVantaeonActionEnvelopeV1(envelope, {
    audience: "jarvis",
    now,
    resolvePublicKey: async (keyId, issuer, target) =>
      keyId === "phone-key-1" && issuer === "micro-helper" && target === "jarvis" ? publicKey : null,
    consumeNonce: async (issuer, nonce) => {
      const key = issuer + ":" + nonce;
      if (canonicalSeen.has(key)) return false;
      canonicalSeen.add(key);
      return true;
    },
    ...options,
  });
}

test("accepts a valid canonical action envelope without granting authorization", async () => {
  const result = await verifyCanonical(makeCanonicalEnvelope());
  assert.equal(result.ok, true);
  assert.equal(result.principal.module, "micro-helper");
  assert.equal(result.action.capability, "read");
  assert.equal("authorized" in result, false);
});

test("rejects canonical action envelopes for the wrong audience", async () => {
  const result = await verifyCanonical(makeCanonicalEnvelope({ audience: "vantaeon-os" }));
  assert.deepEqual(result, { ok: false, code: "wrong_issuer_or_audience" });
});

test("rejects expired canonical action envelopes", async () => {
  const result = await verifyCanonical(makeCanonicalEnvelope({
    expires_at: Math.floor(now / 1000) - 1,
  }));
  assert.deepEqual(result, { ok: false, code: "invalid_time_window" });
});

test("rejects replayed canonical action nonces", async () => {
  const envelope = makeCanonicalEnvelope();
  assert.equal((await verifyCanonical(envelope)).ok, true);
  assert.deepEqual(await verifyCanonical(envelope), { ok: false, code: "replayed_nonce" });
});

test("rejects unknown canonical action fields", async () => {
  const result = await verifyCanonical(makeCanonicalEnvelope({
    action: { name: "assistant.read", capability: "read", risk: "low", arguments: {}, admin: true },
  }));
  assert.deepEqual(result, { ok: false, code: "invalid_action" });
});

test("rejects a malformed canonical action signature", async () => {
  const envelope = makeCanonicalEnvelope();
  envelope.signature.value = randomBytes(64).toString("base64url");
  assert.deepEqual(await verifyCanonical(envelope), { ok: false, code: "invalid_signature" });
});

test("fails closed when the canonical nonce store is unavailable", async () => {
  const result = await verifyCanonical(makeCanonicalEnvelope(), {
    consumeNonce: async () => { throw new Error("offline"); },
  });
  assert.deepEqual(result, { ok: false, code: "replay_store_unavailable" });
});

test("preserves confirmation reference as metadata, not an authorization grant", async () => {
  const result = await verifyCanonical(makeCanonicalEnvelope({
    action: {
      name: "files.update",
      capability: "update",
      risk: "high",
      arguments: { path: "notes.txt" },
      confirmation_ref: "approval-123456789",
    },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.action.confirmationReference, "approval-123456789");
  assert.equal("authorized" in result, false);
});


test("rejects oversized canonical action envelopes before nonce consumption", async () => {
  let consumed = false;
  const result = await verifyCanonical(makeCanonicalEnvelope({
    action: {
      name: "assistant.read",
      capability: "read",
      risk: "low",
      arguments: { payload: "x".repeat(66_000) },
    },
  }), {
    consumeNonce: async () => { consumed = true; return true; },
  });
  assert.deepEqual(result, { ok: false, code: "envelope_too_large" });
  assert.equal(consumed, false);
});


test("rejects lone UTF-16 surrogates before consuming the canonical nonce", async () => {
  let consumed = false;
  const result = await verifyCanonical(makeCanonicalEnvelope({
    action: {
      name: "assistant.read",
      capability: "read",
      risk: "low",
      arguments: { text: "\uD800" },
    },
  }), {
    consumeNonce: async () => { consumed = true; return true; },
  });
  assert.deepEqual(result, { ok: false, code: "invalid_signature" });
  assert.equal(consumed, false);
});

test("rejects sparse arrays in canonical action arguments before nonce consumption", async () => {
  let consumed = false;
  const sparse = [];
  sparse.length = 1;
  const result = await verifyCanonical(makeCanonicalEnvelope({
    action: {
      name: "assistant.read",
      capability: "read",
      risk: "low",
      arguments: { values: sparse },
    },
  }), {
    consumeNonce: async () => { consumed = true; return true; },
  });
  assert.deepEqual(result, { ok: false, code: "invalid_signature" });
  assert.equal(consumed, false);
});


test("rejects non-finite numbers before consuming the canonical nonce", async () => {
  let consumed = false;
  const result = await verifyCanonical(makeCanonicalEnvelope({
    action: { name: "assistant.read", capability: "read", risk: "low", arguments: { value: Number.NaN } },
  }), { consumeNonce: async () => { consumed = true; return true; } });
  assert.deepEqual(result, { ok: false, code: "invalid_signature" });
  assert.equal(consumed, false);
});

test("rejects accessor properties without invoking the getter", async () => {
  let invoked = false;
  const envelope = makeCanonicalEnvelope();
  Object.defineProperty(envelope.action.arguments, "unsafe", {
    enumerable: true,
    get() { invoked = true; return "value"; },
  });
  const result = await verifyCanonical(envelope, { consumeNonce: async () => true });
  assert.deepEqual(result, { ok: false, code: "invalid_signature" });
  assert.equal(invoked, false);
});

test("rejects symbol-keyed action arguments before consuming the nonce", async () => {
  let consumed = false;
  const envelope = makeCanonicalEnvelope();
  envelope.action.arguments[Symbol("hidden")] = "value";
  const result = await verifyCanonical(envelope, { consumeNonce: async () => { consumed = true; return true; } });
  assert.deepEqual(result, { ok: false, code: "invalid_signature" });
  assert.equal(consumed, false);
});
