import { describe, expect, test } from "bun:test";
import { PositionTracker } from "../src/core/position.ts";
import {
  decryptTelemetryBatch,
  DEFAULT_BUCKET_DURATION_MS,
  DEFAULT_MAX_BUFFER_SIZE,
  DEFAULT_MAX_SAMPLES_PER_BATCH,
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

  test("既定バッファ上限は 60000 件・5 分バケット・1500 件分割で、時刻逆行時は直前サンプル時刻へ単調非減少クランプする", () => {
    expect(DEFAULT_MAX_BUFFER_SIZE).toBe(60_000);
    expect(DEFAULT_BUCKET_DURATION_MS).toBe(300_000);
    expect(DEFAULT_MAX_SAMPLES_PER_BATCH).toBe(1_500);
    const collector = new TelemetryCollector({
      optedIn: true,
      minDistanceM: 5,
      bucketDurationMs: 60_000,
      sampleTimeStepMs: 1_000,
    });

    expect(
      collector.recordSample({
        timestampMs: 70_500,
        x: 0,
        y: 0,
        z: 0,
        source: "osc",
      }),
    ).toBe(true);
    // 微小逆行（68_000 -> 70_500 にクランプ）
    expect(
      collector.recordSample({
        timestampMs: 68_000,
        x: 10,
        y: 0,
        z: 0,
        source: "osc",
      }),
    ).toBe(true);

    const batches = collector.peekPendingBatches();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.payload.bucketStartMs).toBe(60_000);
    expect(batches[0]?.payload.samples.map((s) => s.offsetMs)).toEqual([
      10_000, 10_000,
    ]);
  });

  test("180 秒連続走行を 3 バケットに分割し、境界アンカー共有と offsetMs 範囲を厳密保証する", () => {
    const collector = new TelemetryCollector({
      optedIn: true,
      minDistanceM: 5,
      bucketDurationMs: 60_000,
      sampleTimeStepMs: 1_000,
    });

    // 0s..170s まで 10s 間隔で 18 点（各区間移動距離 20m <= 45m）
    for (let i = 0; i < 18; i += 1) {
      expect(
        collector.recordSample({
          timestampMs: i * 10_000,
          x: i * 20,
          y: 0,
          z: 0,
          source: "gps",
        }),
      ).toBe(true);
    }

    const batches = collector.peekPendingBatches();
    expect(batches).toHaveLength(3);
    expect(batches.map((b) => b.payload.bucketStartMs)).toEqual([
      0, 60_000, 120_000,
    ]);
    expect(batches.map((b) => b.consumedCount)).toEqual([6, 6, 6]);

    // バケット 0 はアンカーなし 6 点、バケット 1/2 は直前最終点を offsetMs: 0 で複製して 7 点
    expect(batches[0]?.payload.samples).toHaveLength(6);
    expect(batches[1]?.payload.samples).toHaveLength(7);
    expect(batches[1]?.payload.samples[0]).toMatchObject({
      offsetMs: 0,
      x: 100,
    });
    expect(batches[1]?.payload.samples[1]).toMatchObject({
      offsetMs: 0,
      x: 120,
    });
    expect(batches[2]?.payload.samples).toHaveLength(7);
    expect(batches[2]?.payload.samples[0]).toMatchObject({
      offsetMs: 0,
      x: 220,
    });

    for (const batch of batches) {
      for (const s of batch.payload.samples) {
        expect(s.offsetMs).toBeGreaterThanOrEqual(0);
        expect(s.offsetMs).toBeLessThan(60_000);
      }
    }

    // 先頭バケットのみ確定消費しても、次バケットに #lastCommittedSample アンカーが維持される
    collector.commitBatch(batches[0]!.consumedCount);
    const remaining = collector.peekPendingBatches();
    expect(remaining).toHaveLength(2);
    expect(remaining[0]?.payload.bucketStartMs).toBe(60_000);
    expect(remaining[0]?.payload.samples[0]).toMatchObject({
      offsetMs: 0,
      x: 100,
    });
    expect(remaining[0]?.consumedCount).toBe(6);

    // clear() で #lastCommittedSample も破棄される
    collector.clear();
    collector.recordSample({
      timestampMs: 65_000,
      x: 110,
      y: 0,
      z: 0,
      source: "gps",
    });
    const afterClear = collector.peekPendingBatches();
    expect(afterClear[0]?.payload.samples).toHaveLength(1);
  });

  test("非連続走行（時間差 > 30s または距離 > 45m）では境界アンカーを付与しない", () => {
    const collector = new TelemetryCollector({
      optedIn: true,
      minDistanceM: 5,
      bucketDurationMs: 60_000,
    });

    collector.recordSample({
      timestampMs: 20_000,
      x: 0,
      y: 0,
      z: 0,
      source: "gps",
    });
    // 時間差 45_000ms > 30_000ms
    collector.recordSample({
      timestampMs: 65_000,
      x: 10,
      y: 0,
      z: 0,
      source: "gps",
    });
    // 距離 60m > 45m（時間差 60_000ms も超過だが近接時刻ケースを別で確認）
    collector.recordSample({
      timestampMs: 119_000,
      x: 20,
      y: 0,
      z: 0,
      source: "gps",
    });
    collector.recordSample({
      timestampMs: 121_000,
      x: 70,
      y: 0,
      z: 0,
      source: "gps",
    });

    const batches = collector.peekPendingBatches();
    expect(batches).toHaveLength(3);
    expect(batches[1]?.payload.samples).toHaveLength(2);
    expect(batches[2]?.payload.samples).toHaveLength(1);
    expect(batches[2]?.payload.samples[0]?.x).toBe(70);
  });

  test("shift() 発生時も残存実サンプルから bucketStartMs を算出し、flush 失敗時はバッファを保持する", async () => {
    const keyPair = await generateTelemetryKeyPair("k-retry");
    let failOnFlush = true;
    let receivedCount = 0;
    const collector = new TelemetryCollector({
      optedIn: true,
      recipientKey: keyPair.publicKeyConfig,
      maxBufferSize: 2,
      minDistanceM: 5,
      bucketDurationMs: 60_000,
      onFlush: () => {
        if (failOnFlush) {
          throw new Error("送信エラー");
        }
        receivedCount += 1;
      },
    });

    collector.recordSample({
      timestampMs: 10_000,
      x: 0,
      y: 0,
      z: 0,
      source: "osc",
    });
    collector.recordSample({
      timestampMs: 70_000,
      x: 10,
      y: 0,
      z: 0,
      source: "osc",
    });
    // maxBufferSize=2 のため先頭 10_000ms が shift() される
    collector.recordSample({
      timestampMs: 80_000,
      x: 20,
      y: 0,
      z: 0,
      source: "osc",
    });

    expect(collector.bufferedCount).toBe(2);
    expect(collector.peekPendingBatches()[0]?.payload.bucketStartMs).toBe(
      60_000,
    );

    await expect(collector.flush()).rejects.toThrow("送信エラー");
    expect(collector.bufferedCount).toBe(2);

    failOnFlush = false;
    const envelope = await collector.flush();
    expect(envelope).not.toBeNull();
    expect(receivedCount).toBe(1);
    expect(collector.bufferedCount).toBe(0);

    // drainPayload() 互換確認と #lastCommittedSample 更新
    collector.recordSample({
      timestampMs: 90_000,
      x: 30,
      y: 0,
      z: 0,
      source: "osc",
    });
    const drained = collector.drainPayload();
    expect(drained?.samples).toHaveLength(1);
    expect(collector.bufferedCount).toBe(0);
    collector.recordSample({
      timestampMs: 120_000,
      x: 35,
      y: 0,
      z: 0,
      source: "osc",
    });
    const nextAfterDrain = collector.peekPendingBatches();
    expect(nextAfterDrain[0]?.payload.samples[0]).toMatchObject({
      offsetMs: 0,
      x: 30,
    });
  });

  test("非同期 flush() 中の shift() 競合で未送信サンプルを誤削除せず、yawDeg を 0.1° 単位で正規化する", async () => {
    const keyPair = await generateTelemetryKeyPair("k-seq");
    let releaseFlush!: () => void;
    const flushedPayloads: TelemetryBatchPayload[] = [];
    const collector = new TelemetryCollector({
      optedIn: true,
      recipientKey: keyPair.publicKeyConfig,
      maxBufferSize: 2,
      minDistanceM: 1,
      bucketDurationMs: 60_000,
      onFlush: async (env) => {
        flushedPayloads.push(
          await decryptTelemetryBatch(env, keyPair.privateKey),
        );
        await new Promise<void>((resolve) => {
          releaseFlush = resolve;
        });
      },
    });

    collector.recordSample({
      timestampMs: 10_000,
      x: 0,
      y: 0,
      z: 0,
      yawDeg: 359.96,
      source: "osc",
    });
    collector.recordSample({
      timestampMs: 20_000,
      x: 10,
      y: 0,
      z: 0,
      yawDeg: 123.45,
      source: "osc",
    });

    const flushPromise = collector.flush();
    // 暗号化・送信完了待ち中に新サンプルが 2 件到着して先頭 2 件を追い出す
    await Bun.sleep(20);
    collector.recordSample({
      timestampMs: 30_000,
      x: 20,
      y: 0,
      z: 0,
      source: "osc",
    });
    collector.recordSample({
      timestampMs: 40_000,
      x: 30,
      y: 0,
      z: 0,
      source: "osc",
    });
    releaseFlush();
    await flushPromise;

    expect(flushedPayloads[0]?.samples[0]?.yawDeg).toBe(0);
    expect(flushedPayloads[0]?.samples[1]?.yawDeg).toBe(123.5);
    // 送信済みサンプルはすでに shift() 済みのため、新しい未送信 2 件は 1 件も消えない
    expect(collector.bufferedCount).toBe(2);
    const remaining = collector.peekPendingBatches();
    expect(remaining[0]?.payload.samples.map((s) => s.x)).toEqual([20, 30]);
  });

  test("motionHint の vehicle / foot のみ伝播し、不正値・未指定は省略する", async () => {
    const keyPair = await generateTelemetryKeyPair("k-motion");
    const collector = new TelemetryCollector({
      optedIn: true,
      recipientKey: keyPair.publicKeyConfig,
      minDistanceM: 1,
      bucketDurationMs: 60_000,
    });

    collector.recordSample({
      timestampMs: 60_000,
      x: 0,
      y: 0,
      z: 0,
      source: "gps",
      motionHint: "vehicle",
    });
    collector.recordSample({
      timestampMs: 65_000,
      x: 10,
      y: 0,
      z: 0,
      source: "gps",
      motionHint: "foot",
    });
    collector.recordSample({
      timestampMs: 70_000,
      x: 20,
      y: 0,
      z: 0,
      source: "gps",
      motionHint: "bicycle" as unknown as "vehicle",
    });
    collector.recordSample({
      timestampMs: 75_000,
      x: 30,
      y: 0,
      z: 0,
      source: "gps",
    });

    const envelope = await collector.flush();
    expect(envelope).not.toBeNull();
    const decoded = await decryptTelemetryBatch(envelope!, keyPair.privateKey);
    expect(decoded.samples).toHaveLength(4);
    expect(decoded.samples[0]?.motionHint).toBe("vehicle");
    expect(decoded.samples[1]?.motionHint).toBe("foot");
    expect("motionHint" in (decoded.samples[2] ?? {})).toBe(false);
    expect("motionHint" in (decoded.samples[3] ?? {})).toBe(false);
  });

  test("既定設定で 100ms 粒度・0.01m 座標丸め・0.1° ヨー角丸めを行う", () => {
    const collector = new TelemetryCollector({ optedIn: true });
    collector.recordSample({
      timestampMs: 300_250,
      x: 1.236,
      y: 2.344,
      z: -3.456,
      yawDeg: 180.26,
      source: "osc",
    });
    collector.recordSample({
      timestampMs: 300_490,
      x: 5.004,
      y: 2.344,
      z: -3.456,
      yawDeg: 359.84,
      source: "osc",
    });

    const batch = collector.peekPendingBatches()[0]?.payload;
    expect(batch?.bucketStartMs).toBe(300_000);
    expect(batch?.samples).toEqual([
      { offsetMs: 200, x: 1.24, y: 2.34, z: -3.46, yawDeg: 180.3 },
      { offsetMs: 400, x: 5, y: 2.34, z: -3.46, yawDeg: 359.8 },
    ]);
  });

  test("同一バケット内で maxSamplesPerBatch を超える大量サンプルを連続アンカー付きでサブバッチ分割する", () => {
    const collector = new TelemetryCollector({
      optedIn: true,
      minDistanceM: 5,
      maxSamplesPerBatch: 3,
    });
    for (let i = 0; i < 7; i += 1) {
      expect(
        collector.recordSample({
          timestampMs: 1_000 + i * 1_000,
          x: i * 10,
          y: 0,
          z: 0,
          source: "osc",
        }),
      ).toBe(true);
    }
    const batches = collector.peekPendingBatches();
    expect(batches).toHaveLength(3);
    expect(batches.map((b) => b.consumedCount)).toEqual([3, 3, 1]);
    // 1 バッチ目: 実サンプル 3 点、2 バッチ目: 前バッチ末尾アンカー + 実 3 点 = 4 点、3 バッチ目: アンカー + 実 1 点 = 2 点
    expect(batches[0]?.payload.samples.map((s) => s.x)).toEqual([0, 10, 20]);
    expect(batches[1]?.payload.samples.map((s) => s.x)).toEqual([
      20, 30, 40, 50,
    ]);
    expect(batches[2]?.payload.samples.map((s) => s.x)).toEqual([50, 60]);
  });

  test("適応型サンプリングは直線を間引きつつ交差点の角頂点を 3D 弦横ズレで確定記録する", () => {
    const collector = new TelemetryCollector({ optedIn: true });
    // (0,0) -> (3,0) 直進（ベース 3.5m 未満なので中間点は保留）
    expect(
      collector.recordSample({
        timestampMs: 60_000,
        x: 0,
        y: 0,
        z: 0,
        motionHint: "vehicle",
        source: "osc",
      }),
    ).toBe(true);
    expect(
      collector.recordSample({
        timestampMs: 60_200,
        x: 1.5,
        y: 0,
        z: 0,
        motionHint: "vehicle",
        source: "osc",
      }),
    ).toBe(false);
    expect(
      collector.recordSample({
        timestampMs: 60_400,
        x: 3.0,
        y: 0,
        z: 0,
        motionHint: "vehicle",
        source: "osc",
      }),
    ).toBe(false);
    // (3,0) で 90° 曲がり (3, 1.0) へ進行 -> 角頂点 (3,0) と現在点 (3,1) が記録される
    expect(
      collector.recordSample({
        timestampMs: 60_600,
        x: 3.0,
        y: 0,
        z: 1.0,
        motionHint: "vehicle",
        source: "osc",
      }),
    ).toBe(true);

    const samples = collector.peekPendingBatches()[0]?.payload.samples ?? [];
    expect(samples.map((s) => [s.x, s.z])).toEqual([
      [0, 0],
      [3, 0],
      [3, 1],
    ]);
  });

  test("鉛直段差・移動モード遷移・徒歩 2m 間隔・徒歩上限付き滞留を記録し車両停車では滞留記録しない", () => {
    const collector = new TelemetryCollector({ optedIn: true });

    // 1. 車両走行開始
    expect(
      collector.recordSample({
        timestampMs: 60_000,
        x: 0,
        y: 1.2,
        z: 0,
        motionHint: "vehicle",
        source: "osc",
      }),
    ).toBe(true);

    // 2. 車両停車（6 秒経過・移動 0.1m）-> 滞留記録されない
    expect(
      collector.recordSample({
        timestampMs: 66_000,
        x: 0.1,
        y: 1.2,
        z: 0,
        motionHint: "vehicle",
        source: "osc",
      }),
    ).toBe(false);

    // 3. 乗降段差（水平 0.8m・鉛直 -0.45m）-> 5m 未満でも即記録
    expect(
      collector.recordSample({
        timestampMs: 66_500,
        x: 0.8,
        y: 0.75,
        z: 0,
        motionHint: "vehicle",
        source: "osc",
      }),
    ).toBe(true);

    // 4. モード遷移（vehicle -> foot、距離 0.2m）-> 境界アンカーとして即記録（滞留 1 点目）
    expect(
      collector.recordSample({
        timestampMs: 67_000,
        x: 1.0,
        y: 0.75,
        z: 0,
        motionHint: "foot",
        source: "osc",
      }),
    ).toBe(true);

    // 5. 徒歩滞留（半径 2.5m 以内で 3 秒ごとに最大 3 点まで記録、4 点目は抑止）
    expect(
      collector.recordSample({
        timestampMs: 68_500,
        x: 1.1,
        y: 0.75,
        z: 0.1,
        motionHint: "foot",
        source: "osc",
      }),
    ).toBe(false);
    expect(
      collector.recordSample({
        timestampMs: 70_000,
        x: 1.1,
        y: 0.75,
        z: 0.1,
        motionHint: "foot",
        source: "osc",
      }),
    ).toBe(true);
    expect(
      collector.recordSample({
        timestampMs: 73_000,
        x: 1.2,
        y: 0.75,
        z: 0.1,
        motionHint: "foot",
        source: "osc",
      }),
    ).toBe(true);
    expect(
      collector.recordSample({
        timestampMs: 77_000,
        x: 1.2,
        y: 0.75,
        z: 0.2,
        motionHint: "foot",
        source: "osc",
      }),
    ).toBe(false);

    // 6. 徒歩 2.0m 移動 -> 車両基準(3.5m)より短い 2.0m で記録される
    expect(
      collector.recordSample({
        timestampMs: 79_000,
        x: 3.3,
        y: 0.75,
        z: 0.1,
        motionHint: "foot",
        source: "osc",
      }),
    ).toBe(true);

    expect(collector.bufferedCount).toBe(6);
  });

  test("PositionTracker 経由の rawYawDeg と vehicleScore 要約フィールドを後方互換のまま E2EE 保持する", async () => {
    const keyPair = await generateTelemetryKeyPair("k-summary");
    const tracker = new PositionTracker();
    const collector = new TelemetryCollector({
      optedIn: true,
      recipientKey: keyPair.publicKeyConfig,
      minDistanceM: 3,
    });

    // 北向き走行（CoG=0°）に対しカメラ yaw=180° で較正させ、yawDeg(補正後) と rawYawDeg(生向き) の分離を検証
    for (let i = 0; i <= 15; i += 1) {
      const snap = tracker.pushSample({
        timestampMs: 60_000 + i * 100,
        x: 0,
        y: 0,
        z: i * 0.5,
        yawDeg: 180.24,
        pitchDeg: 0.5,
        rollDeg: -0.2,
        motionHint: "vehicle",
        vehicleScore: 0.546,
        source: "osc",
      });
      collector.recordSample(snap);
    }

    const envelope = await collector.flush();
    expect(envelope).not.toBeNull();
    const decoded = await decryptTelemetryBatch(envelope!, keyPair.privateKey);
    const last = decoded.samples.at(-1)!;
    expect(last.rawYawDeg).toBe(180.2);
    expect(last.yawDeg).toBeCloseTo(0, 0);
    expect(last.vehicleScore).toBe(0.55);
  });
});
