import type { RewardedVideoDriver, RewardedVideoResult, VideoPlaybackResult } from "../domain/RewardedVideo";
import { logger } from "./diagnostics/Logger";

/** 同一根只允许一次展示。操作结束后无论宿主如何回调，都不会重复交付结果。 */
export class RewardedVideoService {
    private stopped = false;
    private cancelActive?: () => void;

    public constructor(private readonly driver?: RewardedVideoDriver, private readonly timeoutMs = 120_000,
        allowSimulation = false) {
        if (driver && driver.kind !== "live" && !(allowSimulation && driver.kind === "simulation")) {
            throw new Error("Rewarded video driver is not allowed in this environment.");
        }
        if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
            throw new RangeError("Invalid rewarded video timeout.");
        }
    }

    public get supported(): boolean { return !!this.driver && !this.stopped; }
    public get busy(): boolean { return !!this.cancelActive; }

    public async show(placement: string, signal?: AbortSignal): Promise<RewardedVideoResult> {
        if (this.stopped || signal?.aborted) return "cancelled";
        const driver = this.driver;
        if (!driver) return "unsupported";
        if (this.busy) return "busy";
        if (!placement.trim()) throw new TypeError("Missing rewarded video placement.");

        return new Promise<RewardedVideoResult>(resolve => {
            let settled = false;
            let detach: (() => void) | undefined;
            const release = (): void => {
                const cleanup = detach;
                detach = undefined;
                try { cleanup?.(); } catch (error) { logger.error("[LX] Video listener cleanup failed", error); }
            };
            const finish = (result: RewardedVideoResult): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                signal?.removeEventListener("abort", cancel);
                release();
                this.cancelActive = undefined;
                resolve(result);
            };
            const cancel = (): void => finish("cancelled");
            const timer = setTimeout(() => finish("timeout"), this.timeoutMs);
            this.cancelActive = cancel;
            signal?.addEventListener("abort", cancel, { once: true });
            try {
                detach = driver.open(placement, (result: VideoPlaybackResult) => {
                    switch (result) {
                        case "completed": case "skipped": case "unavailable": finish(result); break;
                        default: finish("failed");
                    }
                });
                if (settled) release();
            } catch {
                finish("failed");
            }
        });
    }

    public dispose(): void {
        this.stopped = true;
        this.cancelActive?.();
    }
}
