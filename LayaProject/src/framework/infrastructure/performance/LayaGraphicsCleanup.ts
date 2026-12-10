import type { AppService } from "../../application/lifecycle/AppService";

interface GraphicsElement {
    owner: unknown;
    value2DShaderData: unknown;
    globalShaderData: unknown;
    materialShaderData: unknown;
}
interface GraphicsUnit {
    primitiveShaderData?: Pick<Laya.ShaderData, "setTexture">;
    element?: GraphicsElement;
}

interface GraphicsUnitPool { recover(unit: GraphicsUnit | null): void; }
interface DrawList {
    readonly elements: unknown[];
    readonly length: number;
    clean(): void;
}
interface RenderPass {
    repaint: boolean;
    readonly renderTexture?: unknown;
    readonly _structs: { readonly lists: Map<number, DrawList> };
    readonly _renderElements: DrawList;
    needRender?(): boolean;
    fowardRender(context: unknown, time: number): void;
}

interface WebGraphicsBackend {
    WebGraphicsRenderUnitPool?: GraphicsUnitPool;
    WebRender2DPass?: { prototype: RenderPass };
    WebRenderStruct2D?: { prototype: WebRenderStruct };
    WebGLPrimitiveRenderElement2D?: { prototype: WebGraphicsPrimitive };
    CommandBuffer2D?: { prototype: WebGLCommandBuffer };
}

interface WebGLCommandBuffer {
    readonly cacheData: { rt: { readonly _textures: readonly unknown[] | null } | null };
    _recoverContextState(): void;
}

interface WebGraphicsPrimitive extends GraphicsElement {
    _prepare(context: unknown): void;
    _render(context: {resetFastState?(): void}): void;
}
interface WebRenderStruct {
    readonly pass: RenderPass | null;
    subStruct: WebRenderStruct | null;
    updateChildren(mask:number):void;
}

/** 3.4.1 的 WebRenderStruct2D.InheritData.Pass 位。该枚举仅存在于 WebGL 后端内部。 */
const INHERIT_PASS = 8;

function restoreSubpassInheritance(prototype:WebRenderStruct | undefined): (()=>void) | undefined {
    if (!prototype) return;
    const descriptor=Object.getOwnPropertyDescriptor(prototype,"subStruct");
    const set=descriptor?.set;
    if (!descriptor?.configurable || !set || !descriptor.get) return;
    const setSubStruct=function(this:WebRenderStruct,value:WebRenderStruct | null):void {
        const removing=!value && !!this.subStruct;
        const previous=removing ? this.pass : null;
        set.call(this,value);
        // Sprite 先清除局部 pass，再拆 subStruct。原 setter 在第二步才恢复父 pass，
        // 但只更新后代 Clip/Blend/Global，导致动态后代仍通知空 pass。
        if (removing && this.pass!==previous) this.updateChildren(INHERIT_PASS);
    };
    Object.defineProperty(prototype,"subStruct",{...descriptor,set:setSubStruct});
    return ()=>{
        if (Object.getOwnPropertyDescriptor(prototype,"subStruct")?.set===setSubStruct)
            Object.defineProperty(prototype,"subStruct",descriptor);
    };
}

function guardDisposedRenderTarget(prototype: WebGLCommandBuffer | undefined): (() => void) | undefined {
    if (!prototype || typeof prototype._recoverContextState !== "function") return;
    const original = prototype._recoverContextState;
    const recover = function (this: WebGLCommandBuffer): void {
        // 内嵌预览的离屏命令可能跨过旧目标销毁。原生 WebGLInternalRT.dispose 将 _textures 置空。
        // 只修正恢复快照，保留本次绘制目标及引擎对 viewport、pipeline 和 invertY 的恢复。
        if (this.cacheData.rt?._textures === null) this.cacheData.rt = null;
        original.call(this);
    };
    prototype._recoverContextState = recover;
    return () => {
        if (prototype._recoverContextState === recover) prototype._recoverContextState = original;
    };
}

function guardRetiredPrimitives(prototype: WebGraphicsPrimitive | undefined, retired: WeakMap<object, number>): (() => void) | undefined {
    if (!prototype || typeof prototype._prepare !== "function" || typeof prototype._render !== "function") return;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "_prepare");
    const prepare = prototype._prepare;
    const render = prototype._render;
    const isObsolete = (element: WebGraphicsPrimitive): boolean => {
        const owner = element.owner as {readonly _currentData?: unknown} | null | undefined;
        return owner === null ? retired.has(element) : owner?._currentData === null;
    };
    const prepareLive = function(this: WebGraphicsPrimitive, context: unknown): void {
        if (!isObsolete(this)) prepare.call(this, context);
    };
    const renderLive = function(this: WebGraphicsPrimitive, context: {resetFastState?(): void}): void {
        if (isObsolete(this)) context?.resetFastState?.();
        else render.call(this, context);
    };
    // 旧提交可能持有已归还图元或已销毁的 struct。struct.destroy 会清掉 getClipInfo 所需的 _currentData。
    prototype._prepare = prepareLive;
    prototype._render = renderLive;
    return () => {
        if (prototype._prepare === prepareLive) {
            if (descriptor) Object.defineProperty(prototype, "_prepare", descriptor);
            else Reflect.deleteProperty(prototype, "_prepare");
        }
        if (prototype._render === renderLive) prototype._render = render;
    };
}

