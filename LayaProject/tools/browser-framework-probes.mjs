/** 可独立执行的浏览器函数，序列化后使用 awaitPromise/returnByValue 求值。 */
export async function runFrameworkProbes(validation) {
    const { lx, Laya } = globalThis;
    const ui = lx.ui;
    const root = Laya.GRoot.inst;
    const base = lx.scenes.get(validation.uiProbe.sceneId)?.ui.snapshot().views.find((entry) => entry.routeId === validation.uiProbe.baseRouteId);
    if (!base) throw new Error("Framework probe requires a native scene page.");
    // 启动流程直接持有进度界面；应用内的 Loading 按需实例化。
    const loadingWindow = ui.snapshot().managed.find(entry => entry.routeId === validation.uiProbe.loadingRouteId)?.window
        ?? await ui.show(validation.uiProbe.loadingRouteId, { phase: "ready", scene: 1, resources: 1, overall: 1 });
    ui.close(validation.uiProbe.loadingRouteId, loadingWindow);
    const WindowBase = Object.getPrototypeOf(loadingWindow.constructor);
    const assert = (condition, message) => {
        if (!condition) throw new Error(`Framework probe failed: ${message}`);
    };
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const bounded = async (operation, label) => {
        let timer;
        try {
            return await Promise.race([
                operation,
                new Promise((_resolve, reject) => {
                    timer = setTimeout(() => reject(new Error(`Framework probe timed out: ${label}`)), 3000);
                }),
            ]);
        } finally { clearTimeout(timer); }
    };
    const waitUntil = async (predicate, label) => {
        const deadline = performance.now() + 3000;
        while (!predicate()) {
            if (performance.now() > deadline) throw new Error(`Framework probe timed out: ${label}`);
            await delay(10);
        }
    };
    const frame = () => bounded(new Promise((resolve) => Laya.timer.frameOnce(1, {}, resolve)), "engine frame");
    const settled = (operation) => operation.then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, error: String(error) }),
    );
    const prefix = `__lx_framework_probe_${Date.now()}`;
    const live = new Set();
    const isolatedRouters = [];
    let poolRegistered = false;
    const poolId = `${prefix}_pool`;
    class ProbeWindow extends WindowBase {
        constructor(pane) {
            super(pane);
            live.add(this);
            this.lifetime.defer(() => live.delete(this));
        }
        onBind(args, token) { return args.bind?.(this, token, this.presentation); }
    }
    const register = (router, id, options = {}) => router.register({
        id: `${prefix}_${id}`, url: validation.uiProbe.prefabUrl,
        layer: 3, modal: false, layout: "fullscreen", multiplicity: "singleton", retention: "destroy",
        create: (pane) => new ProbeWindow(pane), ...options,
    });
    const modalOrder = (expected) => {
        assert(ui.getTop()?.window === expected, "router top differs from highest modal");
        assert(root.getChildIndex(root.modalLayer) === root.getChildIndex(expected) - 1,
            "modal mask must be immediately below the highest modal");
        assert(root.modalLayer.zOrder === expected.zOrder, "modal mask zOrder differs from highest modal");
    };

    try {
        const history = lx.diagnostics.snapshot();
        const readyIndex = history.findIndex(entry => entry.stage === "ready");
        assert(readyIndex >= 0 && history.findIndex(entry => entry.stage === "started") > readyIndex,
            "startup trace lost initial world ordering");
        const sampler = lx.performance.sampleFrames({ capacity: 4, warmupFrames: 1 });
        for (let index = 0; index < 7; index++) await frame();
        const timings = sampler.snapshot();
        sampler.stop();
        assert(timings?.frames === 4 && timings.p95Ms >= timings.p50Ms && timings.peakMs >= timings.p99Ms
            && lx.performance.activeSamples === 0, "native frame sample window or cleanup failed");

        // 复用验收配置提供的原生窗口，独立宿主，不读任何业务字段。
        const host = new Laya.GWidget();
        root.addChild(host);
        const scoped = ui.createSceneUI(host);
        let session;
        const route = ui.registerView({ id: prefix + "_host", url: validation.uiProbe.prefabUrl,
            bind: (_view, _args, current) => { session = current; } });
        try {
            const pane = await scoped.show(route, {}, { modal: true, closeOnMaskClick: false });
            const source = new Laya.EventDispatcher();
            let count = 0;
            session.listen(source, "sample", () => count++);
            source.event("sample");
            scoped.modalLayer.event(Laya.Event.CLICK, { stopPropagation() {} });
            assert(pane.parent === host && count === 1, "modal override or session listener failed");
            const bounds = { x: 0, y: 0, width: 320, height: 480 };
            const inset = { x: 10, y: 50, width: 300, height: 400 };
            ui.layout.applyView(pane, "fullscreen", false, { viewport: bounds, safeArea: bounds, topSafeArea: inset }, "inset");
            const content = pane.getChildByName("safeContent");
            assert(content.y === 50 && content.width === 300 && content.getChildByName("top").y === 0
                && pane.getChildByName("full").height === 480, "safe content must not move the backdrop");
            const late = session.applyAsync(Promise.resolve(1), () => count++);
            session.close();
            source.event("sample");
            assert(!await late && count === 1, "late result or event leaked after close");
            lx.trimMemory();
            assert(pane.destroyed, "closed scene instance retained after trim");
        } finally {
            scoped.dispose();
            await ui.unregisterView(route);
            host.destroy();
        }
        const layout = ui.layout.snapshot();
        const fullBleed = base.view.getChildByName("full");
        const safeContent = base.view.getChildByName("safeContent");
        const middle = safeContent?.getChildByName("mid");
        assert(layout.viewport.width === root.width && layout.viewport.height === root.height,
            `layout viewport ${JSON.stringify(layout.viewport)} differs from GRoot ${root.width}x${root.height}`);
        assert(fullBleed?.width === root.width && fullBleed?.height === root.height,
            "full-bleed content did not fill the live GRoot");
        assert(safeContent?.x === layout.viewport.x && safeContent?.y === layout.viewport.y
            && safeContent?.width === layout.viewport.width && safeContent?.height === layout.viewport.height,
            "safeContent must retain the full stage coordinate space");
        assert(middle, "full-screen content is missing its middle slot");

        for (const order of ["old-first", "new-first", "old-reject"]) {
            const route = register(ui, `binding_${order}`, { retention: "hide" });
            const window = await ui.show(route, {});
            const cleaned = [];
            const waits = {};
            const bind = (label) => (target, token, scope) => {
                scope.defer(() => cleaned.push(label));
                return new Promise((resolve, reject) => { waits[label] = { resolve, reject }; })
                    .then(() => token.commit(() => { target.probeValue = label; }));
            };
            const first = settled(ui.show(route, { bind: bind("old") }));
            const second = settled(ui.show(route, { bind: bind("new") }));
            if (order === "new-first") {
                waits.new.resolve();
                assert((await bounded(second, "latest binding")).ok, "latest binding did not complete");
                waits.old.resolve();
            } else {
                if (order === "old-reject") waits.old.reject(new Error("expected late binding rejection"));
                else waits.old.resolve();
                assert(!(await bounded(first, "superseded binding")).ok, "superseded binding unexpectedly completed");
                waits.new.resolve();
            }
            assert((await bounded(second, "latest binding")).ok, "latest binding was cancelled by an old operation");
            assert(!(await bounded(first, "superseded binding")).ok, "old binding unexpectedly succeeded");
            await frame();
            assert(!window.destroyed && window.isShowing && window.probeValue === "new", "late write changed the latest window");
            assert(cleaned.join(",") === "old", "old binding cleaned the current presentation");
            ui.close(route.id);
            assert(cleaned.join(",") === "old,new", "closing did not clean the current presentation once");
            window.destroy();
        }

        for (const action of ["close", "destroy", "dispose", "signal"]) {
            const router = new ui.constructor();
            isolatedRouters.push(router);
            const route = register(router, `cancel_${action}`);
            const controller = new AbortController();
            let lateReject;
            let tokenSignal;
            let window;
            const result = settled(router.show(route, {
                bind: (target, token) => {
                    window = target;
                    tokenSignal = token.signal;
                    return new Promise((_resolve, reject) => { lateReject = reject; });
                },
            }, { signal: controller.signal }));
            await waitUntil(() => router.snapshot().pendingRequests.some((request) => request.phase === "binding"), "pending binding diagnostics");
            if (action === "close") router.close(route.id);
            else if (action === "destroy") window.destroy();
            else if (action === "dispose") router.dispose();
            else controller.abort();
            assert(!(await bounded(result, `binding cancellation by ${action}`)).ok, "cancelled binding unexpectedly succeeded");
            assert(tokenSignal.aborted, "binding token did not receive cancellation");
            let drained = false;
            const draining = router.waitForPendingLoads().then(() => { drained = true; });
            await frame();
            assert(!drained, "UI cleanup stopped tracking the underlying binding");
            assert(router.snapshot().pendingRequests.length === 0, "cancelled binding remained pending");
            lateReject(new Error("expected rejection after binding cancellation"));
            await bounded(draining, "UI drain after late binding settlement");
            await frame();
            router.dispose();
        }

        for (const [firstLayer, secondLayer] of [[6, 3], [3, 6], [3, 3]]) {
            const key = `${firstLayer}_${secondLayer}`;
            const firstRoute = register(ui, `modal_first_${key}`, { layer: firstLayer, modal: true });
            const secondRoute = register(ui, `modal_second_${key}`, { layer: secondLayer, modal: true });
            const first = await ui.show(firstRoute, {});
            await frame();
            const second = await ui.show(secondRoute, {});
            await frame();
            modalOrder(firstLayer > secondLayer ? first : second);
            first.bringToFront();
            await frame();
            modalOrder(firstLayer >= secondLayer ? first : second);
            second.bringToFront();
            await frame();
            modalOrder(firstLayer > secondLayer ? first : second);
            ui.close(secondRoute.id);
            await frame();
            modalOrder(first);
            ui.close(firstRoute.id);
        }

        await frame();
        const before = { managed: ui.listManaged().length, children: root.numChildren };
        const counts = { windowCreated: 0, windowDestroyed: 0, poolCreated: 0, poolAcquired: 0, poolReleased: 0 };
        const repeatedRoute = register(ui, "repeat", {
            create: (pane) => {
                const window = new ProbeWindow(pane);
                counts.windowCreated += 1;
                window.lifetime.defer(() => { counts.windowDestroyed += 1; });
                return window;
            },
        });
        lx.pool.register({
            id: poolId, url: validation.uiProbe.prefabUrl, maxIdle: 1, maxActive: 1,
            create: (prefab) => { counts.poolCreated += 1; return prefab.create(); },
            onAcquire: () => { counts.poolAcquired += 1; },
            onRelease: () => { counts.poolReleased += 1; },
        });
        poolRegistered = true;
        for (let cycle = 0; cycle < 100; cycle += 1) {
            const window = await ui.show(repeatedRoute, {});
            const node = await lx.pool.acquire(poolId);
            root.addChild(node);
            await frame();
            lx.pool.release(poolId, node);
            lx.pool.drain(poolId);
            ui.close(repeatedRoute.id);
            await frame();
            assert(window.destroyed && node.destroyed, `cycle ${cycle} retained a node owner`);
            const snapshot = lx.pool.snapshot().find((entry) => entry.id === poolId);
            assert(snapshot?.active === 0 && snapshot.pending === 0 && snapshot.idle === 0
                && snapshot.cleanupFailures === 0, `cycle ${cycle} pool counts did not return to zero`);
            assert(ui.listManaged().length === before.managed && root.numChildren === before.children,
                `cycle ${cycle} UI/root counts did not return to baseline`);
        }
        await ui.waitForPendingLoads();
        await lx.pool.waitForPendingLoads();
        Laya.Scene.gc();
        await frame();
        const after = { managed: ui.listManaged().length, children: root.numChildren };
        assert(Object.values(counts).every((count) => count === 100), "repeat creation/release counts differ");
        assert(ui.snapshot().pendingRequests.length === 0 && ui.snapshot().nativeLoads === 0,
            "repeat cycle left pending UI work");
        assert(before.managed === after.managed && before.children === after.children, "final UI/root counts drifted");
        return {
            timings, startupTrace: true, sceneSession: true, responsiveLayout: true, bindingIsolation: true, bindingCancellation: true, modalOrdering: true,
            repeatCycles: 100, stableCounts: true, before, after, counts,
        };
    } finally {
        const errors = [];
        for (const window of Array.from(live)) {
            try { window.destroy(); } catch (error) { errors.push(error); }
        }
        for (const router of isolatedRouters) {
            try { router.dispose(); } catch (error) { errors.push(error); }
        }
        if (poolRegistered) {
            try { lx.pool.drain(poolId); } catch (error) { errors.push(error); }
        }
        if (errors.length) throw new Error(`Framework probe cleanup failed: ${errors.map(String).join("; ")}`);
    }
}
