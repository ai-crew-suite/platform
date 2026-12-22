/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import {
  createHash,
  timingSafeEqual,
  verify,
  X509Certificate,
} from 'node:crypto';
import type { Request } from 'express';
import { TLSSocket } from 'node:tls';
import { rootCertificates } from 'node:tls';
import type { BreakGlassApprovalStore } from '@ai-crew-suite/storage-postgres/broker';
import {
  brokerOperatorAuditEvidence,
  type BrokerAuditHmacConfig,
} from './audit-attribution.js';
import { breakGlassApprovalDeniedRouteError } from './route-errors.js';

/** Cryptographically established mechanism for an initiating operator. */
export type TokenBrokerOperatorAuthMethod = 'mtls' | 'signed-jwt';

/** Verified initiating identity attached to an admin request context. */
export interface TokenBrokerVerifiedOperator {
  readonly operatorId: string;
  readonly authMethod: TokenBrokerOperatorAuthMethod;
  readonly proofRef: string;
}

/** Request authenticator that must return a cryptographically verified identity. */
export type TokenBrokerBreakGlassAuthenticator = (
  request: Request,
) => Promise<TokenBrokerVerifiedOperator | undefined>;

/** Authenticated claims bound into one cryptographic approval artifact. */
export interface BreakGlassApprovalArtifact {
  readonly approvalId: string;
  readonly operatorId: string;
  readonly approverOperatorId: string;
  readonly authMethod: TokenBrokerOperatorAuthMethod;
  readonly actionDigest: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly nonce: string;
}

/** Verification boundary for signed approval artifacts. */
export interface BreakGlassApprovalVerifier {
  verify(
    input: {
      readonly initiator: TokenBrokerVerifiedOperator;
      readonly approverOperatorId: string;
      readonly approvalArtifact: string;
      readonly actionDigest: string;
      readonly now: Date;
      readonly tenantRef?: string;
    },
  ): Promise<BreakGlassApprovalArtifact>;
}

/** Cryptographic parser for an operator-configured approval proof. */
export interface BreakGlassArtifactSignatureVerifier {
  verify(artifact: string): Promise<BreakGlassApprovalArtifact | undefined>;
}

function base64UrlBytes(value: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) return undefined;
  try {
    return Buffer.from(value, 'base64url');
  } catch {
    return undefined;
  }
}

