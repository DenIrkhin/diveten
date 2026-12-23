import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { exportJWK, generateKeyPair, type KeyLike, SignJWT } from "jose";
import { clearRemoteJWKSetCache } from "../worker/admin/auth.ts";
import { createTestWorker, type TestWorker } from "./helpers/worker.ts";

// An Access issuer as it may look after the switch: its JWKS holds an RSA and an ML-DSA key.
const AUDIENCE = "test-aud";
let rsa: { publicKey: KeyLike; privateKey: KeyLike };
let mldsa: { publicKey: KeyLike; privateKey: KeyLike };
let server: Bun.Server<undefined>;
let issuer: string;

function token(alg: "RS256" | "ML-DSA-65", key: KeyLike): Promise<string> {
  return new SignJWT({ sub: "user-1", email: "owner@example.com" })
    .setProtectedHeader({ alg, kid: alg })
    .setIssuer(issuer)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key);
}

async function status(worker: TestWorker, jwt: string): Promise<number> {
  const res = await worker.fetch("/admin", { headers: { "cf-access-jwt-assertion": jwt } });
  await res.arrayBuffer();
  return res.status;
}

beforeAll(async () => {
  clearRemoteJWKSetCache();
  rsa = await generateKeyPair("RS256");
  mldsa = await generateKeyPair("ML-DSA-65");
  const keys = [
    { ...(await exportJWK(rsa.publicKey)), kid: "RS256", alg: "RS256" },
    { ...(await exportJWK(mldsa.publicKey)), kid: "ML-DSA-65", alg: "ML-DSA-65" },
  ];
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ keys }) });
  issuer = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop();
});

describe("Access token algorithms", () => {
  const options = () => ({
    accessIssuer: issuer,
    accessAud: AUDIENCE,
    ownerEmail: "owner@example.com",
  });

  // An unknown name must neither add an algorithm nor take RS256 away.
  for (const accessMldsaAlg of [undefined, "", "HS256"]) {
    test(`accepts RS256 only when ACCESS_MLDSA_ALG is ${JSON.stringify(accessMldsaAlg)}`, async () => {
      const worker = await createTestWorker({ ...options(), accessMldsaAlg });
      try {
        expect(await status(worker, await token("RS256", rsa.privateKey))).toBe(200);
        expect(await status(worker, await token("ML-DSA-65", mldsa.privateKey))).toBe(401);
      } finally {
        await worker.dispose();
      }
    });
  }

  test("accepts ML-DSA from the issuer's JWKS next to RS256 when configured", async () => {
    const worker = await createTestWorker({ ...options(), accessMldsaAlg: "ML-DSA-65" });
    try {
      expect(await status(worker, await token("ML-DSA-65", mldsa.privateKey))).toBe(200);
      expect(await status(worker, await token("RS256", rsa.privateKey))).toBe(200);
      const stranger = await generateKeyPair("ML-DSA-65");
      expect(await status(worker, await token("ML-DSA-65", stranger.privateKey))).toBe(401);
    } finally {
      await worker.dispose();
    }
  });
});
