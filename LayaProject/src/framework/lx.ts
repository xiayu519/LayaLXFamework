import { RuntimeDiagnostics } from "./application/diagnostics/RuntimeDiagnostics";
import { RewardedVideoService } from "./application/RewardedVideoService";
import { TablesRegistry } from "./application/config/TablesRegistry";
import { logger } from "./application/diagnostics/Logger";
import { DataRegistry } from "./application/data/DataRegistry";
import { WorldRegistry } from "./application/world/WorldRegistry";
import { LifetimeCleanupError, LifetimeScope } from "./application/lifecycle/LifetimeScope";
import { SceneRegistry } from "./presentation/scene/SceneRegistry";
import { AudioService } from "./infrastructure/audio/AudioService";
import { WechatAudioCompatibility } from "./infrastructure/audio/WechatAudioCompatibility";
import { ContentCatalog } from "./infrastructure/content/ContentCatalog";
import { installAtlasPageOwnership } from "./infrastructure/content/AtlasPageOwnership";
import { installHierarchyDependencyValidation } from "./infrastructure/content/HierarchyDependencyValidation";
import { JsonConfigService } from "./infrastructure/config/JsonConfigService";
import { LayaHttpTransport, type HttpTransport } from "./infrastructure/network/HttpTransport";
import { NetworkService } from "./infrastructure/network/NetworkService";
import { RenderPerformance } from "./infrastructure/performance/RenderPerformance";
import { LayaGraphicsCleanup } from "./infrastructure/performance/LayaGraphicsCleanup";
import { PrefabPoolService } from "./infrastructure/pool/PrefabPoolService";
import { SaveStore } from "./infrastructure/storage/SaveStore";
import type { StorageDriver } from "./domain/state/StorageDriver";
import { createPlatformStorageDriver } from "./platform/PlatformStorage";
import type { PlatformService } from "./platform/PlatformService";
import { createDefaultPlatformService } from "./platform/createDefaultPlatformService";
import { PurchaseModule } from "./application/purchase/PurchaseModule";
import { PurchaseRecoveryStore } from "./infrastructure/storage/PurchaseRecoveryStore";
import { UIRouter } from "./presentation/ui/UIRouter";
import { RedDotStore } from "./presentation/ui/RedDotStore";
import { RedDotBinding } from "./presentation/ui/RedDotBinding";
import { TipQueue } from "./presentation/ui/TipQueue";
import { UILayoutService } from "./presentation/ui/UILayoutService";
import { UIPressFeedback } from "./presentation/ui/UIPressFeedback";
import { AppBootstrap } from "./bootstrap/AppBootstrap";
import type { BaseGameScene } from "./presentation/scene/BaseGameScene";
import type { ApplicationConfig } from "./bootstrap/ApplicationConfig";
import { SETTINGS_SCHEMA, type ClientSettings } from "./bootstrap/ClientSettings";
import { ResourceCleanup } from "./bootstrap/ResourceCleanup";
import { WorldScope } from "./bootstrap/WorldScope";
import { FrameworkEvent } from "./bootstrap/FrameworkEvent";

export type { ApplicationConfig } from "./bootstrap/ApplicationConfig";
export { FrameworkEvent } from "./bootstrap/FrameworkEvent";

/** 框架根对象；统一持有各模块，并在 Laya 就绪后集中初始化。 */
class Lx {
    public readonly logger = logger;
    private trace = new RuntimeDiagnostics();
    /** 即使首个服务创建失败，仍可读取本轮启动历史。 */
    public get diagnostics(): RuntimeDiagnostics { return this.trace; }
    public events!: Laya.EventDispatcher;
    public tables!: TablesRegistry;
    public data!: DataRegistry;
    public worlds!: WorldRegistry<WorldScope>;
    public content!: ContentCatalog;
    public config!: JsonConfigService;
    public audio!: AudioService;
    public pool!: PrefabPoolService;
    public performance!: RenderPerformance;
    public storage!: SaveStore<ClientSettings>;
    public storageDriver!: StorageDriver;
    public platform!: PlatformService;
    public purchase!: PurchaseModule;
    public rewardedVideo!: RewardedVideoService;
    public http!: HttpTransport;
    public redDots!: RedDotStore;
    public ui!: UIRouter;
    public scenes!: SceneRegistry;

    private network?: NetworkService;
    private purchaseLifetime?: LifetimeScope;
    private bootstrap?: AppBootstrap;
    private cleanup?: ResourceCleanup;
    private initTask?: Promise<void>;
    private stopTask?: Promise<void>;
    private stopping = false;
    private stopCompleted = true;
    private synchronization: { source?: string; state: "not-required" | "pending" | "ready" | "failed" | "cancelled" } = { state: "not-required" };

