// 发布版把原 AtlasLoader 压成匿名类。记录引擎初始注册，业务自行替换加载器后保留其实现。
const initialAtlasLoader = typeof Laya !== "undefined" && Laya.LayaEnv?.version === "3.4.1" && Laya.Loader?.getURLInfo
    ? Laya.Loader.getURLInfo("texture.atlas", Laya.Loader.ATLAS).loaderType : undefined;

/** 3.4.1 的 AtlasLoader 会把图集 owner 写入页 Texture，并修改它的 scaleRate。
 * 多个原生图集共用底图时，每个图集应持有自己的页对象，GPU bitmap 仍由 Loader 复用。
 */
export function installAtlasPageOwnership(): void {
    if (!initialAtlasLoader || !Laya.AtlasResource) return;
    const NativeAtlasLoader = Laya.Loader.getURLInfo("texture.atlas", Laya.Loader.ATLAS).loaderType;
    if (NativeAtlasLoader !== initialAtlasLoader) return;

    class OwnedAtlasPageLoader extends NativeAtlasLoader {
        public override load(task: Laya.ILoadTask): Promise<Laya.AtlasResource> {
            const loadPage = async (url: string, options?: Laya.ILoadOptions, progress?: Laya.ProgressCallback) => {
                const texture = await task.loader.load(url, options, progress);
                if (!(texture instanceof Laya.Texture)) return texture;
                const page = new Laya.Texture(texture.bitmap, texture.uv, texture.sourceWidth, texture.sourceHeight);
                page.width = texture.width;
                page.height = texture.height;
                page.offsetX = texture.offsetX;
                page.offsetY = texture.offsetY;
                return page;
            };
            const loader: Laya.Loader = Object.create(task.loader, {
                fetch: { value: task.loader.fetch.bind(task.loader) },
                cacheRes: { value: task.loader.cacheRes.bind(task.loader) },
                load: { value: loadPage },
            });
            // 原生实现继续解析多页、裁片、动画和热重载；只替换本次任务读到的页对象。
            const scopedTask: Laya.ILoadTask = Object.create(task, { loader: { value: loader } });
            return super.load(scopedTask);
        }
    }
    Laya.Loader.registerLoader(["atlas"], OwnedAtlasPageLoader, Laya.Loader.ATLAS);
}
