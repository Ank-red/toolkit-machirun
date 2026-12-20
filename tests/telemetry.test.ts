import { describe, expect, test } from "bun:test";
import {
  decryptTelemetryBatch,
  encryptTelemetryBatch,
  generateTelemetryKeyPair,
  TELEMETRY_ALGORITHM,
  TelemetryCollector,
} from "../src/core/telemetry.ts";
import type { TelemetryBatchPayload } from "../src/core/types.ts";

describe("telemetry: WebCrypto E2EE 暗号化／復号", () => {
  test("P-256 ECDH + HKDF-SHA256 + AES-256-GCM でラウンドトリップできる", async () => {
    const keyPair = await generateTelemetryKeyPair("key-2026-q4");
    const payload: TelemetryBatchPayload = {
      schemaVersion: 1,
      sessionId: "ephemeral-session-id",
      bucketStartMs: 1_760_000_040_000,
      bucketDurationMs: 60_000,
      samples: [
        { offsetMs: 0, x: 10.5, y: 0, z: -22.3, yawDeg: 90, speedMps: 1.8 },
        { offsetMs: 2_000, x: 18.2, y: 0.5, z: -20.1 },
      ],
    };

    const envelope = await encryptTelemetryBatch(
      payload,
      keyPair.publicKeyConfig,
      { nowMs: 1_760_000_099_123, bucketDurationMs: 60_000 },
    );
    expect(envelope.schemaVersion).toBe(1);
    expect(envelope.algorithm).toBe(TELEMETRY_ALGORITHM);
    expect(envelope.keyId).toBe("key-2026-q4");
    expect(envelope.createdAtBucket).toBe(1_760_000_040_000);

    const decrypted = await decryptTelemetryBatch(
      envelope,
      keyPair.privateKey,
      "key-2026-q4",
    );
    expect(decrypted).toEqual(payload);
  });

  test("keyId 改ざん・暗号文改ざん・別秘密鍵での復号を拒否する", async () => {
    const keyA = await generateTelemetryKeyPair("key-a");
    const keyB = await generateTelemetryKeyPair("key-b");
    const payload: TelemetryBatchPayload = {
      schemaVersion: 1,
      sessionId: "sess-1",
      bucketStartMs: 60_000,
      bucketDurationMs: 60_000,
      samples: [{ offsetMs: 0, x: 1, y: 2, z: 3 }],
    };

    const envelope = await encryptTelemetryBatch(payload, keyA.publicKeyConfig);

    await expect(
      decryptTelemetryBatch(
        { ...envelope, keyId: "key-tampered" },
        keyA.privateKey,
      ),
    ).rejects.toThrow();

    await expect(
      decryptTelemetryBatch(envelope, keyB.privateKey),
    ).rejects.toThrow();

    const tamperedCipher =
      envelope.ciphertextBase64Url.slice(0, -2) +
      (envelope.ciphertextBase64Url.endsWith("AA") ? "BB" : "AA");
    await expect(
      decryptTelemetryBatch(
        { ...envelope, ciphertextBase64Url: tamperedCipher },
        keyA.privateKey,
      ),
    ).rejects.toThrow();
  });
});

describe("telemetry: TelemetryCollector Fail-Closed 契約", () => {
  test("既定 optedIn = false の状態では recordSample() も flush() も完全 No-Op", async () => {
    const keyPair = await generateTelemetryKeyPair("k1");
    let flushedCount = 0;
    const collector = new TelemetryCollector({
      recipientKey: keyPair.publicKeyConfig,
      onFlush: () => {
        flushedCount += 1;
      },
    });

    expect(collector.optedIn).toBe(false);
    expect(
      collector.recordSample({
        timestampMs: 1_000,
        x: 0,
        y: 0,
        z: 0,
        source: "osc",
      }),
    ).toBe(false);
    expect(collector.bufferedCount).toBe(0);
    expect(await collector.flush()).toBeNull();
    expect(flushedCount).toBe(0);
  });

  test("オプトイン時は最小移動距離間引きと時刻丸めを行い、オプトアウトで即破棄する", async () => {
    const keyPair = await generateTelemetryKeyPair("k2");
    const collector = new TelemetryCollector({
      optedIn: true,
      recipientKey: keyPair.publicKeyConfig,
      minDistanceM: 5,
      bucketDurationMs: 60_000,
      sampleTimeStepMs: 1_000,
    });

    expect(
      collector.recordSample({
        timestampMs: 123_456,
        x: 0,
        y: 0,
        z: 0,
        source: "osc",
      }),
    ).toBe(true);
    // 移動距離 2m < 5m のため間引かれる
    expect(
      collector.recordSample({
        timestampMs: 124_456,
        x: 2,
        y: 0,
        z: 0,
        source: "osc",
      }),
    ).toBe(false);
    expect(
      collector.recordSample({
        timestampMs: 126_999,
        x: 10,
        y: 0,
        z: 0,
        source: "osc",
      }),
    ).toBe(true);
    expect(collector.bufferedCount).toBe(2);

    const envelope = await collector.flush();
    expect(envelope).not.toBeNull();
    expect(collector.bufferedCount).toBe(0);

    const decoded = await decryptTelemetryBatch(envelope!, keyPair.privateKey);
    expect(decoded.bucketStartMs).toBe(120_000);
    expect(decoded.samples[0]?.offsetMs).toBe(3_000);
    expect(decoded.samples[1]?.offsetMs).toBe(6_000);
    expect("worldId" in decoded).toBe(false);
    expect("playerName" in decoded).toBe(false);

    // オプトアウト時にバッファが即破棄される
    collector.recordSample({
      timestampMs: 130_000,
      x: 50,
      y: 0,
      z: 0,
      source: "osc",
    });
    expect(collector.bufferedCount).toBe(1);
    collector.setOptedIn(false);
    expect(collector.bufferedCount).toBe(0);
    expect(await collector.flush()).toBeNull();
  });
});
