import { afterEach, expect, it, vi } from "vitest";

class Texture {
    width = 1;
    height = 1;
    offsetX = 0;
    offsetY = 0;
    constructor(readonly bitmap: object, readonly uv: number[], readonly sourceWidth: number, readonly sourceHeight: number) {}
}

function setup() {
    const original = new Texture({}, [0.1, 0.2, 0.8, 0.9], 128, 256);
    Object.assign(original, { width: 90, height: 160, offsetX: 2, offsetY: 14 });
    const loader = {
        fetch: vi.fn(async () => "page.png"),
        load: vi.fn(async (_url: string): Promise<Texture | null> => original),
        cacheRes: vi.fn((_url: string, _page: Texture) => {}),
    };
    const originalClass = class {
        async load(task: { loader: typeof loader }) {
            const url = await task.loader.fetch();
            const page = await task.loader.load(url);
            if (page) task.loader.cacheRes(url, page);
            return page;
        }
    };
    const registry = { loaderType: originalClass };
    const registerLoader = vi.fn((_exts: string[], ctor: typeof originalClass) => { registry.loaderType = ctor; });
    vi.stubGlobal("Laya", { LayaEnv: { version: "3.4.1" }, AtlasResource: class {}, Texture,
        Loader: { ATLAS: "atlas", getURLInfo: () => registry, registerLoader } });
    return { original, originalClass, registry, registerLoader, loader };
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("同一底图在不同图集中持有独立页，原 Loader 的尺寸、偏移和失败结果保留", async () => {
    const { original, registry, registerLoader, loader } = setup();
    const { installAtlasPageOwnership } = await import("../../src/framework/infrastructure/content/AtlasPageOwnership");
    installAtlasPageOwnership();
    installAtlasPageOwnership();
    expect(registerLoader).toHaveBeenCalledOnce();
    const atlas = new registry.loaderType();
    const [first, second] = await Promise.all([atlas.load({ loader }), atlas.load({ loader })]);
    expect(first).not.toBe(second);
    for (const page of [first, second]) {
        expect(page).not.toBe(original);
        expect(page?.bitmap).toBe(original.bitmap);
        expect(page).toEqual(original);
    }
    expect(loader.fetch.mock.contexts).toEqual([loader, loader]);
    expect(loader.cacheRes.mock.contexts).toEqual([loader, loader]);
    loader.load.mockResolvedValueOnce(null);
    expect(await atlas.load({ loader })).toBeNull();
    expect(loader.cacheRes).toHaveBeenCalledTimes(2);
});

it("应用另行注册图集加载器时保留它的实现", async () => {
    const env = setup();
    const { installAtlasPageOwnership } = await import("../../src/framework/infrastructure/content/AtlasPageOwnership");
    env.registry.loaderType = class extends env.originalClass {};
    installAtlasPageOwnership();
    expect(env.registerLoader).not.toHaveBeenCalled();
});