    public get res(): typeof Laya.loader {
        return Laya.loader;
    }

    /** 直接返回原生 WebSocket；业务使用 connectByUrl、on、send 等原生方法。 */
    public get net(): Laya.Socket {
        if (!this.network) {
            throw new Error("Framework has not initialized.");
        }
        return this.network.socket;
    }

    public get ready(): boolean {
        return !this.stopping && this.bootstrap?.state === "running";
    }

    /** 唯一初始化入口；重复调用共用当前启动任务。 */
    public init(application: ApplicationConfig): Promise<void> {
        if (this.initTask && !this.stopping) {
            return this.initTask;
        }
        if (this.stopping && (!this.stopCompleted || !this.isClean())) {
            return Promise.reject(new Error("Framework cleanup remains incomplete; initialization cannot restart."));
        }
        this.trace = new RuntimeDiagnostics();
        this.trace.mark("initializing");
        this.stopping = false;
        this.stopCompleted = false;
        this.stopTask = undefined;
        this.initTask = Promise.resolve().then(() => this.initialize(application));
        return this.initTask;
    }

    /** 集中创建模块，并在同一处明确初始化顺序。 */
    private async initialize(application: ApplicationConfig): Promise<void> {
        if (this.stopping) {
            throw new Error("Framework initialization was stopped.");
        }
        this.bootstrap = undefined;
        this.cleanup = undefined;
        try {
            installAtlasPageOwnership();
            installHierarchyDependencyValidation();
            const pendingLoadTimeoutMs = application.lifecycle?.pendingLoadTimeoutMs ?? 5_000;
            if (!Number.isFinite(pendingLoadTimeoutMs) || pendingLoadTimeoutMs <= 0
                || pendingLoadTimeoutMs >= (application.lifecycle?.stopTimeoutMs ?? 10_000)) {
                throw new Error("pendingLoadTimeoutMs must be positive and less than stopTimeoutMs.");
            }

            this.cleanup = new ResourceCleanup([
                { name: "worlds", stop: () => this.worlds?.dispose(), drain: async () => { await this.worlds?.waitForPendingLoads(); } },
                { name: "rewarded-video", stop: () => this.rewardedVideo?.dispose() },
                { name: "purchase", stop: () => this.stopPurchase() },
                { name: "scenes", stop: () => this.scenes?.dispose(), drain: async () => { await this.scenes?.waitForPendingLoads(); } },
                { name: "ui", stop: () => this.ui?.dispose(), drain: async () => { await this.ui?.waitForPendingLoads(); }, retry: () => this.ui?.dispose() },
                { name: "frame-sampling", stop: () => this.performance?.dispose() },
                { name: "pool", stop: () => this.pool?.dispose(), drain: async () => { await this.pool?.waitForPendingLoads(); }, retry: () => this.pool?.dispose() },
                { name: "audio", stop: () => this.audio?.dispose() },
                { name: "config", stop: () => this.config?.dispose(), drain: async () => { await this.config?.waitForPendingLoads(); } },
                { name: "red-dots", stop: () => this.disposeRedDots() },
                { name: "events", stop: () => this.events?.offAll() },
                { name: "network", stop: () => this.network?.stop() },
            ], pendingLoadTimeoutMs, () => this.bootstrap?.snapshot());

            // 原生对象在这里创建，导入 lx 或打开启动 Loading 时不创建。
            this.events = new Laya.EventDispatcher();
            // 框架自己的监听归根对象持有，关闭时由根清理器统一卸载。
            this.events.on(FrameworkEvent.READY, this, this.onReady);
            this.events.on(FrameworkEvent.STOPPING, this, this.onStopping);
            this.platform = application.platform ?? createDefaultPlatformService();
            this.configureLogStyle();
            this.rewardedVideo = new RewardedVideoService(this.platform.rewardedVideo,
                application.rewardedVideoTimeoutMs, Laya.LayaEnv?.isPreview === true);
            this.tables = new TablesRegistry();
            this.data = new DataRegistry(application.data);
            this.worlds = new WorldRegistry(context => new WorldScope(context, this), () => this.ready);
            this.content = new ContentCatalog(application.content ?? []);
            this.config = new JsonConfigService(this.content);
            this.audio = new AudioService();
            this.pool = new PrefabPoolService();
            this.performance = new RenderPerformance();
            this.storageDriver = application.storageDriver ?? createPlatformStorageDriver(this.platform);
            this.storage = new SaveStore(this.storageDriver, SETTINGS_SCHEMA);
            this.purchase = new PurchaseModule(application.purchase,
                new PurchaseRecoveryStore(this.storageDriver, application.purchase?.storageKey),
                (event, value) => this.events.event(event, value));
            this.http = application.http ?? new LayaHttpTransport();
            this.network = new NetworkService();
            this.redDots = new RedDotStore();
            const layout = new UILayoutService(this.platform);
            this.ui = new UIRouter(new TipQueue(this.pool, application.tipPrefabUrl, {}, layout), layout, { redDots: this.redDots });
            this.scenes = new SceneRegistry({
                loadingPresenter: application.createSceneLoadingPresenter?.(this.ui),
                configureScene: scene => this.configureScene(scene),
            });
            this.synchronization = { source: application.synchronization?.source,
                state: application.synchronization ? "pending" : "not-required" };

            // 内部执行器负责进度、取消和逆序回滚。
            // 模块持有关系与完整启动顺序集中在此处，不再交给另一套运行时。
            this.bootstrap = new AppBootstrap([
                new LayaGraphicsCleanup(), this.platform, layout,
                ...(application.uiPressFeedback ? [new UIPressFeedback()] : []),
                new WechatAudioCompatibility(), this.cleanup, this.network,
                { name: "preferences", start: () => this.audio.applySettings(this.storage.load().value), stop() {} },
                { name: "game-initialize", start: async context => {
                    application.register?.();
                    await application.initialize?.(context!.signal);
                }, stop: () => application.dispose?.() },
                { name: "purchase", start: async context => {
                    await this.purchase.start(context);
                    context!.signal.throwIfAborted();
                    const stage = Laya.stage, socket = this.net, purchase = this.purchase;
                    const lifetime = this.purchaseLifetime = new LifetimeScope();
                    stage.on(Laya.Event.FOCUS, purchase, purchase.onResume);
                    lifetime.defer(() => stage.off(Laya.Event.FOCUS, purchase, purchase.onResume));
                    socket.on(Laya.Event.OPEN, purchase, purchase.onResume);
                    lifetime.defer(() => socket.off(Laya.Event.OPEN, purchase, purchase.onResume));
                }, stop: () => this.stopPurchase() },
                { name: "initial-synchronization", start: context => this.synchronize(application.synchronization, context!.signal), stop() {} },
                // 关闭时先退出子 World，再清理全局游戏模型与资源。
                { name: "worlds", start() {}, stop: () => this.worlds.dispose() },
            ], {
                ...application.lifecycle,
                onProgress: progress => {
                    this.trace.progress(progress);
                    application.lifecycle?.onProgress?.(progress);
                },
            });

            RedDotBinding.setDefaultStore(this.redDots);
            await this.bootstrap.start();
            if (!this.ready) {
                throw new Error("Framework initialization was stopped.");
            }
            this.trace.mark("ready");
            this.events.event(FrameworkEvent.READY);
            // 监听器可能同步请求关闭；此时不能继续进入初始 World。
            if (!this.ready) {
                throw new Error("Framework initialization was stopped.");
            }
            if (application.initialWorld) {
                this.trace.mark("entering-world");
                await this.worlds.enter(application.initialWorld);
            }
            if (!this.ready) throw new Error("Framework initialization was stopped.");
            this.trace.mark("started");
        } catch (error) {
            this.trace.mark("startup-failed", error);
            try {
                await this.stop();
            } catch (cleanupError) {
                throw Object.assign(new Error("Framework initialization and cleanup failed."), { errors: [error, cleanupError] });
            }
            throw error;
        }
    }

