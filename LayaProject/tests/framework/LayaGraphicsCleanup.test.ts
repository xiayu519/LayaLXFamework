import { afterEach, describe, expect, it, vi } from "vitest";
import { LayaGraphicsCleanup } from "../../src/framework/infrastructure/performance/LayaGraphicsCleanup";

afterEach(() => vi.unstubAllGlobals());

function backend(version = "3.4.1") {
    const recover = vi.fn();
    const pool = { recover };
    class Pass {
        repaint=false;
        _structs={lists:new Map()};
        _renderElements={elements:[],length:0,clean:vi.fn()};
        fowardRender(){}
    }
    const frameOnce=vi.fn((_frames:number,_owner:object,_flush:()=>void)=>{}),clear=vi.fn();
    vi.stubGlobal("Laya", { LayaEnv: { version }, WebGraphicsRenderUnitPool: pool,
        timer:{frameOnce,clear}, WebRender2DPass:Pass,
        ShaderDefines2D: { UNIFORM_SPRITETEXTURE: 1, UNIFORM_SPRITETEXTURE_ARRAY: 2 } });
    return { pool, recover, frameOnce, Pass };
}

describe("LayaGraphicsCleanup", () => {
    it("拆除子 pass 后向后代传回父 pass，停止服务后还原引擎 setter", () => {
        backend();
        const parent={name:"screen"},attachment={name:"texture"};
        class Struct {
            pass:object|null=null;
            private sub:object|null=null;
            readonly updateChildren=vi.fn();
            get subStruct(){return this.sub;}
            set subStruct(value:object|null){this.sub=value;this.pass=value?attachment:parent;}
        }
        Object.assign(Laya,{WebRenderStruct2D:Struct});
        const descriptor=Object.getOwnPropertyDescriptor(Struct.prototype,"subStruct");
        const service=new LayaGraphicsCleanup(),node=new Struct();service.start();
        node.subStruct={};expect(node.updateChildren).not.toHaveBeenCalled();
        node.pass=null;node.subStruct=null;
        expect(node.updateChildren.mock.calls).toEqual([[8]]);
        node.subStruct=null;expect(node.updateChildren).toHaveBeenCalledTimes(1);
        service.stop();
        expect(Object.getOwnPropertyDescriptor(Struct.prototype,"subStruct")).toEqual(descriptor);
    });
    it("保留当前帧已排入绘制的元素，帧结束后清理并归还一次", () => {
        const { pool, recover, frameOnce, Pass } = backend();
        const screen=new Pass(),offscreen=new Pass();
        const textures = new Map([[1, {}], [2, {}]]);
        const unit = { primitiveShaderData: { setTexture: (id: number, value: object | null) => textures.set(id, value!) },
            element: { owner: {}, value2DShaderData: {}, globalShaderData: {}, materialShaderData: {} } };
        recover.mockImplementation(function (this: unknown, value) {
            expect(this).toBe(pool);
            if (!value) return;
            expect([...textures.values()]).toEqual([null, null]);
            expect(Object.values(value.element)).toEqual([null, null, null, null]);
        });
        const service = new LayaGraphicsCleanup();
        service.start(); service.start();
        pool.recover(unit); pool.recover(unit); pool.recover(null);
        expect(recover).toHaveBeenCalledTimes(1);
        expect(frameOnce).toHaveBeenCalledOnce();
        expect(Object.values(unit.element).every(value=>value!==null)).toBe(true);
        screen.fowardRender();offscreen.fowardRender();
        expect(screen.repaint&&offscreen.repaint).toBe(true);
        screen.repaint=false;offscreen.repaint=false;
        frameOnce.mock.calls[0][2]();
        screen.fowardRender();offscreen.fowardRender();
        expect(screen.repaint&&offscreen.repaint).toBe(true);
        expect(recover).toHaveBeenCalledTimes(2);
        service.stop(); service.stop();
        expect(pool.recover).toBe(recover);
        service.start(); service.stop();
        expect(pool.recover).toBe(recover);
    });

    it("does not patch other versions or backends", () => {
        const { pool, recover } = backend("3.5.0");
        const service = new LayaGraphicsCleanup();
        service.start(); service.stop();
        expect(pool.recover).toBe(recover);
        vi.stubGlobal("Laya", { LayaEnv: { version: "3.4.1" } });
        expect(() => { service.start(); service.stop(); }).not.toThrow();
    });

    it("原生提交完成后裁去失效尾项，保留仍在绘制的元素", () => {
        const {Pass}=backend();
        const visible={},previous={};
        const list={length:1,elements:[visible,previous],clean(){this.elements.length=this.length;}};
        const pass=new Pass();
        pass._structs.lists.set(0,list);
        Pass.prototype.fowardRender=function(){this.repaint=false;};
        const service=new LayaGraphicsCleanup();
        service.start();
        pass.fowardRender();
        expect(list.elements).toEqual([visible]);
        service.stop();
    });

    it("离屏目标仍缓存已归还的图元时才重新提交", () => {
        const {pool,frameOnce,Pass}=backend();
        Object.assign(Pass.prototype,{renderTexture:{},needRender(this: {repaint:boolean}){return this.repaint;}});
        const cached=new Pass(),unrelated=new Pass();
        const hasWork=(pass:InstanceType<typeof Pass>)=>(pass as unknown as {needRender():boolean}).needRender();
        Pass.prototype.fowardRender=function(){this.repaint=false;};
        const element={owner:{},value2DShaderData:{},globalShaderData:{},materialShaderData:{}};
        Object.assign(cached._renderElements,{elements:[element],length:1});
        const service=new LayaGraphicsCleanup();
        service.start();
        try {
            cached.fowardRender();unrelated.fowardRender();
            expect(hasWork(cached)).toBe(false);
            pool.recover({element});
            expect(hasWork(cached)).toBe(true);
            expect(hasWork(unrelated)).toBe(false);
            // 当前帧之后执行的 pass 仍可能提交 owner 尚未清空的旧图元。
            cached.fowardRender();
            expect(hasWork(cached)).toBe(false);
            frameOnce.mock.calls[0][2]();
            expect(element.owner).toBeNull();
            expect(hasWork(cached)).toBe(true);
            expect(hasWork(unrelated)).toBe(false);
        } finally {service.stop();}
    });

    it("旧提交只跳过已归还且失去 owner 的原始图元", () => {
        const {pool,frameOnce}=backend();
        const prepare=vi.fn(),render=vi.fn(),resetFastState=vi.fn();
        class RenderElement {
            owner:object|null={};
            value2DShaderData=null;
            globalShaderData=null;
            materialShaderData=null;
            _prepare(){prepare();}
            _render(_context?:{resetFastState():void}){render();}
        }
        Object.assign(Laya,{WebGLPrimitiveRenderElement2D:RenderElement});
        const element=new RenderElement(),retired=new RenderElement(),service=new LayaGraphicsCleanup();
        service.start();
        try {
            pool.recover({element:retired});
            retired._prepare();retired._render();
            expect(prepare).toHaveBeenCalledTimes(1);expect(render).toHaveBeenCalledTimes(1);
            frameOnce.mock.calls[0][2]();
            retired._prepare();retired._render();
            expect(prepare).toHaveBeenCalledTimes(1);expect(render).toHaveBeenCalledTimes(1);
            element.owner=null;element._prepare();element._render();
            retired.owner={};retired._prepare();retired._render();
            expect(prepare).toHaveBeenCalledTimes(3);expect(render).toHaveBeenCalledTimes(3);
            // Sprite 已销毁，但提交队列中的 element 仍引用原生 struct。
            element.owner={_currentData:null};
            element._prepare();element._render({resetFastState});
            expect(prepare).toHaveBeenCalledTimes(3);expect(render).toHaveBeenCalledTimes(3);
            expect(resetFastState).toHaveBeenCalledOnce();
        } finally {service.stop();}
    });

    it("does not overwrite a hook installed later by another owner", () => {
        const { pool } = backend();
        const service = new LayaGraphicsCleanup();
        service.start();
        const replacement = vi.fn(); pool.recover = replacement;
        service.stop();
        expect(pool.recover).toBe(replacement);
    });
});
