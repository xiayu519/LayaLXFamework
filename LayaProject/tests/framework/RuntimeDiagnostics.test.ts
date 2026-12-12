import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeDiagnostics } from "../../src/framework/application/diagnostics/RuntimeDiagnostics";
import { RenderPerformance } from "../../src/framework/infrastructure/performance/RenderPerformance";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("RuntimeDiagnostics", () => {
    it("保留有限历史，记录阶段耗时，时钟回拨不倒退", () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        const trace = new RuntimeDiagnostics(2);
        trace.mark("initializing");
        trace.progress({ serviceName: "ui", completed: 0, total: 1 });
        vi.advanceTimersByTime(80);
        trace.progress({ serviceName: "ui", completed: 1, total: 1 });
        vi.setSystemTime(100);
        trace.mark("ready");
        expect(trace.snapshot()).toEqual([
            { stage: "service", service: "ui", elapsedMs: 80, durationMs: 80 },
            { stage: "ready", elapsedMs: 80 },
        ]);
    });

    it("聚合错误包含环和抛错 getter 时仍可诊断，不收集异常文本", () => {
        const trace = new RuntimeDiagnostics();
        const outer = Object.assign(new Error("sensitive"), { errors: [] as unknown[] });
        outer.errors.push(outer, new TypeError("sensitive"), { get cause() { throw Error("bad"); } });
        trace.progress({ serviceName: "sync", completed: 0, total: 1 });
        trace.mark("startup-failed", outer);
        const records = trace.snapshot();
        expect(records[0]).toMatchObject({ service: "sync", failures: ["Error", "TypeError", "Error"] });
        expect(JSON.stringify(records)).not.toContain("sensitive");
    });

    it("环形采样跳过预热与后台，取消和根停止移除所有监听", () => {
        let now = 0;
        const listeners = new Map<string, () => void>();
        const on = (key: string, owner: object, callback: () => void) => listeners.set(key, callback.bind(owner));
        vi.stubGlobal("Laya", {
            stage: { on, off: (key: string) => listeners.delete(key) },
            Event: { BLUR: "blur", FOCUS: "focus" },
            Browser: { now: () => now },
            timer: { frameLoop: ((_: number, owner: object, tick: () => void) => on("frame", owner, tick)),
                clear: () => listeners.delete("frame") },
        });
        const service = new RenderPerformance();
        const source = new AbortController();
        const sample = service.sampleFrames({ capacity: 3, warmupFrames: 1, signal: source.signal });
        const tick = (ms: number) => { now += ms; listeners.get("frame")!(); };
        tick(0); tick(100);
        expect(sample.snapshot()).toBeUndefined();
        tick(120); tick(16);
        listeners.get("blur")!(); tick(3000);
        listeners.get("focus")!(); tick(1000); tick(20); tick(70);
        expect(sample.snapshot()).toEqual({ frames: 3, slowFrames: 1, thresholdMs: 50, p50Ms: 20,
            p95Ms: 70, p99Ms: 70, peakMs: 70 });
        source.abort();
        expect(service.activeSamples).toBe(0);
        expect(listeners.size).toBe(0);
        expect(() => service.sampleFrames({ signal: source.signal })).toThrow();
        service.sampleFrames();
        service.dispose();
        expect(listeners.size).toBe(0);
        expect(() => service.sampleFrames()).toThrow(/stopped/);
    });
});
