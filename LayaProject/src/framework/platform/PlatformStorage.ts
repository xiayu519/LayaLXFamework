import type { StorageDriver } from "../domain/state/StorageDriver";
import type { PlatformService } from "./PlatformService";

interface KeyInfo { readonly keys: readonly string[] }
interface PositionalStorage {
    getStorageSync(key: string): unknown;
    setStorageSync(key: string, value: string): void;
    removeStorageSync(key: string): void;
    getStorageInfoSync(): KeyInfo;
}
interface AlipayResult { error?: number | string; errorMessage?: string; data?: unknown }
interface AlipayStorage {
    getStorageSync(options: {key: string}): AlipayResult;
    setStorageSync(options: {key: string; data: string}): AlipayResult | void;
    removeStorageSync(options: {key: string}): AlipayResult | void;
    getStorageInfoSync(): KeyInfo;
}

function storedString(key: string, value: unknown, getKeys: () => KeyInfo): string | null {
    // 不同基础库以空串或 null 表示缺失，只在返回值有歧义时读取键表。
    if ((value === "" || value == null) && !getKeys().keys.includes(key)) return null;
    if (typeof value !== "string") throw new TypeError("存储中已有非字符串值: " + key);
    return value;
}

/** 微信、抖音等使用位置参数的小程序/小游戏宿主。保留 SDK 的 this 及原始异常。 */
export class MiniGameStorageDriver implements StorageDriver {
    public constructor(private readonly api: PositionalStorage) {}
    public getItem(key: string): string | null {
        return storedString(key, this.api.getStorageSync(key), () => this.api.getStorageInfoSync());
    }
    public setItem(key: string, value: string): void { this.api.setStorageSync(key, value); }
    public removeItem(key: string): void { this.api.removeStorageSync(key); }
}

/** 支付宝存储的参数与返回值均为对象。 */
export class AlipayStorageDriver implements StorageDriver {
    public constructor(private readonly api: AlipayStorage) {}
    public getItem(key: string): string | null {
        const result = this.call(() => this.api.getStorageSync({key}), true);
        if (!result) return null;
        return storedString(key, result.data, () => this.api.getStorageInfoSync());
    }
    public setItem(key: string, data: string): void { this.call(() => this.api.setStorageSync({key, data})); }
    public removeItem(key: string): void { this.call(() => this.api.removeStorageSync({key}), true); }

    private call(operation: () => AlipayResult | void, allowMissing = false): AlipayResult | void {
        try {
            const result = operation();
            if (result?.error && Number(result.error) !== 0) {
                throw Object.assign(new Error(result.errorMessage || "支付宝存储操作失败"), {error: result.error});
            }
            return result;
        } catch (cause) {
            // 支付宝的错误码 11 表示没有这个键；配额、参数和其他读写错误须交给调用方。
            if (allowMissing && typeof cause === "object" && cause && "error" in cause && Number(cause.error) === 11) return;
            throw cause;
        }
    }
}

export function createPlatformStorageDriver(platform: PlatformService): StorageDriver {
    if (platform.kind === "web") {
        if (Laya.LayaEnv?.isEditor || Laya.LayaEnv?.isPreview) return Laya.LocalStorage;
        // 未提供 DOM 的编辑器或内嵌 Web 视图仍使用引擎注册的 PAL。
        return Laya.Browser?.window?.localStorage ?? globalThis.window?.localStorage ?? Laya.LocalStorage;
    }
    if (platform.kind === "native") return Laya.LocalStorage;
    const host = platform.miniGameHost;
    // 自定义平台可安装自己的 PAL，也可以在组合根显式注入 storageDriver。
    if (!host) return Laya.LocalStorage;
    const api: unknown = (globalThis as Record<string, unknown>)[host];
    if (!api || typeof api !== "object" ||
        !["getStorageSync", "setStorageSync", "removeStorageSync", "getStorageInfoSync"].every(
            method => typeof (api as Record<string, unknown>)[method] === "function")) {
        throw new Error(host + " 缺少同步存储能力，请提供 ApplicationConfig.storageDriver。");
    }
    return host === "my" ? new AlipayStorageDriver(api as AlipayStorage) : new MiniGameStorageDriver(api as PositionalStorage);
}
