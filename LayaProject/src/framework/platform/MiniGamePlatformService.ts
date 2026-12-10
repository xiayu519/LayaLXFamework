import type { PlatformRect, PlatformService, PlatformViewport } from "./PlatformService";
export type MiniGameHost = NonNullable<PlatformService["miniGameHost"]>;

interface HostRect {
    readonly left: number;
    readonly top: number;
    readonly right?: number;
    readonly bottom?: number;
    readonly width: number;
    readonly height: number;
}

interface HostWindowInfo {
    readonly windowWidth?: number;
    readonly windowHeight?: number;
    readonly screenWidth?: number;
    readonly screenHeight?: number;
    readonly screenTop?: number;
    readonly safeArea?: HostRect;
}

interface HostApi {
    getWindowInfo?(): HostWindowInfo;
    getSystemInfoSync?(): HostWindowInfo;
    getMenuButtonBoundingClientRect?(): HostRect;
}

export class MiniGamePlatformService implements PlatformService {
    public constructor(public readonly miniGameHost: MiniGameHost, public readonly name: string) {}
    public readonly kind = "mini-game" as const;

    public static supports(host: MiniGameHost): boolean {
        return Boolean(resolveMiniGameApi(host));
    }

    public get viewport(): PlatformViewport {
        const api = this.requireApi();
        const info = tryCall(api.getWindowInfo, api) ?? tryCall(api.getSystemInfoSync, api);
        if (!info) {
            return Object.freeze({ width: 0, height: 0 });
        }
        const width = finiteSize(info.windowWidth ?? info.screenWidth ?? 0);
        const height = finiteSize(info.windowHeight ?? info.screenHeight ?? 0);
        const screenTop = finiteCoordinate(info.screenTop);
        return Object.freeze({
            width,
            height,
            safeArea: normalizeRect(info.safeArea, width, height, screenTop),
            topRightAvoidance: normalizeRect(
                tryCall(api.getMenuButtonBoundingClientRect, api),
                width,
                height,
                screenTop,
            ),
        });
    }

    public start(): void {
        this.requireApi();
    }

    public stop(): void {
    }

    public nowMs(): number {
        return Laya.Browser?.window?.performance?.now?.() ?? globalThis.performance?.now?.() ?? Date.now();
    }

    public openExternalUrl(_url: string): void {
        throw new Error("Opening arbitrary external URLs is unsupported in " + this.name + ".");
    }

    private requireApi(): HostApi {
        const api = resolveMiniGameApi(this.miniGameHost);
        if (!api) {
            throw new Error(this.name + " API is unavailable.");
        }
        return api;
    }
}

function resolveMiniGameApi(host: MiniGameHost): HostApi | undefined {
    const value = (globalThis as Record<string, unknown>)[host];
    const api = value && typeof value === "object" ? value as HostApi : undefined;
    return api && (typeof api.getWindowInfo === "function" || typeof api.getSystemInfoSync === "function")
        ? api : undefined;
}

function normalizeRect(
    value: HostRect | undefined,
    viewportWidth: number,
    viewportHeight: number,
    screenTop: number,
): PlatformRect | undefined {
    if (!value || viewportWidth <= 0 || viewportHeight <= 0) {
        return undefined;
    }
    const left = clamp(value.left, 0, viewportWidth);
    const top = clamp(value.top - screenTop, 0, viewportHeight);
    const right = clamp(value.right ?? left + value.width, left, viewportWidth);
    const bottom = clamp(
        value.bottom === undefined ? top + value.height : value.bottom - screenTop,
        top,
        viewportHeight,
    );
    return Object.freeze({ x: left, y: top, width: right - left, height: bottom - top });
}

function finiteSize(value: number): number {
    return Number.isFinite(value) && value > 0 ? value : 0;
}

function finiteCoordinate(value: number | undefined): number {
    return Number.isFinite(value) ? value! : 0;
}

function clamp(value: number, minimum: number, maximum: number): number {
    return Math.max(minimum, Math.min(maximum, Number.isFinite(value) ? value : minimum));
}

function tryCall<TResult>(method: (() => TResult) | undefined, owner: HostApi): TResult | undefined {
    if (typeof method !== "function") {
        return undefined;
    }
    try {
        return method.call(owner);
    } catch {
        return undefined;
    }
}
