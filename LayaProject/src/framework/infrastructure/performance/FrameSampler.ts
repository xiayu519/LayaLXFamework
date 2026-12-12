export interface FrameStatistics {
    readonly frames: number;
    readonly p50Ms: number;
    readonly p95Ms: number;
    readonly p99Ms: number;
    readonly peakMs: number;
    readonly slowFrames: number;
    readonly thresholdMs: number;
}

export interface FrameSampleOptions {
    readonly capacity?: number;
    readonly warmupFrames?: number;
    readonly thresholdMs?: number;
    readonly signal?: AbortSignal;
}

/** 按需采集前台两帧之间的时间。固定环形缓冲，只在取快照时排序。 */
export class FrameSampler {
    private readonly samples: Float64Array;
    private index = 0;
    private count = 0;
    private last?: number;
    private paused = false;
    private closed = false;
    private remaining: number;
    private readonly threshold: number;
    private readonly signal?: AbortSignal;

    public constructor(options: FrameSampleOptions, private readonly onStop: () => void) {
        const { capacity = 600, warmupFrames = 30, thresholdMs = 50, signal } = options;
        if (!Number.isInteger(capacity) || capacity < 1 || capacity > 36_000
            || !Number.isSafeInteger(warmupFrames) || warmupFrames < 0
            || !Number.isFinite(thresholdMs) || thresholdMs <= 0) throw new RangeError("Invalid frame sample options.");
        this.samples = new Float64Array(capacity);
        this.remaining = warmupFrames;
        this.threshold = thresholdMs;
        this.signal = signal;
        signal?.throwIfAborted();
        try {
            signal?.addEventListener("abort", this.stop, { once: true });
            Laya.stage.on(Laya.Event.BLUR, this, this.blur);
            Laya.stage.on(Laya.Event.FOCUS, this, this.focus);
            Laya.timer.frameLoop(1, this, this.tick);
        } catch (error) {
            this.stop();
            throw error;
        }
    }

    private blur(): void { this.paused = true; this.last = undefined; }
    private focus(): void { this.paused = false; this.last = undefined; }

    private tick(): void {
        if (this.closed || this.paused) return;
        const now = Laya.Browser.now();
        const previous = this.last;
        this.last = now;
        if (previous === undefined || !Number.isFinite(now - previous) || now < previous) return;
        if (this.remaining > 0) { this.remaining--; return; }
        this.samples[this.index] = now - previous;
        this.index = (this.index + 1) % this.samples.length;
        this.count = Math.min(this.samples.length, this.count + 1);
    }

    public snapshot(): FrameStatistics | undefined {
        if (!this.count) return undefined;
        const sorted = this.samples.slice(0, this.count).sort();
        const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
        return Object.freeze({ frames: sorted.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95),
            p99Ms: percentile(0.99), peakMs: sorted[sorted.length - 1], thresholdMs: this.threshold,
            slowFrames: sorted.reduce((sum, ms) => sum + Number(ms > this.threshold), 0) });
    }

    public readonly stop = (): void => {
        if (this.closed) return;
        this.closed = true;
        this.signal?.removeEventListener("abort", this.stop);
        Laya.timer.clear(this, this.tick);
        Laya.stage.off(Laya.Event.BLUR, this, this.blur);
        Laya.stage.off(Laya.Event.FOCUS, this, this.focus);
        this.onStop();
    };
}
