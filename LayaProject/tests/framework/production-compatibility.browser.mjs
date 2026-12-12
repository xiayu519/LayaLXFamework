import recoverTarget from "./editor-render-target-recovery.browser.mjs";
import detachGraphics from "./graphics-submit-detach.browser.mjs";
import retireGraphics from "./graphics-submit-retirement.browser.mjs";

export default function productionCompatibility() {
    const graphicsProbes = [recoverTarget, detachGraphics, retireGraphics]
        .map(probe => "await (" + probe() + ")");
    return "(async () => { const graphics = [" + graphicsProbes.join(",") + "];"
        + "const resources = await (" + verifyResources + ")();"
        + "const press = await (" + verifyPressFeedback + ")();"
        + "const storage = (" + verifyWebStorage + ")();"
        + "return { passed: graphics.every(result => result.passed) && resources.passed && press.passed && storage.passed, graphics, resources, press, storage }; })()";
}

/** 同一份真实底图、两个图集、一份原生 Prefab 和一个原生渲染目标池。 */
async function verifyResources() {
    const atlasUrl = kind => "/__lx_resource_" + kind + ".atlas?case=shared-page&shared=1";
    const prefabUrl = "/__lx_resource_preloaded.lh";
    const [first, second, prefab] = await Laya.loader.load([
        { url: atlasUrl("a"), type: Laya.Loader.ATLAS },
        { url: atlasUrl("b"), type: Laya.Loader.ATLAS },
        { url: prefabUrl, type: Laya.Loader.HIERARCHY },
    ]);
    const assert = (value, message) => { if (!value) throw new Error(message); };
    assert(first && second && prefab, "真实图集或带预载的 Prefab 加载失败");
    const bitmap = first.textures[0].bitmap;
    assert(first.textures[0] !== second.textures[0] && bitmap === second.textures[0].bitmap,
        "两图集应使用独立页对象并共享底图");
    assert(first.textures[0].scaleRate === 1 && second.textures[0].scaleRate === 2,
        "第二个图集的缩放应只作用于自己的页");

    const owner = Laya.stage.addChild(prefab.create());
    const color = Laya.RenderTargetFormat.R8G8B8A8;
    const pooled = Laya.RenderTexture2D.createFromPool(13, 17, color);
    const active = Laya.RenderTexture2D.createFromPool(19, 23, color);
    const frame = () => new Promise(requestAnimationFrame);
    const timeout = Laya.RenderTexture2D.cleanupTimeout;
    const interval = Laya.RenderTexture2D.cleanupFrameInterval;
    Laya.RenderTexture2D.recoverToPool(pooled);
    try {
        Laya.loader.clearRes(prefabUrl);
        await frame();
        lx.scenes.collectReleasedResources();
        assert(!first.destroyed && !bitmap.destroyed && second.destroyed,
            "存活的 Prefab 实例应保有预载图集及底图，另一图集应可释放");
        assert(pooled.destroyed && !active.destroyed,
            "只回收归还池内的渲染目标");
        assert(timeout === Laya.RenderTexture2D.cleanupTimeout && interval === Laya.RenderTexture2D.cleanupFrameInterval,
            "离场回收应恢复引擎默认池参数");
        owner.destroy(true);
        await frame();
        await frame();
        lx.scenes.collectReleasedResources();
        assert(first.destroyed && bitmap.destroyed, "最后一个 Prefab 实例销毁后应释放共享底图");
        return { passed: true, independentAtlasPages: 2, instancePreloadReleased: true, pooledTargetsReleased: 1 };
    } finally {
        if (!owner.destroyed) owner.destroy(true);
        if (!active.destroyed) active.destroy();
    }
}

/** 在新应用打开可选反馈，用 DOM 鼠标事件驱动原生输入和 CLICK 命中。 */
async function verifyPressFeedback() {
    await lx.stop();
    await lx.init({ tipPrefabUrl: "bootstrap/ui/UITip.lh", uiPressFeedback: true });
    const button = Laya.stage.addChild(new Laya.GWidget());
    button.size(80, 80);
    button.pivot(40, 40);
    button.pos(100, 100);
    button.mouseEnabled = true;
    button.mouseThrough = false;
    button.graphics.drawRect(0, 0, 80, 80, "#4488ff");
    let clicks = 0;
    button.on(Laya.Event.CLICK, button, () => { clicks++; });
    const canvas = document.querySelector("#layaCanvas");
    const stage = Laya.stage;
    const send = (type, x, y) => {
        const point = stage._canvasTransform.transformPoint(
            new Laya.Point(x * stage.clientScaleX, y * stage.clientScaleY),
        );
        canvas.dispatchEvent(new MouseEvent(type, {
            clientX: point.x - window.scrollX, clientY: point.y - window.scrollY,
            bubbles: true, cancelable: true, button: 0, buttons: type === "mousedown" ? 1 : 0,
        }));
    };
    const assert = (value, message) => { if (!value) throw new Error(message); };
    const waitForRest = async (expected = null) => {
        const deadline = performance.now() + 2000;
        while (button.scaleX !== 1 && performance.now() < deadline) {
            await new Promise(requestAnimationFrame);
        }
        assert(button.scaleX === 1 && button.scaleY === 1 && (button.hitArea ?? null) === expected,
            "松手后必须恢复缩放和原命中规则");
    };
    try {
        // 缩放后的几何右边界为 136.8，原命中边界仍是 140。
        send("mousedown", 138, 100);
        assert(button.scaleX === 0.92 && button.scaleY === 0.92, "原生按压未触发缩放 " + JSON.stringify({ x: stage.mouseX, y: stage.mouseY, scale: button.scaleX }));
        send("mouseup", 138, 100);
        assert(clicks === 1, "缩放期间的边缘点击丢失");
        await waitForRest();

        send("mousedown", 100, 100);
        send("mousemove", 190, 100);
        send("mouseup", 190, 100);
        await waitForRest();
        assert(clicks === 1, "移出松手误触按钮");

        const area = button.addComponent(lx.ui.components.UIHitArea);
        area.minWidth = 112;
        send("mousedown", 151, 100);
        send("mouseup", 151, 100);
        await waitForRest(area);
        assert(clicks === 2, "放大的点击边界在按压反馈中丢失");
        send("mousedown", 151, 100);
        area.enabled = false;
        send("mouseup", 151, 100);
        await waitForRest();
        assert(clicks === 2, "禁用后仍命中扩展热区");
        button.grayed = true;
        send("mousedown", 100, 100);
        assert(button.scaleX === 1, "禁用按钮不应触发按压反馈");
        send("mouseup", 100, 100);
        return { passed: true, edgeClick: true, customHitArea: true, outsideRelease: true, disabled: true };
    } finally {
        button.destroy(true);
    }
}

function verifyWebStorage() {
    const storage = lx.storageDriver;
    const key = "lx-probe:" + crypto.randomUUID();
    try {
        if (storage.getItem(key) !== null) throw new Error("缺失键应返回 null");
        localStorage.setItem(key, "");
        if (storage.getItem(key) !== "") throw new Error("应保留已有空字符串");
        storage.setItem(key, "probe");
        if (localStorage.getItem(key) !== "probe") throw new Error("应写入同一 origin 的存储");
        storage.removeItem(key);
        if (localStorage.getItem(key) !== null) throw new Error("应从原生存储删除键");
        return { passed: true, missingDistinctFromEmpty: true, nativeRoundTrip: true };
    } finally {
        localStorage.removeItem(key);
    }
}
