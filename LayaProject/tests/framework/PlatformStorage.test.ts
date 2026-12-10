import {afterEach,describe,expect,it,vi} from "vitest";
import {createDefaultPlatformService} from "../../src/framework/platform/createDefaultPlatformService";
import {AlipayStorageDriver,createPlatformStorageDriver} from "../../src/framework/platform/PlatformStorage";
import {SaveStore} from "../../src/framework/infrastructure/storage/SaveStore";

afterEach(()=>vi.unstubAllGlobals());

function positional(initial: Record<string,unknown> = {}) {
    const values = new Map<string,unknown>(Object.entries(initial));
    return {
        values, getWindowInfo:()=>({windowWidth:390,windowHeight:844}),
        getStorageSync(key:string){return this.values.has(key)?this.values.get(key):"";},
        setStorageSync(key:string,value:string){this.values.set(key,value);},
        removeStorageSync(key:string){this.values.delete(key);},
        getStorageInfoSync:vi.fn(()=>({keys:[...values.keys()]}))
    };
}

describe("平台存储",()=>{
    it.each([["wx","onWXMiniGame"],["tt","onTTMiniGame"],["qq","onQQMiniGame"],["swan","onBDMiniGame"]])(
        "%s 选择真实宿主，沿用旧键且保留原异常", (name,flag)=>{
            vi.stubGlobal("Laya",{Browser:{onMiniGame:true,[flag]:true}});
            const api=positional({old:'{"version":1,"data":21}',empty:"",other:42});
            if(name!=="wx")vi.stubGlobal("wx",positional());
            vi.stubGlobal(name,api);
            const platform=createDefaultPlatformService(),driver=createPlatformStorageDriver(platform);
            expect(platform.miniGameHost).toBe(name);
            const store=new SaveStore(driver,{key:"old",currentVersion:1,
                createDefault:()=>0,validate:(x):x is number=>typeof x==="number"});
            expect(store.load()).toMatchObject({source:"stored",value:21});
            expect(api.getStorageInfoSync).not.toHaveBeenCalled();
            expect(driver.getItem("missing")).toBeNull();
            expect(driver.getItem("empty")).toBe("");
            expect(()=>driver.getItem("other")).toThrow("非字符串");
            expect(api.values.get("other")).toBe(42);
            driver.setItem("new","字"); expect(api.values.get("new")).toBe("字");
            driver.removeItem("new"); expect(driver.getItem("new")).toBeNull();
            api.setStorageSync=()=>{throw Error("quota");};
            expect(()=>store.save(22)).toThrow("write");
            expect(store.load().value).toBe(21);
        });
    it("支付宝的对象协议使用自己的键表，SDK 缺失时报告错误",()=>{
        vi.stubGlobal("Laya",{Browser:{onMiniGame:true,onAlipayMiniGame:true,onWXMiniGame:true}});
        const inner=positional({empty:"",old:"旧档"});
        const api={getSystemInfoSync:inner.getWindowInfo,getStorageInfoSync:inner.getStorageInfoSync,
            getStorageSync:({key}:{key:string})=>({data:inner.values.get(key)??null}),
            setStorageSync:({key,data}:{key:string;data:string})=>inner.setStorageSync(key,data),
            removeStorageSync:({key}:{key:string})=>inner.removeStorageSync(key)};
        vi.stubGlobal("my",api);
        const platform=createDefaultPlatformService(),driver=createPlatformStorageDriver(platform);
        expect(driver.getItem("old")).toBe("旧档");expect(driver.getItem("empty")).toBe("");
        expect(driver.getItem("absent")).toBeNull();driver.setItem("a","123");expect(inner.values.get("a")).toBe("123");
        driver.removeItem("a");expect(driver.getItem("a")).toBeNull();
        vi.stubGlobal("my",{getSystemInfoSync:inner.getWindowInfo});
        expect(()=>createPlatformStorageDriver(platform)).toThrow("ApplicationConfig.storageDriver");
    });
    it("支付宝错误码 11 表示缺键，配额错误、无效读取向上报告",()=>{
        const api={
            getStorageSync:vi.fn(()=>({error:11})),
            removeStorageSync:()=>{throw {error:"11"};},
            setStorageSync:()=>({error:12,errorMessage:"Maximum storage"}),
            getStorageInfoSync:vi.fn(()=>({keys:[]})),
        };
        const driver=new AlipayStorageDriver(api);
        expect(driver.getItem("missing")).toBeNull();
        expect(()=>driver.removeItem("missing")).not.toThrow();
        expect(()=>driver.setItem("existing","value")).toThrow("Maximum storage");
        api.getStorageSync.mockReturnValue({error:2});
        expect(()=>driver.getItem("bad")).toThrow("存储操作失败");
        expect(api.getStorageInfoSync).not.toHaveBeenCalled();
    });
    it("浏览器使用当前 origin 的存储，编辑器使用引擎注册的存储",()=>{
        const browser={getItem:vi.fn(()=>null),setItem:vi.fn(),removeItem:vi.fn()};
        const editor={getItem:vi.fn(()=>""),setItem:vi.fn(),removeItem:vi.fn()};
        vi.stubGlobal("Laya",{Browser:{window:{localStorage:browser}},LocalStorage:editor,LayaEnv:{isEditor:false}});
        const web=createPlatformStorageDriver(createDefaultPlatformService());
        expect(web).toBe(browser);
        web.setItem("k","v");expect(browser.setItem).toHaveBeenCalledWith("k","v");
        vi.stubGlobal("Laya",{Browser:{window:{localStorage:browser}},LocalStorage:editor,LayaEnv:{isEditor:true}});
        expect(createPlatformStorageDriver(createDefaultPlatformService())).toBe(editor);
        expect(editor.setItem).not.toHaveBeenCalled();
    });
});
