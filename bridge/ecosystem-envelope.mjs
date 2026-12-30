import { createHash, verify as verifySignature } from "node:crypto";

const MODULES = new Set(["micro-helper", "jarvis", "vantaeon-os"]);
const AUDIENCES = MODULES;
const IDENTIFIER = /^[a-z][a-z0-9_.-]{1,95}$/;
const NONCE = /^[A-Za-z0-9_-]{22,128}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const ENVELOPE_KEYS = new Set([
  "version", "request_id", "issued_at", "expires_at", "nonce", "issuer",
  "audience", "capability", "operation", "resource", "arguments_sha256",
  "requested_risk", "approval_reference", "signature",
]);
const ISSUER_KEYS = new Set(["device_id", "module"]);
const SIGNATURE_KEYS = new Set(["algorithm", "key_id", "value"]);

function assertWellFormedUnicode(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) throw new TypeError("invalid_unicode");
      index += 1;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      throw new TypeError("invalid_unicode");
    }
  }
}

function canonicalize(value) {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") {
    assertWellFormedUnicode(value);
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("invalid_number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) throw new TypeError("sparse_array");
      items.push(canonicalize(value[index]));
    }
    return `[${items.join(",")}]`;
  }
  if (typeof value !== "object" || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new TypeError("non_json_object");
  }
  if (Object.getOwnPropertySymbols(value).length > 0) throw new TypeError("symbol_key");
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => {
    assertWellFormedUnicode(key);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value")) throw new TypeError("accessor_property");
    return `${JSON.stringify(key)}:${canonicalize(descriptor.value)}`;
  }).join(",")}}`;
}

function hasOnlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.has(key));
}

function validString(value, max) {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function isValidRfc3339DateTime(value) {
  if (typeof value !== "string" || !RFC3339.test(value)) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    hour <= 23 && minute <= 59 && second <= 59 &&
    Number.isFinite(Date.parse(value));
}

/**
 * Verify transport authenticity only. This function never authorizes a
 * capability: callers must independently apply local policy and consent.
 *
 * consumeNonce must atomically and durably consume (deviceId, nonce).
 */
export async function verifyActionEnvelope(
  envelope,
  { resolvePublicKey, consumeNonce, audience, argumentsBytes, now = Date.now(), maxLifetimeMs = 60_000 } = {},
) {
  const fail = (code) => ({ ok: false, code });
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return fail("invalid_envelope");
  if (!hasOnlyKeys(envelope, ENVELOPE_KEYS)) return fail("unknown_envelope_field");
  if (typeof resolvePublicKey !== "function" || typeof consumeNonce !== "function") return fail("verifier_not_configured");
  if (envelope.version !== 1 || typeof envelope.request_id !== "string" || !UUID.test(envelope.request_id)) {
    return fail("invalid_version_or_request_id");
  }

  const issuer = envelope.issuer;
  if (!issuer || typeof issuer !== "object" || Array.isArray(issuer) ||
      !hasOnlyKeys(issuer, ISSUER_KEYS) ||
      !validString(issuer.device_id, 128) || !MODULES.has(issuer.module)) return fail("invalid_issuer");
  if (!AUDIENCES.has(envelope.audience) || envelope.audience !== audience) return fail("wrong_audience");
  if (!validString(envelope.capability, 96) || !IDENTIFIER.test(envelope.capability)) return fail("invalid_capability");
  if (!validString(envelope.operation, 96) || !IDENTIFIER.test(envelope.operation)) return fail("invalid_operation");
  if (!validString(envelope.resource, 512) || !SHA256.test(envelope.arguments_sha256)) return fail("invalid_resource_or_digest");
  if (!NONCE.test(envelope.nonce)) return fail("invalid_nonce");
  if (envelope.requested_risk !== undefined &&
      !["low", "elevated", "critical"].includes(envelope.requested_risk)) return fail("invalid_requested_risk");
  if (envelope.approval_reference !== undefined &&
      !(typeof envelope.approval_reference === "string" && envelope.approval_reference.length >= 16 && envelope.approval_reference.length <= 256)) return fail("invalid_approval_reference");

  if (!Number.isFinite(now) || !Number.isFinite(maxLifetimeMs) || maxLifetimeMs <= 0 || maxLifetimeMs > 300_000 ||
      !isValidRfc3339DateTime(envelope.issued_at) ||
      !isValidRfc3339DateTime(envelope.expires_at)) return fail("invalid_time_window");
  const issuedAt = Date.parse(envelope.issued_at);
  const expiresAt = Date.parse(envelope.expires_at);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) ||
      issuedAt > now + 30_000 || expiresAt <= now ||
      expiresAt <= issuedAt || expiresAt - issuedAt > maxLifetimeMs) return fail("invalid_time_window");

  const signature = envelope.signature;
  if (!signature || typeof signature !== "object" || Array.isArray(signature) ||
      !hasOnlyKeys(signature, SIGNATURE_KEYS) || signature.algorithm !== "Ed25519" ||
      !validString(signature.key_id, 128) || typeof signature.value !== "string" ||
      !/^[A-Za-z0-9_-]{80,128}$/.test(signature.value)) return fail("invalid_signature_metadata");

  if (!(typeof argumentsBytes === "string" || Buffer.isBuffer(argumentsBytes) || argumentsBytes instanceof Uint8Array)) {
    return fail("missing_arguments");
  }
  const digest = createHash("sha256").update(argumentsBytes).digest("hex");
  if (digest !== envelope.arguments_sha256) return fail("arguments_digest_mismatch");

  let publicKey;
  try {
    publicKey = await resolvePublicKey(signature.key_id, issuer.device_id, issuer.module);
  } catch {
    return fail("key_lookup_failed");
  }
  if (!publicKey) return fail("unknown_signing_key");

  const unsigned = { ...envelope };
  delete unsigned.signature;
  let valid = false;
  try {
    const signingPayload = canonicalize(unsigned);
    if (Buffer.byteLength(signingPayload, "utf8") > 65_536) return fail("envelope_too_large");
    const sigBytes = Buffer.from(signature.value, "base64url");
    valid = sigBytes.length === 64 &&
      sigBytes.toString("base64url") === signature.value &&
      verifySignature(null, Buffer.from(signingPayload), publicKey, sigBytes);
  } catch {
    valid = false;
  }
  if (!valid) return fail("invalid_signature");

  let nonceAccepted = false;
  try {
    nonceAccepted = await consumeNonce(issuer.device_id, envelope.nonce, expiresAt);
  } catch {
    return fail("replay_store_unavailable");
  }
  if (!nonceAccepted) return fail("replayed_nonce");

  return {
    ok: true,
    principal: { deviceId: issuer.device_id, module: issuer.module },
    capability: envelope.capability,
    operation: envelope.operation,
    resource: envelope.resource,
    requestId: envelope.request_id,
    requestedRisk: envelope.requested_risk ?? null,
  };
}


const ACTION_ENVELOPE_V1_KEYS = new Set([
  "protocol", "request_id", "issuer", "audience", "issued_at", "expires_at",
  "nonce", "action", "signature",
]);
const ACTION_V1_KEYS = new Set(["name", "capability", "risk", "arguments", "confirmation_ref"]);
const ACTION_CAPABILITIES = new Set([
  "read", "create", "update", "send", "share", "delete", "execute", "install", "security", "deploy",
]);
const ACTION_RISKS = new Set(["low", "moderate", "high", "critical"]);
const ACTION_NAME = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/;

/**
 * Verify the current Micro Helper PR #79 action-envelope proposal.
 * Authentication is not authorization: this function never grants a tool,
 * capability or consent. Nonce consumption must be atomic and durable.
 */
export async function verifyVantaeonActionEnvelopeV1(
  envelope,
  { resolvePublicKey, consumeNonce, audience, now = Date.now(), maxLifetimeMs = 60_000 } = {},
) {
  const fail = (code) => ({ ok: false, code });
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return fail("invalid_envelope");
  if (!hasOnlyKeys(envelope, ACTION_ENVELOPE_V1_KEYS)) return fail("unknown_envelope_field");
  if (typeof resolvePublicKey !== "function" || typeof consumeNonce !== "function") return fail("verifier_not_configured");
  if (envelope.protocol !== "vantaeon.action-envelope/1" ||
      typeof envelope.request_id !== "string" || !UUID.test(envelope.request_id)) {
    return fail("invalid_version_or_request_id");
  }
  if (!MODULES.has(envelope.issuer) || envelope.audience !== audience || !AUDIENCES.has(envelope.audience)) {
    return fail("wrong_issuer_or_audience");
  }
  if (!Number.isSafeInteger(now) || !Number.isFinite(maxLifetimeMs) ||
      maxLifetimeMs <= 0 || maxLifetimeMs > 60_000 ||
      !Number.isSafeInteger(envelope.issued_at) || envelope.issued_at < 0 ||
      !Number.isSafeInteger(envelope.expires_at) || envelope.expires_at < 0) {
    return fail("invalid_time_window");
  }
  const issuedAt = envelope.issued_at * 1000;
  const expiresAt = envelope.expires_at * 1000;
  if (issuedAt > now + 30_000 || expiresAt <= now ||
      expiresAt <= issuedAt || expiresAt - issuedAt > maxLifetimeMs) {
    return fail("invalid_time_window");
  }
  if (typeof envelope.nonce !== "string" || !NONCE.test(envelope.nonce)) return fail("invalid_nonce");

  const action = envelope.action;
  if (!action || typeof action !== "object" || Array.isArray(action) ||
      !hasOnlyKeys(action, ACTION_V1_KEYS)) return fail("invalid_action");
  if (typeof action.name !== "string" || !ACTION_NAME.test(action.name) ||
      !ACTION_CAPABILITIES.has(action.capability) || !ACTION_RISKS.has(action.risk) ||
      !action.arguments || typeof action.arguments !== "object" || Array.isArray(action.arguments)) {
    return fail("invalid_action");
  }
  if (action.confirmation_ref !== undefined && !validString(action.confirmation_ref, 256)) {
    return fail("invalid_confirmation_reference");
  }

  const signature = envelope.signature;
  if (!signature || typeof signature !== "object" || Array.isArray(signature) ||
      !hasOnlyKeys(signature, SIGNATURE_KEYS) || signature.algorithm !== "Ed25519" ||
      !validString(signature.key_id, 128) || typeof signature.value !== "string" ||
      !/^[A-Za-z0-9_-]{80,128}$/.test(signature.value)) {
    return fail("invalid_signature_metadata");
  }

  let publicKey;
  try {
    publicKey = await resolvePublicKey(signature.key_id, envelope.issuer, envelope.audience);
  } catch {
    return fail("key_lookup_failed");
  }
  if (!publicKey) return fail("unknown_signing_key");

  const unsigned = { ...envelope };
  delete unsigned.signature;
  let valid = false;
  try {
    const signingPayload = canonicalize(unsigned);
    if (Buffer.byteLength(signingPayload, "utf8") > 65_536) return fail("envelope_too_large");
    const sigBytes = Buffer.from(signature.value, "base64url");
    valid = sigBytes.length === 64 &&
      sigBytes.toString("base64url") === signature.value &&
      verifySignature(null, Buffer.from(signingPayload), publicKey, sigBytes);
  } catch {
    valid = false;
  }
  if (!valid) return fail("invalid_signature");

  let nonceAccepted = false;
  try {
    nonceAccepted = await consumeNonce(envelope.issuer, envelope.nonce, expiresAt);
  } catch {
    return fail("replay_store_unavailable");
  }
  if (!nonceAccepted) return fail("replayed_nonce");

  return {
    ok: true,
    principal: { module: envelope.issuer },
    requestId: envelope.request_id,
    action: {
      name: action.name,
      capability: action.capability,
      requestedRisk: action.risk,
      confirmationReference: action.confirmation_ref ?? null,
    },
  };
}
