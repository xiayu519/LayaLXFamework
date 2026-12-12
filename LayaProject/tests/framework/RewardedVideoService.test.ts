import { afterEach, describe, expect, it, vi } from "vitest";
import type { VideoPlaybackResult } from "../../src/framework/domain/RewardedVideo";
import { RewardedVideoService } from "../../src/framework/application/RewardedVideoService";

afterEach(() => vi.useRealTimers());

function fixture() {
    const callbacks: Array<(result: VideoPlaybackResult) => void> = [];
    const detach = vi.fn();
    const service = new RewardedVideoService({ kind: "live", open(_, finish) {
        callbacks.push(finish);
        return detach;
    } }, 1000);
    return { service, callbacks, detach };
}

describe("RewardedVideoService", () => {
    it("未接入和非预览的模拟驱动不产生成功", async () => {
        await expect(new RewardedVideoService().show("slot")).resolves.toBe("unsupported");
        const driver = { kind: "simulation" as const, open: vi.fn() };
        expect(() => new RewardedVideoService(driver)).toThrow(/not allowed/);
        expect(driver.open).not.toHaveBeenCalled();
        expect(() => new RewardedVideoService(undefined, NaN)).toThrow(/timeout/);
    });

    it("单次展示互斥，替换后迟到和重复回调均无效", async () => {
        const { service, callbacks, detach } = fixture();
        const first = service.show("one");
        expect(await service.show("two")).toBe("busy");
        callbacks[0]("skipped");
        const second = service.show("two");
        callbacks[0]("completed");
        expect(service.busy).toBe(true);
        callbacks[1]("completed");
        expect(await Promise.all([first, second])).toEqual(["skipped", "completed"]);
        expect(detach).toHaveBeenCalledTimes(2);
    });

    it("同步回调也释放监听，异常和未知结束状态不能被当作完整播放", async () => {
        const release = vi.fn();
        const sync = new RewardedVideoService({ kind: "live", open(slot, finish) {
            if (slot === "throws") throw Error("driver error");
            finish(slot as VideoPlaybackResult);
            finish("completed");
            return release;
        } });
        expect(await sync.show("skipped")).toBe("skipped");
        expect(await sync.show("malformed")).toBe("failed");
        expect(await sync.show("throws")).toBe("failed");
        expect(release).toHaveBeenCalledTimes(2);
        expect(sync.busy).toBe(false);
    });

    it("取消、宿主无回调、停机均清除定时器和监听", async () => {
        vi.useFakeTimers();
        const { service, callbacks, detach } = fixture();
        const controller = new AbortController();
        const first = service.show("slot", controller.signal);
        controller.abort();
        expect(await first).toBe("cancelled");
        expect(await service.show("slot", controller.signal)).toBe("cancelled");
        const timeout = service.show("slot");
        vi.advanceTimersByTime(1000);
        expect(await timeout).toBe("timeout");
        const last = service.show("slot");
        service.dispose();
        service.dispose();
        for (const finish of callbacks) finish("completed");
        expect(await last).toBe("cancelled");
        expect(await service.show("slot")).toBe("cancelled");
        expect(detach).toHaveBeenCalledTimes(3);
        expect(vi.getTimerCount()).toBe(0);
    });
});
