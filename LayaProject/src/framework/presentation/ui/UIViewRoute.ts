import type { LifetimeScope } from "../../application/lifecycle/LifetimeScope";
import type { BindingToken } from "../../application/ui/AsyncBindingGuard";
import type { SceneUI } from "./SceneUI";
import type { UIBindings } from "./UIBindings";
import type { UIShowOptions } from "./UIRouter";

/** 静态指定的 GWidget Runtime，预制体根节点带有 UIViewLifecycle，不额外包装 GWindow。 */
export interface UIViewRoute<TArgs, TView extends Laya.GWidget = Laya.GWidget> {
    readonly id: string;
    readonly url: string;
    /** 可选的依赖注入；未提供时调用资源所配置 Runtime 的 onBind(args, session)。 */
    bind?(view: TView, args: TArgs, session: UIViewSession): void | Promise<void>;
    /** 一次已展示界面关闭后执行一次，此时节点可能已销毁。 */
    onClosed?(view: TView, args: TArgs): void;
}

/** 仅改变本次场景展示的模态行为，不修改 Prefab、缓存或应用 GWindow 的配置。 */
export interface UIViewShowOptions extends UIShowOptions {
    readonly modal?: boolean;
    readonly closeOnMaskClick?: boolean;
}

export interface UIViewSession {
    readonly ui: SceneUI;
    readonly token: BindingToken;
    readonly lifetime: LifetimeScope;
    readonly bindData: UIBindings["bindData"];
    readonly bindRedDot: UIBindings["bindRedDot"];
    /** 登记本次展示的原始异步任务；离场/注销等待其结束，回写仍需检查token。也可在同步cleanup中登记释放任务。 */
    track<T>(operation: Promise<T>): Promise<T>;
    /** 跟踪原始任务，仍属本次展示时才同步回写。任务失败照常抛出。 */
    applyAsync<T>(operation: Promise<T>, render: (value: T) => void): Promise<boolean>;
    /** 只移除这次展示的监听，返回值可提前解除。 */
    listen<TArgs extends unknown[]>(source: Laya.EventDispatcher, type: string, listener: (...args: TArgs) => void): () => void;
    /** 子 UI 继承当前宿主，其生命周期不能超出本次展示。 */
    show<TArgs, TView extends Laya.GWidget>(route: UIViewRoute<TArgs, TView>, args: NoInfer<TArgs>, options?: UIViewShowOptions): Promise<TView>;
    show<TArgs>(route: string, args: TArgs, options?: UIViewShowOptions): Promise<Laya.GWidget>;
    /** 取消当前会话正在加载的该路由，并关闭已展示的直接子窗口。 */
    closeChildren(routeId: string): void;
    close(): void;
}