    public stop(): Promise<void> {
        if (this.stopTask) {
            return this.stopTask;
        }
        if (!this.initTask && !this.bootstrap) {
            return Promise.resolve();
        }
        this.trace.mark("stopping");
        this.stopping = true;
        const errors: unknown[] = [];
        this.stopTask = Promise.resolve().then(async () => {
            try {
                await this.bootstrap?.stop();
            } catch (error) {
                errors.push(error);
            }
            try {
                if (this.cleanup && !this.cleanup.started) {
                    await this.cleanup.stop();
                }
            } catch (error) {
                errors.push(error);
            }
            if (errors.length === 1) {
                throw errors[0];
            }
            if (errors.length > 1) {
                throw Object.assign(new Error("Framework stopping failed."), { errors });
            }
        }).then(() => this.trace.mark("stopped"), error => {
            this.trace.mark("stop-failed", error);
            throw error;
        }).finally(() => { this.stopCompleted = true; });
        // 先保存共享任务，关闭通知中的重入调用复用同一任务。
        try {
            this.events?.event(FrameworkEvent.STOPPING);
        } catch (error) {
            // 原生派发遇到异常会中断；生命周期清理必须继续，错误随停止任务报告。
            errors.push(error);
        }
        // 通知后立即使子 World 失效；具体事件、UI 和 Scene 仍按各 World 的登记清理。
        void this.worlds?.dispose().catch(() => {});
        this.rewardedVideo?.dispose();
        this.purchase?.suspend();
        return this.stopTask;
    }