function recordValue(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textClaim(
  value: unknown,
  maximum: number,
): string | undefined {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maximum &&
    value === value.trim()
    ? value
    : undefined;
}

function parseSignedArtifactPayload(
  value: unknown,
): BreakGlassApprovalArtifact | undefined {
  if (!recordValue(value)) {
    return undefined;
  }
  const artifact = value;
  if (!validArtifactShape({
    approvalId: textClaim(artifact['approvalId'], 256) ?? '',
    operatorId: textClaim(artifact['operatorId'], 512) ?? '',
    approverOperatorId:
      textClaim(artifact['approverOperatorId'], 512) ?? '',
    authMethod: artifact['authMethod'] === 'mtls' ||
      artifact['authMethod'] === 'signed-jwt'
      ? artifact['authMethod']
      : 'signed-jwt',
    actionDigest: textClaim(artifact['actionDigest'], 64) ?? '',
    issuedAtUtc: textClaim(artifact['issuedAtUtc'], 64) ?? '',
    expiresAtUtc: textClaim(artifact['expiresAtUtc'], 64) ?? '',
    nonce: textClaim(artifact['nonce'], 256) ?? '',
  })) {
    return undefined;
  }
  const approvalId = textClaim(artifact['approvalId'], 256);
  const operatorId = textClaim(artifact['operatorId'], 512);
  const approverOperatorId = textClaim(
    artifact['approverOperatorId'],
    512,
  );
  const actionDigest = textClaim(artifact['actionDigest'], 64);
  const issuedAtUtc = textClaim(artifact['issuedAtUtc'], 64);
  const expiresAtUtc = textClaim(artifact['expiresAtUtc'], 64);
  const nonce = textClaim(artifact['nonce'], 256);
  const authMethod = artifact['authMethod'];
  if (
    approvalId === undefined ||
    operatorId === undefined ||
    approverOperatorId === undefined ||
    actionDigest === undefined ||
    issuedAtUtc === undefined ||
    expiresAtUtc === undefined ||
    nonce === undefined ||
    (authMethod !== 'mtls' && authMethod !== 'signed-jwt')
  ) {
    return undefined;
  }
  return Object.freeze({
    approvalId,
    operatorId,
    approverOperatorId,
    authMethod,
    actionDigest,
    issuedAtUtc,
    expiresAtUtc,
    nonce,
  });
}

const trustedRoots = Object.freeze(rootCertificates.map(
  certificate => new X509Certificate(certificate),
));

function trustedCertificateChain(
  certificates: readonly X509Certificate[],
): X509Certificate | undefined {
  if (certificates.length < 1 || certificates.length > 8) return undefined;
  for (let index = 0; index < certificates.length - 1; index += 1) {
    const child = certificates[index];
    const parent = certificates[index + 1];
    if (
      child === undefined ||
      parent === undefined ||
      !child.checkIssued(parent) ||
      !child.verify(parent.publicKey)
    ) {
      return undefined;
    }
  }
  const terminal = certificates.at(-1);
  if (terminal === undefined) return undefined;
  const trusted = trustedRoots.find(root =>
    root.raw.equals(terminal.raw),
  );
  return trusted === undefined ? undefined : certificates[0];
}

function certificateChainFromHeader(
  header: Readonly<Record<string, unknown>>,
): readonly X509Certificate[] | undefined {
  const encoded = header['x5c'];
  if (
    !Array.isArray(encoded) ||
    encoded.length < 1 ||
    encoded.length > 8 ||
    !encoded.every(value =>
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 16_384 &&
      /^[A-Za-z0-9+/=]+$/u.test(value)
    )
  ) {
    return undefined;
  }
  const certificates: X509Certificate[] = [];
  for (const value of encoded) {
    try {
      if (typeof value === 'string') {
        certificates.push(new X509Certificate(
          Buffer.from(value, 'base64'),
        ));
      }
    } catch {
      return undefined;
    }
  }
  return certificates;
}

function certificateCommonName(certificate: X509Certificate): string | undefined {
  const match = /(?:^|\n)CN=([^\n]+)/u.exec(certificate.subject);
  return match?.[1];
}

/** Verifies a compact RS256 JWS with the certificate embedded in `x5c`. */
export async function verifyBreakGlassApprovalJws(
  artifact: string,
): Promise<BreakGlassApprovalArtifact | undefined> {
  const parts = artifact.split('.');
  if (parts.length !== 3) return undefined;
  const encodedHeader = parts[0];
  const encodedPayload = parts[1];
  const encodedSignature = parts[2];
  if (
    encodedHeader === undefined ||
    encodedPayload === undefined ||
    encodedSignature === undefined
  ) {
    return undefined;
  }
  const headerBytes = base64UrlBytes(encodedHeader);
  const payloadBytes = base64UrlBytes(encodedPayload);
  const signature = base64UrlBytes(encodedSignature);
  if (
    headerBytes === undefined ||
    payloadBytes === undefined ||
    signature === undefined
  ) {
    return undefined;
  }
  let headerValue: unknown;
  let payloadValue: unknown;
  try {
    headerValue = JSON.parse(headerBytes.toString('utf8'));
    payloadValue = JSON.parse(payloadBytes.toString('utf8'));
  } catch {
    return undefined;
  }
  if (
    !recordValue(headerValue) ||
    headerValue['alg'] !== 'RS256' ||
    textClaim(headerValue['kid'], 256) === undefined
  ) {
    return undefined;
  }
  const chain = certificateChainFromHeader(headerValue);
  if (chain === undefined) return undefined;
  const certificate = trustedCertificateChain(chain);
  if (certificate === undefined) return undefined;
  if (!verify(
    'RSA-SHA256',
    Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8'),
    certificate.publicKey,
    signature,
  )) {
    return undefined;
  }
  const parsedArtifact = parseSignedArtifactPayload(payloadValue);
  if (
    parsedArtifact === undefined ||
    certificateCommonName(certificate) !== parsedArtifact.approverOperatorId
  ) {
    return undefined;
  }
  return parsedArtifact;
}

/** Authenticates one short-lived RS256 operator JWT from a trusted x5c chain. */
export async function authenticateTokenBrokerOperatorSignedJwt(
  request: Request,
): Promise<TokenBrokerVerifiedOperator | undefined> {
  const authorization = request.header('authorization');
  if (
    authorization === undefined ||
    !authorization.startsWith('Bearer ') ||
    authorization.length > 20_000
  ) {
    return undefined;
  }
  const token = authorization.slice('Bearer '.length);
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  const encodedHeader = parts[0];
  const encodedPayload = parts[1];
  const encodedSignature = parts[2];
  if (
    encodedHeader === undefined ||
    encodedPayload === undefined ||
    encodedSignature === undefined
  ) {
    return undefined;
  }
  const headerBytes = base64UrlBytes(encodedHeader);
  const payloadBytes = base64UrlBytes(encodedPayload);
  const signature = base64UrlBytes(encodedSignature);
  if (
    headerBytes === undefined ||
    payloadBytes === undefined ||
    signature === undefined
  ) {
    return undefined;
  }
  let headerValue: unknown;
  let payloadValue: unknown;
  try {
    headerValue = JSON.parse(headerBytes.toString('utf8'));
    payloadValue = JSON.parse(payloadBytes.toString('utf8'));
  } catch {
    return undefined;
  }
  if (
    !recordValue(headerValue) ||
    !recordValue(payloadValue) ||
    headerValue['alg'] !== 'RS256' ||
    textClaim(headerValue['kid'], 256) === undefined
  ) {
    return undefined;
  }
  const chain = certificateChainFromHeader(headerValue);
  if (chain === undefined) return undefined;
  const certificate = trustedCertificateChain(chain);
  if (
    certificate === undefined ||
    !verify(
      'RSA-SHA256',
      Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8'),
      certificate.publicKey,
      signature,
    )
  ) {
    return undefined;
  }
  const operatorId = textClaim(payloadValue['sub'], 512);
  const issuedAt = payloadValue['iat'];
  const expiresAt = payloadValue['exp'];
  const now = Math.floor(Date.now() / 1_000);
  if (
    operatorId === undefined ||
    certificateCommonName(certificate) !== operatorId ||
    payloadValue['authMethod'] !== 'signed-jwt' ||
    typeof issuedAt !== 'number' ||
    !Number.isSafeInteger(issuedAt) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    issuedAt > now ||
    expiresAt <= now ||
    now - issuedAt > 300 ||
    expiresAt - issuedAt > 300
  ) {
    return undefined;
  }
  return Object.freeze({
    operatorId,
    authMethod: 'signed-jwt',
    proofRef: certificate.fingerprint256,
  });
}

/** Authenticates an operator only from a verified TLS client certificate. */
export async function authenticateTokenBrokerOperatorMtls(
  request: Request,
): Promise<TokenBrokerVerifiedOperator | undefined> {
  const socket = request.socket;
  if (!(socket instanceof TLSSocket) || !socket.authorized) return undefined;
  const certificate = socket.getPeerCertificate();
  const commonName = certificate.subject.CN;
  const operatorId = typeof commonName === 'string'
    ? commonName
    : undefined;
  const proofRef = certificate.fingerprint256;
  if (
    operatorId === undefined ||
    operatorId.length === 0 ||
    operatorId.length > 512 ||
    proofRef.length === 0 ||
    proofRef.length > 512
  ) {
    return undefined;
  }
  return Object.freeze({
    operatorId,
    authMethod: 'mtls',
    proofRef,
  });
}

/** Accepts only verified mTLS or a trusted short-lived signed operator JWT. */
export async function authenticateTokenBrokerOperator(
  request: Request,
): Promise<TokenBrokerVerifiedOperator | undefined> {
  return await authenticateTokenBrokerOperatorMtls(request) ??
    await authenticateTokenBrokerOperatorSignedJwt(request);
}

/** Dependencies for the durable, replay-protected approval verifier. */
export interface BreakGlassApprovalVerifierDependencies {
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly approvalStore: BreakGlassApprovalStore;
  readonly signatureVerifier: BreakGlassArtifactSignatureVerifier;
  readonly maximumArtifactAgeMs: number;
}

const requestOperators = new WeakMap<Request, TokenBrokerVerifiedOperator>();

function canonicalOperatorId(value: string): string {
  const points = [...value].length;
  if (
    points < 1 ||
    points > 512 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw breakGlassApprovalDeniedRouteError();
  }
  return value;
}

function sameIdentity(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  if (leftBytes.byteLength !== rightBytes.byteLength) return false;
  return timingSafeEqual(leftBytes, rightBytes);
}

function signedDigest(artifact: string): string {
  if (
    artifact.length === 0 ||
    artifact.length > 16_384 ||
    /[\u0000-\u001f\u007f]/u.test(artifact)
  ) {
    throw breakGlassApprovalDeniedRouteError();
  }
  return createHash('sha256').update(artifact, 'utf8').digest('hex');
}

function validArtifactShape(
  artifact: BreakGlassApprovalArtifact,
): boolean {
  return artifact.approvalId.length > 0 &&
    artifact.approvalId.length <= 256 &&
    artifact.approvalId === artifact.approvalId.trim() &&
    artifact.actionDigest.length === 64 &&
    /^[0-9a-f]{64}$/u.test(artifact.actionDigest) &&
    artifact.nonce.length > 0 &&
    artifact.nonce.length <= 256 &&
    artifact.nonce === artifact.nonce.trim() &&
    (artifact.authMethod === 'mtls' || artifact.authMethod === 'signed-jwt');
}

/** Stores only a verifier-proven operator identity for downstream middleware. */
export function rememberVerifiedOperator(
  request: Request,
  operator: TokenBrokerVerifiedOperator,
): void {
  canonicalOperatorId(operator.operatorId);
  requestOperators.set(request, Object.freeze({ ...operator }));
}

/** Returns the request-local identity without consulting JSON or request headers. */
export function verifiedOperatorForRequest(
  request: Request,
): TokenBrokerVerifiedOperator | undefined {
  return requestOperators.get(request);
}

/** Consumes an approval through the broker-owned anti-replay store. */
export async function consumeBreakGlassApproval(
  store: BreakGlassApprovalStore,
  input: {
    readonly tenantRef: string;
    readonly approvalArtifact: string;
    readonly artifact: BreakGlassApprovalArtifact;
    readonly now: Date;
  },
): Promise<void> {
  const result = await store.consume({
    tenantRef: input.tenantRef ?? '',
    approvalId: input.artifact.approvalId,
    nonce: input.artifact.nonce,
    signedArtifactDigest: signedDigest(input.approvalArtifact),
    nowUtc: input.now.toISOString(),
  });
  if (result !== 'consumed') throw breakGlassApprovalDeniedRouteError();
}

/** Creates the operator-configured signature, store, and replay verifier. */
export function createBreakGlassApprovalVerifier(
  dependencies: BreakGlassApprovalVerifierDependencies,
): BreakGlassApprovalVerifier {
  if (
    !Number.isSafeInteger(dependencies.maximumArtifactAgeMs) ||
    dependencies.maximumArtifactAgeMs < 1 ||
    dependencies.maximumArtifactAgeMs > 3_600_000
  ) {
    throw new TypeError('Break-glass approval age policy is invalid');
  }
  return Object.freeze({
    verify: async (
      input: Parameters<BreakGlassApprovalVerifier['verify']>[0],
    ) => {
      const operatorId = canonicalOperatorId(input.initiator.operatorId);
      const approverOperatorId = canonicalOperatorId(input.approverOperatorId);
      if (sameIdentity(operatorId, approverOperatorId)) {
        throw breakGlassApprovalDeniedRouteError();
      }
      const digest = signedDigest(input.approvalArtifact);
      const artifact = await dependencies.signatureVerifier.verify(
        input.approvalArtifact,
      );
      if (
        artifact === undefined ||
        !validArtifactShape(artifact) ||
        !sameIdentity(canonicalOperatorId(artifact.operatorId), operatorId) ||
        !sameIdentity(
          canonicalOperatorId(artifact.approverOperatorId),
          approverOperatorId,
        ) ||
        artifact.authMethod !== input.initiator.authMethod ||
        !sameIdentity(artifact.actionDigest, input.actionDigest)
      ) {
        throw breakGlassApprovalDeniedRouteError();
      }
      const issuedAt = Date.parse(artifact.issuedAtUtc);
      const expiresAt = Date.parse(artifact.expiresAtUtc);
      const now = input.now.getTime();
      if (
        !Number.isFinite(issuedAt) ||
        !Number.isFinite(expiresAt) ||
        issuedAt > now ||
        expiresAt <= now ||
        now - issuedAt > dependencies.maximumArtifactAgeMs ||
        expiresAt - issuedAt > dependencies.maximumArtifactAgeMs
      ) {
        throw breakGlassApprovalDeniedRouteError();
      }
      const evidence = brokerOperatorAuditEvidence(
        dependencies.auditHmac,
        operatorId,
        approverOperatorId,
      );
      const stored = await dependencies.approvalStore.lookupFresh({
        tenantRef: input.tenantRef ?? '',
        approvalId: artifact.approvalId,
        signedArtifactDigest: digest,
        actionDigest: input.actionDigest,
        operatorHash: evidence.operatorHash,
        approverOperatorHash: evidence.approverOperatorHash,
        nowUtc: input.now.toISOString(),
      });
      if (
        stored === undefined ||
        !sameIdentity(stored.nonce, artifact.nonce) ||
        stored.revokedAtUtc !== null ||
        stored.consumedAtUtc !== null ||
        !sameIdentity(stored.actionDigest, input.actionDigest)
      ) {
        throw breakGlassApprovalDeniedRouteError();
      }
      return Object.freeze({ ...artifact });
    },
  });
}
