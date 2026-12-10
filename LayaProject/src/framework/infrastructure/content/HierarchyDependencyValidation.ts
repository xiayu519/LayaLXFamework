/**
 * 3.4.1 的 HierarchyLoader 未检查失败依赖，可能缓存不完整的父 Prefab。
 * 通过原生加载器扩展点补齐判定；下载、去重、缓存和重试仍由 Loader 负责。
 * 注册属于引擎寿命，重复初始化不重复注册，也不覆盖游戏自定义加载器。
 */
export function installHierarchyDependencyValidation(): void {
    if (typeof Laya === "undefined" || Laya.LayaEnv?.version !== "3.4.1" || !Laya.HierarchyLoader) {
        return;
    }
    const extensions = ["lh", "ls", "scene", "prefab"].filter(extension =>
        Laya.Loader.getURLInfo(`asset.${extension}`, Laya.Loader.HIERARCHY).loaderType === Laya.HierarchyLoader);
    if (!extensions.length) return;

    class InstanceResources extends Laya.Resource {
        public constructor() { super(false); }
    }
    class InstancePreloads extends Laya.Script {
        public readonly resources = new InstanceResources();
        public override onDestroy(): void { this.resources.destroy(); }
    }
    class PreloadedPrefab extends Laya.PrefabImpl {
        public preloads!: Laya.Resource[];
        public override create(options?: Parameters<Laya.PrefabImpl["create"]>[0], errors?: unknown[]): Laya.Node {
            const node = super.create(options, errors);
            // 原生 Prefab.create 仅给实例设置 url。未来才会使用的预载图集也须跟随该实例存活。
            if (node && !node.destroyed) {
                const owner = node.getComponent(InstancePreloads) ?? node.addComponent(InstancePreloads);
                owner.resources.addDeps(this.preloads);
            }
            return node;
        }
    }
    class ValidatedHierarchyLoader extends Laya.HierarchyLoader {
        protected override async _load(api: Laya.IHierarchyParserAPI, task: Laya.ILoadTask,
            data: unknown, fromDCC: boolean): Promise<Laya.Prefab> {
            const links = api.collectResourceLinks(data, Laya.URL.getPath(task.url)).filter(Boolean);
            const options: Laya.ILoadOptions = { ...task.options, initiator: task };
            // 与原生实现一致：父资源的 cache 选项不改变共享依赖缓存。
            delete options.cache;
            delete options.ignoreCache;
            const isPreload = (link: string | Laya.ILoadURL): boolean =>
                typeof link !== "string" && Boolean((link as Laya.ILoadURL & { preload?: boolean }).preload);
            const preload = links.filter(isPreload);
            const load = async (batch: (string | Laya.ILoadURL)[], weight?: number): Promise<Laya.Resource[]> => {
                const results: (Laya.Resource | null)[] = await task.loader.load(batch, options,
                    task.progress.createCallback(weight));
                // null 表示失败；undefined 是 Loader 遇到循环依赖时的原生短路结果。
                const failed = batch.filter((_, index) => results[index] === null);
                if (failed.length) {
                    throw new Error(`Hierarchy '${task.url}' dependencies failed: ${failed.map(link =>
                        typeof link === "string" ? link : link.url).join(", ")}.`);
                }
                return results as Laya.Resource[];
            };
            // 保留原生 preload 阶段；全部依赖成功后才创建和登记 Prefab。
            const preloaded = preload.length ? await load(preload, 0.2) : [];
            const resources = preload.length
                ? [...preloaded, ...await load(links.filter(link => !isPreload(link)), 0.8)] : await load(links);
            const prefab = preloaded.length ? new PreloadedPrefab(api, data) : new Laya.PrefabImpl(api, data);
            if (prefab instanceof PreloadedPrefab) prefab.preloads = preloaded;
            prefab.fromDCC = fromDCC;
            prefab.onLoad();
            prefab.addDeps(resources);
            return prefab;
        }
    }
    Laya.Loader.registerLoader(extensions, ValidatedHierarchyLoader, Laya.Loader.HIERARCHY);
}
