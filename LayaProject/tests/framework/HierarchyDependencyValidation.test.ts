import { afterEach, describe, expect, it, vi } from "vitest";
import { installHierarchyDependencyValidation } from "../../src/framework/infrastructure/content/HierarchyDependencyValidation";

afterEach(() => vi.unstubAllGlobals());

function engine(links: (string | (Laya.ILoadURL & { preload?: boolean }))[] = ["child.lh"]) {
    const createPrefab = vi.fn();
    const api = { collectResourceLinks: () => links };
    class HierarchyLoader {
        load(task: unknown) { return this._load(api, task, {}, false); }
        protected _load(..._args: unknown[]): Promise<unknown> { throw new Error("Unpatched loader"); }
    }
    class PrefabImpl {
        fromDCC = false;
        dependencies: unknown[] = [];
        constructor(...args: unknown[]) { createPrefab(...args); }
        onLoad() {}
        addDeps(deps: unknown[]) { this.dependencies = deps; }
    }
    const registry = new Map<string, typeof HierarchyLoader>(["lh", "ls", "scene", "prefab"].map(ext => [ext, HierarchyLoader]));
    const registerLoader = vi.fn((exts: string[], ctor: typeof HierarchyLoader) => {
        for (const ext of exts) registry.set(ext, ctor);
    });
    vi.stubGlobal("Laya", { LayaEnv: { version: "3.4.1" }, HierarchyLoader, PrefabImpl,
        URL: { getPath: () => "assets/" }, Loader: { HIERARCHY: "HIERARCHY", registerLoader,
            getURLInfo: (url: string) => ({ loaderType: registry.get(url.split(".").pop()!) }) } });
    const load = vi.fn(async (batch: unknown[]) => batch.map(() => ({ valid: true })));
    const task = { url: "assets/parent.lh", options: { cache: false, ignoreCache: true, noRetry: true },
        loader: { load }, progress: { createCallback: vi.fn(() => () => {}) } };
    return { registry, registerLoader, createPrefab, load, task, PrefabImpl };
}

describe("hierarchy dependency validation", () => {
    it("rejects incomplete dependencies before creating a parent, then allows recovery", async () => {
        const env = engine();
        env.load.mockResolvedValueOnce([null!]);
        installHierarchyDependencyValidation();
        const loader = new (env.registry.get("lh")!)();
        await expect(loader.load(env.task)).rejects.toThrow("child.lh");
        expect(env.createPrefab).not.toHaveBeenCalled();
        await expect(loader.load(env.task)).resolves.toBeInstanceOf(env.PrefabImpl);
        expect(env.createPrefab).toHaveBeenCalledOnce();
    });

    it("loads preload dependencies first and preserves shared cache and request options", async () => {
        const preload = { url: "first.lh", preload: true };
        const env = engine(["last.lh", preload]);
        installHierarchyDependencyValidation();
        await new (env.registry.get("ls")!)().load(env.task);
        expect(env.load.mock.calls.map(call => call[0])).toEqual([[preload], ["last.lh"]]);
        expect(env.load).toHaveBeenCalledWith([preload],
            { noRetry: true, initiator: env.task }, expect.any(Function));
    });

    it("stops after preload failure and supports a hierarchy without dependencies", async () => {
        const env = engine([{ url: "first.lh", preload: true }, "last.lh"]);
        env.load.mockResolvedValueOnce([null!]);
        installHierarchyDependencyValidation();
        await expect(new (env.registry.get("lh")!)().load(env.task)).rejects.toThrow("first.lh");
        expect(env.load).toHaveBeenCalledOnce();
        expect(env.createPrefab).not.toHaveBeenCalled();
        const empty = engine([]);
        installHierarchyDependencyValidation();
        await expect(new (empty.registry.get("lh")!)().load(empty.task)).resolves.toBeInstanceOf(empty.PrefabImpl);
    });

    it("is idempotent and leaves custom loaders and other engine versions untouched", () => {
        const env = engine();
        class CustomLoader { load() { return Promise.resolve({}); } }
        env.registry.set("lh", CustomLoader as never);
        installHierarchyDependencyValidation();
        installHierarchyDependencyValidation();
        expect(env.registry.get("lh")).toBe(CustomLoader);
        expect(env.registerLoader).toHaveBeenCalledOnce();
        const other = engine();
        Laya.LayaEnv.version = "3.5.0";
        installHierarchyDependencyValidation();
        expect(other.registerLoader).not.toHaveBeenCalled();
    });

    it("preserves the native circular-dependency short circuit", async () => {
        const env = engine();
        env.load.mockResolvedValueOnce([undefined!]);
        installHierarchyDependencyValidation();
        await expect(new (env.registry.get("lh")!)().load(env.task)).resolves.toBeInstanceOf(env.PrefabImpl);
    });
});