    private onReady(): void {
        logger.log("[LX] FRAMEWORK INITIALIZED");
    }

    private onStopping(): void {
        logger.log("[LX] FRAMEWORK STOPPING");
    }

    /** 降低空闲内存占用，不强制卸载共享纹理、执行 GC 或影响正在使用的对象。 */
    public trimMemory(): void {
        if (!this.ready) throw new Error("Framework is not running.");
        const errors: unknown[] = [];
        try { this.ui.releaseSceneCaches(); } catch (error) { errors.push(error); }
        try { this.pool.trimIdle(); } catch (error) { errors.push(error); }
        if (errors.length) {
            const failure = new LifetimeCleanupError(errors);
            this.trace.mark("trim-failed", failure);
            throw failure;
        }
        this.trace.mark("trim");
    }

    public snapshot() {
        if (!this.bootstrap || !this.cleanup) {
            throw new Error("Framework has not initialized.");
        }
        return {
            diagnostics: this.trace.snapshot(),
            synchronization: { ...this.synchronization }, bootstrap: this.bootstrap.snapshot(),
            ui: this.ui.snapshot(), scenes: this.scenes.snapshot(), worlds: this.worlds.snapshot(),
            pools: this.pool.snapshot(), config: this.config.snapshot(),
            purchase: this.purchase.snapshot(),
            rewardedVideo: { supported: this.rewardedVideo.supported, busy: this.rewardedVideo.busy },
            pendingCleanup: this.cleanup.pendingCleanup, gc: this.cleanup.gc,
        };
    }

    private async synchronize(synchronization: ApplicationConfig["synchronization"], signal: AbortSignal): Promise<void> {
        if (!synchronization) {
            await this.purchase.reconcile();
            signal.throwIfAborted();
            return;
        }
        try {
            await synchronization.synchronize(signal);
            signal.throwIfAborted();
            await this.purchase.reconcile();
            signal.throwIfAborted();
            this.synchronization.state = "ready";
        } catch (error) {
            this.synchronization.state = signal.aborted ? "cancelled" : "failed";
            throw error;
        }
    }

    private isClean(): boolean {
        const bootstrap = this.bootstrap?.snapshot();
        if (bootstrap && (bootstrap.state !== "stopped" || bootstrap.activeServices.length || bootstrap.pending.length
            || bootstrap.failedStops.length || bootstrap.lateCleanupErrors) || this.cleanup?.pendingCleanup.length) {
            return false;
        }
        const worlds = this.worlds?.snapshot(), scenes = this.scenes?.snapshot(), ui = this.ui?.snapshot();
        return !worlds?.worlds.length && !worlds?.pendingLoads && !worlds?.cleanupFailures
            && !scenes?.scenes.length && !scenes?.pendingTransitions && !scenes?.cleanupFailures
            && !ui?.nativeLoads && !ui?.pendingRequests.length && !ui?.managed.length && !ui?.cleanupFailures
            && !ui?.tips.active && !ui?.tips.queued
            && !this.pool?.snapshot().some(pool => pool.active || pool.pending || pool.idle || pool.loading || pool.cleanupFailures)
            && !this.config?.snapshot().length && !this.purchase?.snapshot().pendingOperations;
    }

    private async stopPurchase(): Promise<void> {
        if (this.purchase) {
            try {
                this.purchaseLifetime?.dispose();
            } finally {
                await this.purchase.stop();
            }
        }
    }

    private disposeRedDots(): void {
        if (RedDotBinding.defaultStore === this.redDots) {
            RedDotBinding.setDefaultStore(undefined);
        }
        this.redDots?.dispose();
    }

    private configureLogStyle(): void {
        const browser = Laya.Browser;
        const environment = Laya.LayaEnv;
        if (environment?.isConch || this.platform.kind === "native") {
            logger.style = "plain";
        } else if (this.platform.kind === "mini-game") {
            logger.style = browser?.onWXMiniGame && browser.onDevTools ? "css" : "plain";
        } else {
            const inEditor = environment?.isEditor || environment?.isPreview && /\bElectron\//.test(browser?.userAgent ?? "");
            logger.style = inEditor ? "laya-editor" : "css";
        }
    }

    private configureScene(scene: BaseGameScene): void {
        scene.configureUI(() => {
            const root = scene.uiRoot;
            if (!(root instanceof Laya.GWidget) || root.destroyed || !scene.contains(root)) {
                throw new Error("Assign uiRoot to a screen-space GWidget inside this scene in the IDE.");
            }
            return this.ui.createSceneUI(root);
        });
    }
}

export const lx = new Lx();
declare global {
    var lx: Lx;
}
globalThis.lx = lx;