/**
 * 针对 v3.4.1 WebGL 后端的绘制元素回收、缓存及子 pass 拆除后的继承。
 * 引擎后端导出了此池，但 LayaAir.d.ts 未声明其内部类型；兼容处理集中在此处。
 * 引用计数通过原生 ShaderData 赋值方法维护；分配、容量限制和复用继续由引擎负责。
 * 不修改 SDK 文件，也不操作私有引用计数器。
 */
export class LayaGraphicsCleanup implements AppService {
    public readonly name = "laya-graphics-cleanup";
    private restore: (() => void) | undefined;

    public start(): void {
        if (this.restore || Laya.LayaEnv?.version !== "3.4.1") {
            return;
        }
        const backend = Laya as unknown as WebGraphicsBackend;
        const pool = backend.WebGraphicsRenderUnitPool;
        const passPrototype = backend.WebRender2DPass?.prototype;
        if (!pool || !passPrototype) {
            return;
        } // 其他后端需分别审查源码并在对应设备验证。
        const undoSubpass=restoreSubpassInheritance(backend.WebRenderStruct2D?.prototype);
        const undoTargetRecovery = guardDisposedRenderTarget(backend.CommandBuffer2D?.prototype);
        const original = pool.recover;
        const draw = passPrototype.fowardRender;
        const needRender = passPrototype.needRender;
        const retired = new Set<GraphicsUnit>();
        const retiredElements = new WeakMap<object, number>();
        const undoPrimitiveGuard = guardRetiredPrimitives(backend.WebGLPrimitiveRenderElement2D?.prototype, retiredElements);
        const revisions = new WeakMap<RenderPass, number>();
        const checkedCaches = new WeakMap<RenderPass, number>();
        let revision = 0;
        const needCurrent = function(this: RenderPass): boolean {
            if (this.renderTexture && !this.repaint && checkedCaches.get(this) !== revision) {
                checkedCaches.set(this, revision);
                const previous = revisions.get(this) ?? revision;
                const list = this._renderElements;
                // PassManager 会先判断离屏目标是否可跳过，之后才会调用 fowardRender。
                // 上次提交之后归还的图元可能已被别的 owner 复用，按归还版本判断。
                if (previous !== revision) for (let i = 0; i < list.length; i++) {
                    const element = list.elements[i] as object;
                    if ((retiredElements.get(element) ?? previous) > previous) {
                        this.repaint = true;
                        break;
                    }
                }
            }
            return needRender!.call(this);
        };
        if (needRender) passPrototype.needRender = needCurrent;
        const drawCurrent = function(this: RenderPass, context: unknown, time: number): void {
            // 离屏与屏幕 pass 可以共用原图元，一个 owner.pass 无法涵盖所有已缓存的绘制列表。
            if (revisions.get(this) !== revision) {
                this.repaint = true;
                revisions.set(this, revision);
            }
            const repaint = this.repaint;
            draw.call(this, context, time);
            if (repaint && !this.repaint) {
                // SortedStructs.reset 只清逻辑长度。空舞台仍可借数组尾项持有刚退出的整棵 UI。
                // 原生 clean 只裁去已提交列表的尾部，下次渲染仍可复用有效部分。
                for (const list of this._structs.lists.values()) {
                    if (list.elements.length > list.length) list.clean();
                }
                const elements = this._renderElements;
                if (elements.elements.length > elements.length) elements.clean();
            }
        };
        passPrototype.fowardRender = drawCurrent;
        const { UNIFORM_SPRITETEXTURE, UNIFORM_SPRITETEXTURE_ARRAY } = Laya.ShaderDefines2D;
        const flush = () => {
            // 同一帧的 fowardRender 完成时会复位标记。新一帧需要从各 owner 的当前列表重新收集。
            if (retired.size) revision++;
            for (const unit of retired) {
                unit.primitiveShaderData?.setTexture(UNIFORM_SPRITETEXTURE, null!);
                unit.primitiveShaderData?.setTexture(UNIFORM_SPRITETEXTURE_ARRAY, null!);
                if (unit.element) {
                    // 同一帧内排在 recover 后面的 pass 可能已经见过归还版本。
                    // owner 真正清空时再次标记，唤醒仍缓存该项的离屏目标。
                    retiredElements.set(unit.element, revision);
                    unit.element.owner = null;
                    unit.element.value2DShaderData = null;
                    unit.element.globalShaderData = null;
                    unit.element.materialShaderData = null;
                }
                original.call(pool, unit);
            }
            retired.clear();
        };
        const recover: GraphicsUnitPool["recover"] = function(unit) {
            if (!unit) return original.call(pool, unit);
            revision++;
            if (unit.element) retiredElements.set(unit.element, revision);
            // Stage 可能已把该 element 排入本帧的绘制列表。提前清理 owner 或复用 geometry 会破坏这次提交。
            if (!retired.size) Laya.timer.frameOnce(1, retired, flush);
            retired.add(unit);
        };
        pool.recover = recover;
        this.restore = () => {
            undoSubpass?.();
            undoPrimitiveGuard?.();
            undoTargetRecovery?.();
            if (pool.recover === recover) {
                pool.recover = original;
            }
            if (passPrototype.fowardRender === drawCurrent) passPrototype.fowardRender = draw;
            if (passPrototype.needRender === needCurrent) passPrototype.needRender = needRender;
            Laya.timer.clear(retired, flush);
            flush();
        };
    }

    public stop(): void {
        this.restore?.();
        this.restore = undefined;
    }
}
