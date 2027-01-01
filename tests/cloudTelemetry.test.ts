import { afterEach, describe, expect, test } from "bun:test";
import {
  CloudTelemetrySender,
  DEFAULT_FLUSH_INTERVAL_MS,
  DEFAULT_FLUSH_THRESHOLD_COUNT,
  DEFAULT_PUBLIC_KEY_CACHE_TTL_MS,
} from "../src/core/cloud.ts";
import { generateTelemetryKeyPair } from "../src/core/telemetry.ts";
import type { PlainTelemetryBatchV1 } from "../src/core/types.ts";

const ENDPOINT_URL = "https://telemetry.example.test/v1/telemetry";
const PUBKEY_URL = "https://telemetry.example.test/v1/telemetry/public-key";
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("cloudTelemetry: 非破壊送信・バケット分割リトライ・タイムアウト", () => {
  test("公開鍵取得失敗（非 2xx・不正 JSON・例外・null）ではバッファを保持し次回成功時に全件送信する", async () => {
    const errors: unknown[] = [];
    const sent: PlainTelemetryBatchV1[] = [];
    const signals: Array<AbortSignal | null | undefined> = [];
    let mode: "http-503" | "bad-json" | "network-error" | "ok" = "http-503";

    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      signals.push(init?.signal);
      if (url === PUBKEY_URL) {
        if (mode === "http-503") {
          return new Response("unavailable", { status: 503 });
        }
        if (mode === "bad-json") {
          return new Response("{broken", { status: 200 });
        }
        if (mode === "network-error") {
          throw new Error("network down");
        }
        return new Response(
          JSON.stringify({ enabled: true, recipientKey: null }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      sent.push(JSON.parse(String(init?.body)) as PlainTelemetryBatchV1);
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const sender = new CloudTelemetrySender({
      endpointUrl: ENDPOINT_URL,
      publicKeyUrl: PUBKEY_URL,
      requireEncryption: false,
      onError: (err) => errors.push(err),
    });
    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 60_000,
      x: 0,
      y: 0,
      z: 0,
      source: "gps",
    });
    sender.recordSample({
      timestampMs: 70_000,
      x: 15,
      y: 0,
      z: 0,
      source: "gps",
    });

    expect(await sender.flush()).toBe(false);
    expect(sender.bufferedCount).toBe(2);

    mode = "bad-json";
    expect(await sender.flush()).toBe(false);
    expect(sender.bufferedCount).toBe(2);

    mode = "network-error";
    expect(await sender.flush()).toBe(false);
    expect(sender.bufferedCount).toBe(2);

    expect(errors).toHaveLength(3);
    expect(sent).toHaveLength(0);

    mode = "ok";
    expect(await sender.flush()).toBe(true);
    expect(sender.bufferedCount).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.payload.samples).toHaveLength(2);
    expect(signals.every((sig) => sig instanceof AbortSignal)).toBe(true);
    sender.dispose();
  });

  test("POST 途中失敗時は成功バッチのみ消費し、残りをアンカー付きで次回再送する", async () => {
    const errors: unknown[] = [];
    const sent: PlainTelemetryBatchV1[] = [];
    let attempt = 0;

    const sender = new CloudTelemetrySender({
      endpointUrl: ENDPOINT_URL,
      publicKeyUrl: PUBKEY_URL,
      requireEncryption: false,
      collectorOptions: {
        bucketDurationMs: 60_000,
      },
      fetchPubKeyFn: async () => ({ enabled: true, recipientKey: null }),
      postBatchFn: async (_url, bodyJson) => {
        attempt += 1;
        if (attempt === 2) {
          throw new Error("timeout");
        }
        sent.push(JSON.parse(bodyJson) as PlainTelemetryBatchV1);
      },
      onError: (err) => errors.push(err),
    });
    sender.setEnabled(true);

    // 3 バケット分（0s, 50s, 60s, 110s, 120s）連続走行
    const points = [
      { t: 0, x: 0 },
      { t: 50_000, x: 10 },
      { t: 60_000, x: 20 },
      { t: 110_000, x: 30 },
      { t: 120_000, x: 40 },
    ];
    for (const pt of points) {
      sender.recordSample({
        timestampMs: pt.t,
        x: pt.x,
        y: 0,
        z: 0,
        source: "gps",
      });
    }
    expect(sender.bufferedCount).toBe(5);

    // 1 バケット目成功・2 バケット目失敗 -> 先頭 2 件のみ消費され残り 3 件保持
    expect(await sender.flush()).toBe(false);
    expect(errors).toHaveLength(1);
    expect(sender.bufferedCount).toBe(3);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.payload.bucketStartMs).toBe(0);

    // リトライ時は #flushing が解除されており、2/3 バケット目がアンカー付きで全件送信される
    expect(await sender.flush()).toBe(true);
    expect(sender.bufferedCount).toBe(0);
    expect(sent).toHaveLength(3);
    expect(sent[1]?.payload.bucketStartMs).toBe(60_000);
    expect(sent[1]?.payload.samples[0]).toMatchObject({ offsetMs: 0, x: 10 });
    expect(sent[2]?.payload.bucketStartMs).toBe(120_000);
    expect(sent[2]?.payload.samples[0]).toMatchObject({ offsetMs: 0, x: 30 });
    sender.dispose();
  });

  test("defaultPostBatch の HTTP 非 2xx と fetchPubKeyFn null 応答でもバッファが失われない", async () => {
    const errors: unknown[] = [];
    let postFail = true;
    const signals: Array<AbortSignal | null | undefined> = [];

    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      signals.push(init?.signal);
      if (url === PUBKEY_URL) {
        return new Response(
          JSON.stringify({ enabled: true, recipientKey: null }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return postFail
        ? new Response("error", { status: 502 })
        : new Response("ok", { status: 200 });
    }) as typeof fetch;

    const sender = new CloudTelemetrySender({
      endpointUrl: ENDPOINT_URL,
      publicKeyUrl: PUBKEY_URL,
      requireEncryption: false,
      onError: (err) => errors.push(err),
    });
    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 120_000,
      x: 5,
      y: 0,
      z: 5,
      source: "manual",
    });

    expect(await sender.flush()).toBe(false);
    expect(sender.bufferedCount).toBe(1);
    expect(errors).toHaveLength(1);

    postFail = false;
    expect(await sender.flush()).toBe(true);
    expect(sender.bufferedCount).toBe(0);
    expect(signals.every((sig) => sig instanceof AbortSignal)).toBe(true);
    sender.dispose();

    const nullKeySender = new CloudTelemetrySender({
      endpointUrl: ENDPOINT_URL,
      publicKeyUrl: PUBKEY_URL,
      fetchPubKeyFn: async () => null,
      postBatchFn: async () => {
        throw new Error("should not be called");
      },
      onError: (err) => errors.push(err),
    });
    nullKeySender.setEnabled(true);
    nullKeySender.recordSample({
      timestampMs: 180_000,
      x: 10,
      y: 0,
      z: 10,
      source: "manual",
    });
    expect(await nullKeySender.flush()).toBe(false);
    expect(nullKeySender.bufferedCount).toBe(1);
    nullKeySender.dispose();
  });

  test("setSuspendedByPeer(true) でオプトイン状態を保ったまま重複収集・送信を休止し、解除後に自動再開する", async () => {
    const sent: PlainTelemetryBatchV1[] = [];
    const bufferCounts: number[] = [];
    const sender = new CloudTelemetrySender({
      endpointUrl: ENDPOINT_URL,
      publicKeyUrl: PUBKEY_URL,
      autoFlush: false,
      requireEncryption: false,
      fetchPubKeyFn: async () => ({ enabled: true, recipientKey: null }),
      postBatchFn: async (_url, bodyJson) => {
        sent.push(JSON.parse(bodyJson) as PlainTelemetryBatchV1);
      },
      onBufferChange: (count) => bufferCounts.push(count),
    });

    sender.setEnabled(true);
    expect(sender.enabled).toBe(true);
    expect(sender.suspendedByPeer).toBe(false);
    expect(
      sender.recordSample({
        timestampMs: 60_000,
        x: 0,
        y: 0,
        z: 0,
        source: "osc",
      }),
    ).toBe(true);
    expect(sender.bufferedCount).toBe(1);

    // 他アプリが送信オーナーになったため待機へ遷移
    sender.setSuspendedByPeer(true);
    expect(sender.enabled).toBe(true);
    expect(sender.suspendedByPeer).toBe(true);
    expect(sender.bufferedCount).toBe(0);
    expect(
      sender.recordSample({
        timestampMs: 65_000,
        x: 20,
        y: 0,
        z: 0,
        source: "osc",
      }),
    ).toBe(false);
    expect(await sender.flushWithStatus()).toEqual({
      status: "standby",
      sentBatches: 0,
      rejectedBatches: 0,
    });
    expect(sent).toHaveLength(0);

    // オーナー終了に伴い自アプリが昇格して再開
    sender.setSuspendedByPeer(false);
    expect(sender.suspendedByPeer).toBe(false);
    expect(
      sender.recordSample({
        timestampMs: 70_000,
        x: 30,
        y: 0,
        z: 0,
        source: "osc",
      }),
    ).toBe(true);
    const res = await sender.flushWithStatus();
    expect(res.status).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(bufferCounts.at(-1)).toBe(0);
    sender.dispose();
  });

  test("送信進行中に setSuspendedByPeer(true) で中断された場合は status: 'standby' を返す", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    const sender = new CloudTelemetrySender({
      endpointUrl: ENDPOINT_URL,
      publicKeyUrl: PUBKEY_URL,
      autoFlush: false,
      requireEncryption: false,
      fetchPubKeyFn: async () => {
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
        return { enabled: true, recipientKey: null };
      },
      postBatchFn: async () => {},
    });

    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 60_000,
      x: 1,
      y: 0,
      z: 1,
      source: "osc",
    });

    const flushPromise = sender.flushWithStatus();
    await Bun.sleep(10);
    sender.setSuspendedByPeer(true);
    gate.release?.();

    const result = await flushPromise;
    expect(result.status).toBe("standby");
    sender.dispose();
  });

  test("flushThresholdCount 到達で定期タイマーを待たず自動早期フラッシュし、失敗時はクールダウンで連投しない", async () => {
    const sent: PlainTelemetryBatchV1[] = [];
    let shouldFail = false;
    let postAttempts = 0;

    const sender = new CloudTelemetrySender({
      endpointUrl: ENDPOINT_URL,
      publicKeyUrl: PUBKEY_URL,
      autoFlush: true,
      flushIntervalMs: 600_000,
      flushThresholdCount: 3,
      requireEncryption: false,
      fetchPubKeyFn: async () => ({ enabled: true, recipientKey: null }),
      postBatchFn: async (_url, bodyJson) => {
        postAttempts += 1;
        if (shouldFail) {
          throw new Error("temporary network error");
        }
        sent.push(JSON.parse(bodyJson) as PlainTelemetryBatchV1);
      },
    });

    sender.setEnabled(true);
    for (let i = 0; i < 3; i += 1) {
      sender.recordSample({
        timestampMs: 60_000 + i * 1_000,
        x: i * 10,
        y: 0,
        z: 0,
        source: "osc",
      });
    }
    await Bun.sleep(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.payload.samples).toHaveLength(3);
    expect(sender.bufferedCount).toBe(0);

    // 失敗時はクールダウンにより後続サンプルごとの連続リトライ嵐を抑止する
    shouldFail = true;
    for (let i = 3; i < 8; i += 1) {
      sender.recordSample({
        timestampMs: 60_000 + i * 1_000,
        x: i * 10,
        y: 0,
        z: 0,
        source: "osc",
      });
      await Bun.sleep(5);
    }
    expect(postAttempts).toBe(2);
    expect(sender.bufferedCount).toBe(5);
    sender.dispose();
  });

  test("公開鍵の 6 時間インメモリキャッシュと 60KB 超時の keepalive 自動抑止が機能する", async () => {
    expect(DEFAULT_FLUSH_INTERVAL_MS).toBe(300_000);
    expect(DEFAULT_FLUSH_THRESHOLD_COUNT).toBe(1_500);
    expect(DEFAULT_PUBLIC_KEY_CACHE_TTL_MS).toBe(21_600_000);

    const keyPair = await generateTelemetryKeyPair("k-cache-1");
    let pubKeyFetchCount = 0;
    const receivedKeepalives: Array<boolean | undefined> = [];

    const sender = new CloudTelemetrySender({
      endpointUrl: ENDPOINT_URL,
      publicKeyUrl: PUBKEY_URL,
      autoFlush: false,
      collectorOptions: {
        minDistanceM: 1,
      },
      fetchPubKeyFn: async () => {
        pubKeyFetchCount += 1;
        return { enabled: true, recipientKey: keyPair.publicKeyConfig };
      },
      postBatchFn: async (_url, _bodyJson, opts) => {
        receivedKeepalives.push(opts?.keepalive);
      },
    });

    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 1_000,
      x: 0,
      y: 0,
      z: 0,
      source: "osc",
    });
    expect((await sender.flushWithStatus({ keepalive: true })).status).toBe(
      "sent",
    );
    expect(pubKeyFetchCount).toBe(1);
    expect(receivedKeepalives[0]).toBe(true);

    // 2 回目の大量バッチ（> 60KB）では公開鍵がメモリキャッシュから再利用され、keepalive が自動解除される
    for (let i = 1; i <= 1_000; i += 1) {
      sender.recordSample({
        timestampMs: 2_000 + i * 100,
        x: i * 2.5,
        y: 1.23,
        z: -i * 1.5,
        yawDeg: 123.4,
        rawYawDeg: 120.1,
        pitchDeg: 1.2,
        rollDeg: -0.8,
        speedMps: 8.5,
        motionHint: "vehicle",
        vehicleScore: 0.92,
        source: "osc",
      });
    }
    expect((await sender.flushWithStatus({ keepalive: true })).status).toBe(
      "sent",
    );
    expect(pubKeyFetchCount).toBe(1);
    expect(receivedKeepalives[1]).toBeUndefined();

    // オプトアウト -> 再オプトインで公開鍵キャッシュがクリアされる
    sender.setEnabled(false);
    sender.setEnabled(true);
    sender.recordSample({
      timestampMs: 500_000,
      x: 10,
      y: 0,
      z: 10,
      source: "osc",
    });
    expect((await sender.flushWithStatus()).status).toBe("sent");
    expect(pubKeyFetchCount).toBe(2);
    sender.dispose();
  });
});
