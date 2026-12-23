import { describe, expect, it } from "bun:test";
import {
  CameraPoseMotionDetector,
  decryptTelemetryBatch,
  encryptTelemetryBatch,
  generateTelemetryKeyPair,
  PositionTracker,
  TelemetryCollector,
} from "../src/index.ts";

describe("CameraPoseMotionDetector", () => {
  it("初期静止時は motionHint を undefined とする", () => {
    const detector = new CameraPoseMotionDetector();
    const res1 = detector.pushPose({ timestampMs: 0, x: 0, y: 0, z: 0 });
    const res2 = detector.pushPose({ timestampMs: 100, x: 0, y: 0, z: 0 });
    const res3 = detector.pushPose({ timestampMs: 200, x: 0, y: 0, z: 0 });
    expect(res1.motionHint).toBeUndefined();
    expect(res2.motionHint).toBeUndefined();
    expect(res3.motionHint).toBeUndefined();
  });

  it("高速巡航の連続走行を vehicle と判定する", () => {
    const detector = new CameraPoseMotionDetector();
    let last = detector.pushPose({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      ryDeg: 0,
    });
    for (let i = 1; i <= 15; i += 1) {
      last = detector.pushPose({
        timestampMs: i * 100,
        x: 0,
        y: 0,
        z: i * 1.2,
        ryDeg: 0,
      });
    }
    expect(last.motionHint).toBe("vehicle");
    expect(last.vehicleScore).toBeGreaterThanOrEqual(0.9);
  });

  it("ロール・ピッチ変動を伴う低速ヘアピン旋回を vehicle と判定する", () => {
    const detector = new CameraPoseMotionDetector();
    const radius = 8;
    const speed = 4.0;
    const omega = speed / radius;
    let last = detector.pushPose({
      timestampMs: 0,
      x: radius,
      y: 0,
      z: 0,
      rxDeg: 2,
      ryDeg: 0,
      rzDeg: 2.0,
    });
    for (let i = 1; i <= 20; i += 1) {
      const t = i * 0.1;
      const theta = omega * t;
      const x = radius * Math.cos(theta);
      const z = radius * Math.sin(theta);
      const moveDeg =
        (Math.atan2(-Math.sin(theta), Math.cos(theta)) * 180) / Math.PI;
      last = detector.pushPose({
        timestampMs: Math.round(t * 1000),
        x,
        y: 0.03 * Math.sin(i * 1.3),
        z,
        rxDeg: 1.5 + Math.sin(i * 0.4) * 0.4,
        ryDeg: moveDeg,
        rzDeg: 2.2 + Math.sin(i * 0.7) * 0.8,
      });
    }
    expect(last.motionHint).toBe("vehicle");
    expect(last.vehicleScore).toBeGreaterThanOrEqual(0.8);
  });

  it("rx=0/rz=0 のスムージング環境でも非ホロノミック拘束と慣性で vehicle と判定する", () => {
    const detector = new CameraPoseMotionDetector();
    let last = detector.pushPose({
      timestampMs: 0,
      x: 0,
      y: 0,
      z: 0,
      rxDeg: 0,
      ryDeg: 0,
      rzDeg: 0,
    });
    for (let i = 1; i <= 18; i += 1) {
      last = detector.pushPose({
        timestampMs: i * 100,
        x: 0,
        y: 0,
        z: i * 0.38,
        rxDeg: 0,
        ryDeg: 0,
        rzDeg: 0,
      });
    }
    expect(last.motionHint).toBe("vehicle");
    expect(last.vehicleScore).toBeGreaterThanOrEqual(0.6);
  });

  it("信号待ちの一時減速・停止中はヒステリシスで vehicle を維持し、降車段差で解除する", () => {
    const detector = new CameraPoseMotionDetector();
    let t = 0;
    let z = 0;
    for (let i = 0; i < 12; i += 1) {
      t += 100;
      z += 1.0;
      detector.pushPose({ timestampMs: t, x: 0, y: 0, z, ryDeg: 0 });
    }
    // 1.5 秒間停止
    let stopRes = detector.pushPose({
      timestampMs: t + 100,
      x: 0,
      y: 0,
      z,
      ryDeg: 0,
    });
    for (let i = 2; i <= 15; i += 1) {
      stopRes = detector.pushPose({
        timestampMs: t + i * 100,
        x: 0,
        y: 0,
        z,
        ryDeg: 0,
      });
    }
    expect(stopRes.motionHint).toBe("vehicle");

    // 降車段差（横移動小・縦移動大）後は徒歩速度で foot になる
    t += 1600;
    detector.pushPose({ timestampMs: t, x: 0.4, y: 1.5, z, ryDeg: 90 });
    let walkRes = stopRes;
    for (let i = 1; i <= 15; i += 1) {
      walkRes = detector.pushPose({
        timestampMs: t + i * 150,
        x: 0.4 + i * 0.25,
        y: 1.5,
        z,
        ryDeg: 0,
      });
    }
    expect(walkRes.motionHint).toBe("foot");
  });

  it("WASD 横歩きストレイフ徒歩および室内急反転を foot と判定する", () => {
    const detector = new CameraPoseMotionDetector();
    let res = detector.pushPose({ timestampMs: 0, x: 0, y: 0, z: 0, ryDeg: 0 });
    for (let i = 1; i <= 18; i += 1) {
      res = detector.pushPose({
        timestampMs: i * 100,
        x: i * 0.22,
        y: 0,
        z: 0,
        ryDeg: 0,
        rxDeg: 0,
        rzDeg: 0,
      });
    }
    expect(res.motionHint).toBe("foot");
    expect(res.vehicleScore).toBeLessThan(0.6);
  });

  it("PositionTracker から E2EE 復号まで pitchDeg / rollDeg / motionHint を保持する", async () => {
    const tracker = new PositionTracker();
    const snap = tracker.pushSample({
      timestampMs: 1_700_000_000_000,
      x: 10,
      y: 2,
      z: 20,
      yawDeg: 45,
      pitchDeg: 3.5,
      rollDeg: -2.25,
      speedMps: 8.5,
      source: "osc",
      motionHint: "vehicle",
    });
    expect(snap.pitchDeg).toBeCloseTo(3.5, 5);
    expect(snap.rollDeg).toBeCloseTo(-2.25, 5);
    expect(snap.motionHint).toBe("vehicle");

    const keyPair = await generateTelemetryKeyPair("op23-test");
    const collector = new TelemetryCollector({
      optedIn: true,
      recipientKey: keyPair.publicKeyConfig,
      minDistanceM: 1,
    });
    expect(
      collector.recordSample({
        timestampMs: snap.timestampMs,
        x: snap.x,
        y: snap.y,
        z: snap.z,
        yawDeg: snap.yawDeg,
        speedMps: snap.speedMps,
        source: snap.source,
        motionHint: snap.motionHint,
      }),
    ).toBe(true);
    const payload = collector.drainPayload();
    expect(payload?.samples[0]?.motionHint).toBe("vehicle");
    const envelope = await encryptTelemetryBatch(
      payload!,
      keyPair.publicKeyConfig,
    );
    const decrypted = await decryptTelemetryBatch(
      envelope,
      keyPair.privateKey,
      "op23-test",
    );
    expect(decrypted.samples[0]?.motionHint).toBe("vehicle");
  });
});
