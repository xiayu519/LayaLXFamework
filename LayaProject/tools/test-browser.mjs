import { spawn } from "node:child_process";
import {
    createReadStream,
    existsSync,
    mkdtempSync,
    readFileSync,
    promises as fs,
    statSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket } from "ws";
import { runUIAudit } from "./browser-ui-audit.mjs";
import { runFrameworkProbes } from "./browser-framework-probes.mjs";
import { handleResourceFixture } from "./browser-resource-fixtures.mjs";
import { attachWebSocketProbe, handleNetworkProbe, runNetworkProbes } from "./browser-network-probes.mjs";
import { parseBrowserOptions, runSelectedBrowserProbes } from "./browser-probe-plan.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const environmentGuide = "../Books/LXFamework-Environment.md";
const releaseRoot = join(projectRoot, "release", "web");
const performanceSettings = JSON.parse(readFileSync(join(projectRoot, "settings", "PerformanceBudgets.json"), "utf8"));
const headlessValidation = JSON.parse(readFileSync(join(projectRoot, "settings", "HeadlessValidation.json"), "utf8"));
// 旧配置可通过当前可见路由定位宿主。新配置可显式消除多场景同名路由的歧义。
headlessValidation.uiProbe.loadingRouteId ??= "lx.scene-loading";
const resourceLayout = JSON.parse(readFileSync(join(projectRoot, "settings", "ResourceLayout.json"), "utf8"));
const probeOptions = parseBrowserOptions(process.argv.slice(2));
const extraProbe = probeOptions.probe
    ? (await import(pathToFileURL(resolve(probeOptions.probe)).href)).default
    : undefined;
if (probeOptions.probe && typeof extraProbe !== "function") {
    throw new Error("Probe module must default-export a function returning a browser expression string.");
}
const playerSettings = JSON.parse(readFileSync(join(projectRoot, "settings", "PlayerSettings.json"), "utf8"));
const headlessProfile = performanceSettings.profiles[performanceSettings.headless.profile];
const startupRenderBudget = headlessProfile.scenes[performanceSettings.headless.scene];
const temporaryRoot = resolve(tmpdir());
const profileRoot = mkdtempSync(join(temporaryRoot, "lx-browser-"));
if (!profileRoot.startsWith(`${temporaryRoot}${sep}`)) {
    throw new Error(`Browser profile escaped the temporary directory: ${profileRoot}`);
}
const browserPath = findBrowser();
let browser;
let socket;
const probePng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
);

const server = createServer((request, response) => {
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    } catch {
        response.writeHead(400).end("Bad request");
        return;
    }
    if (pathname === "/favicon.ico") {
        response.writeHead(204).end();
        return;
    }
    if (handleNetworkProbe(request, response, pathname)) return;
    if (handleResourceFixture(request, response, pathname)) return;
    if (pathname === "/__lx_probe_slow.png") {
        setTimeout(() => {
            response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
            response.end(probePng);
        }, 200);
        return;
    }
    if (pathname === "/__lx_probe_fast.png" || pathname === "/__lx_probe_shared.png") {
        response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
        response.end(probePng);
        return;
    }
    const relativePath = pathname === "/" ? "index.html" : pathname.slice(1);
    const filePath = resolve(releaseRoot, relativePath);
    if (filePath !== releaseRoot && !filePath.startsWith(`${releaseRoot}${sep}`)) {
        response.writeHead(403).end("Forbidden");
        return;
    }
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        response.writeHead(404).end("Not found");
        return;
    }
    response.writeHead(200, { "Content-Type": contentType(filePath) });
    createReadStream(filePath).pipe(response);
});

const closeWebSocketProbe = attachWebSocketProbe(server);

try {
    if (!existsSync(join(releaseRoot, "index.html"))) {
        throw new Error("release/web is missing; run npm run build:web first.");
    }
    const address = await listen(server);
    const targetUrl = `http://127.0.0.1:${address.port}/`;
    browser = spawn(browserPath, [
        "--headless=new",
        "--disable-extensions",
        "--no-first-run",
        "--no-default-browser-check",
        "--enable-webgl",
        "--ignore-gpu-blocklist",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
        "--remote-debugging-port=0",
        `--user-data-dir=${profileRoot}`,
        "about:blank",
    ], {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
    });

    const browserWebSocketUrl = await waitForDebugger(browser);
    const debuggerOrigin = new URL(browserWebSocketUrl).origin.replace("ws:", "http:").replace("wss:", "https:");
    const pageTarget = await waitForPageTarget(debuggerOrigin);
    socket = await connect(pageTarget.webSocketDebuggerUrl);
    const cdp = createCdpClient(socket);
    const consoleLines = [];
    const consoleErrors = [];
    const runtimeErrors = [];
    const failedRequests = [];
    const pendingRequests = new Set();

    cdp.on("Runtime.consoleAPICalled", (event) => {
        const line = event.params.args
            .map((item) => item.value ?? item.description ?? "")
            .join(" ");
        consoleLines.push(`${event.params.type}: ${line}`);
        if (event.params.type === "error") {
            consoleErrors.push(line);
        }
    });
    cdp.on("Runtime.exceptionThrown", (event) => {
        runtimeErrors.push(event.params.exceptionDetails.text);
    });
    cdp.on("Network.responseReceived", (event) => {
        if (event.params.response.status >= 400) {
            failedRequests.push(`${event.params.response.status} ${event.params.response.url}`);
        }
    });
    cdp.on("Network.requestWillBeSent", (event) => {
        pendingRequests.add(event.params.requestId);
    });
    cdp.on("Network.loadingFinished", (event) => {
        pendingRequests.delete(event.params.requestId);
    });
    cdp.on("Network.loadingFailed", (event) => {
        pendingRequests.delete(event.params.requestId);
        if (!event.params.canceled) {
            failedRequests.push(`${event.params.errorText} ${event.params.requestId}`);
        }
    });

    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    await cdp.send("Page.enable");
    if (probeOptions.viewport) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
            ...probeOptions.viewport, deviceScaleFactor: 1, mobile: false,
        });
    }
    await cdp.send("Page.navigate", { url: targetUrl });

    let runtimeState;
    try {
        runtimeState = await waitForRuntime(cdp, 20_000);
        headlessValidation.uiProbe.sceneId ??= runtimeState.sceneId;
    } catch (error) {
        const evidence = consoleLines.concat(consoleErrors, runtimeErrors, failedRequests).join(" | ");
        throw new Error(`${error instanceof Error ? error.message : String(error)}; browser evidence: ${evidence || "none"}`);
    }
    await waitForNetworkIdle(pendingRequests, 5_000);
    if (
        !runtimeState.ready
        || !runtimeState.uiReady
        || !runtimeState.configReady
        || !runtimeState.tablesReady
        || (headlessValidation.runtimeConfig
            && runtimeState.configValue !== headlessValidation.runtimeConfig.expected)
        || (headlessValidation.tables
            && runtimeState.tableValue !== headlessValidation.tables.expected)
        || !runtimeState.spineReady
        || runtimeState.spineVersion !== playerSettings.spineVersion
        || !runtimeState.performanceReady
        || !runtimeState.entryReady
        || !runtimeState.ownershipReady
        || (headlessValidation.status
            && runtimeState.statusText !== headlessValidation.status.expected)
        || runtimeState.engineVersion !== "3.4.1"
        || runtimeState.has3D
    ) {
        throw new Error(`unexpected runtime state: ${JSON.stringify(runtimeState)}`);
    }
    if (!consoleLines.some((line) => line.includes(headlessValidation.readyConsole))) {
        throw new Error(`missing '${headlessValidation.readyConsole}' console marker (${consoleLines.join(" | ")})`);
    }
    if (consoleErrors.length > 0 || runtimeErrors.length > 0 || failedRequests.length > 0) {
        throw new Error(`browser errors: ${consoleErrors.concat(runtimeErrors, failedRequests).join(" | ")}`);
    }
    const entryLifecycle = await cdp.send("Runtime.evaluate", {
        expression: `(async () => {
            const ui = globalThis.lx.ui;
            await globalThis.$_main_();
            const startup = await globalThis.Laya.Scene.open(${JSON.stringify(resourceLayout.startupScene)}, false);
            startup.destroy();
            await globalThis.$_main_();
            return globalThis.lx.ready && globalThis.lx.ui === ui && startup.destroyed;
        })()`,
        awaitPromise: true, returnByValue: true,
    });
    if (entryLifecycle.exceptionDetails || entryLifecycle.result?.value !== true) {
        throw new Error(`native entry must survive scene destruction and repeated startup: ${JSON.stringify(entryLifecycle)}`);
    }
    const runBuiltin = async (probe, mode = "all") => {
        const result = await cdp.send("Runtime.evaluate", {
            expression: `(${probe.toString()})(${JSON.stringify(headlessValidation)},${JSON.stringify(mode)})`,
            awaitPromise: true, returnByValue: true,
        });
        if (result.exceptionDetails) {
            throw new Error(`${probe.name}: ${JSON.stringify(result.exceptionDetails)}`);
        }
        console.log(`${probe.name}: ${JSON.stringify(result.result?.value)}`);
    };
    const runExtra = async () => {
        const expression = extraProbe(headlessValidation);
        if (typeof expression !== "string" || !expression.trim()) {
            throw new Error("Probe module returned an empty or non-string browser expression.");
        }
        let timeout;
        try {
            const result = await Promise.race([
                cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
                new Promise((_resolve, reject) => {
                    timeout = setTimeout(() => reject(new Error("Extra browser probe timed out after 30s.")), 30_000);
                }),
            ]);
            if (result.exceptionDetails || result.result?.value?.passed !== true) {
                throw new Error(`Extra browser probe failed: ${JSON.stringify(result)}; browser errors: ${JSON.stringify(consoleErrors.concat(runtimeErrors, failedRequests))}`);
            }
            console.log(`Extra browser probe: ${JSON.stringify(result.result.value)}`);
        } finally { clearTimeout(timeout); }
    };
    const completedProbes = await runSelectedBrowserProbes(probeOptions, {
        lifecycle: () => runEngineLifecycleProbes(cdp),
        network: () => runBuiltin(runNetworkProbes),
        framework: async () => {
            await runBuiltin(runFrameworkProbes);
            const mode = process.env.LX_UI_AUDIT_MODE;
            await runBuiltin(runUIAudit, ["interaction", "lifecycle"].includes(mode) ? mode : "all");
        },
        targeted: runExtra,
    });
    const shutdown = await cdp.send("Runtime.evaluate", {
        expression: `(async () => {
            const validation = ${JSON.stringify(headlessValidation)};
            const services = {
                config: globalThis.lx.config,
                tables: globalThis.lx.tables,
                ui: globalThis.lx.ui,
                pool: globalThis.lx.pool,
                audio: globalThis.lx.audio,
            };
            globalThis.lx.performance.sampleFrames();
            await globalThis.lx.stop();
            const state = globalThis.lx.snapshot();
            let networkStopped = false;
            try { globalThis.lx.network.socket; } catch { networkStopped = true; }
            return {
                ready: globalThis.lx.ready,
                rootStopped: state.bootstrap.state === "stopped" && globalThis.lx.performance.activeSamples === 0
                    && !state.rewardedVideo.busy && state.diagnostics.at(-1)?.stage === "stopped",
                worlds: state.worlds.worlds.length,
                pending: state.bootstrap.pending.length + state.pendingCleanup.length
                    + state.worlds.pendingLoads + state.scenes.pendingTransitions + state.ui.nativeLoads,
                cleanupErrors: state.bootstrap.failedStops.length + state.bootstrap.lateCleanupErrors
                    + state.worlds.cleanupFailures + state.scenes.cleanupFailures + state.ui.cleanupFailures,
                networkStopped,
                configReady: services.config.ready,
                tablesReady: services.tables.ready,
                managedUI: services.ui.snapshot().managed.length,
                sceneUI: services.ui.snapshot().scenes.length,
                pools: services.pool.snapshot().length,
                sfx: services.audio.snapshot().activeSfx,
                configCached: validation.runtimeConfig
                    ? Boolean(globalThis.Laya.loader.getRes(validation.runtimeConfig.url))
                    : false,
                tablesCached: validation.tables
                    ? Boolean(globalThis.Laya.loader.getRes(validation.tables.url))
                    : false,
            };
        })()`,
        awaitPromise: true,
        returnByValue: true,
    });
    const shutdownState = shutdown.result?.value;
    if (shutdown.exceptionDetails
        || shutdownState?.ready !== false
        || shutdownState?.rootStopped !== true
        || shutdownState?.worlds !== 0
        || shutdownState?.pending !== 0
        || shutdownState?.cleanupErrors !== 0
        || shutdownState?.networkStopped !== true
        || shutdownState?.configReady !== false
        || shutdownState?.tablesReady !== false
        || shutdownState?.managedUI !== 0
        || shutdownState?.sceneUI !== 0
        || shutdownState?.pools !== 0
        || shutdownState?.sfx !== 0
        || shutdownState?.configCached !== false
        || shutdownState?.tablesCached !== false) {
        throw new Error(`runtime shutdown did not release every owner: ${JSON.stringify(shutdownState)}`);
    }
    if (consoleErrors.length > 0 || runtimeErrors.length > 0 || failedRequests.length > 0) {
        throw new Error(`browser errors: ${consoleErrors.concat(runtimeErrors, failedRequests).join(" | ")}`);
    }
    console.log(
        `Browser OK: ${runtimeState.title}, LayaAir ${runtimeState.engineVersion}, pure 2D, `
        + `config=${runtimeState.configValue}, tables=${runtimeState.tableValue}, UI/Spine ${runtimeState.spineVersion}/performance ready, `
        + `status=${runtimeState.statusText}, suite=${probeOptions.suite}, probes=${completedProbes.join(",")} passed, clean application shutdown, no errors.`,
    );
} finally {
    closeWebSocketProbe();
    socket?.close();
    if (browser && !browser.killed) {
        browser.kill();
    }
    await close(server);
    await fs.rm(profileRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
}

async function runEngineLifecycleProbes(cdp) {
    const evaluation = await cdp.send("Runtime.evaluate", {
        expression: `(async () => {
            const validation = ${JSON.stringify(headlessValidation)};
            const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            const waitUntil = async (predicate, timeoutMs, label) => {
                const deadline = performance.now() + timeoutMs;
                while (!predicate()) {
                    if (performance.now() >= deadline) {
                        throw new Error(\`Timed out waiting for \${label}.\`);
                    }
                    await delay(20);
                }
            };

            const timerOwner = {};
            let timerCalls = 0;
            globalThis.Laya.timer.once(20, timerOwner, () => { timerCalls += 1; });
            globalThis.Laya.timer.clearAll(timerOwner);
            await delay(60);
            const timerCleared = timerCalls === 0;

            const loader = new globalThis.Laya.GLoader();
            loader.size(8, 8);
            globalThis.Laya.GRoot.inst.addChild(loader);
            loader.src = "__lx_probe_slow.png";
            loader.src = "__lx_probe_fast.png";
            await delay(350);
            const fastTexture = globalThis.Laya.Loader.getRes(
                "__lx_probe_fast.png",
                globalThis.Laya.Loader.IMAGE,
            );
            const loaderLatest = loader.src === "__lx_probe_fast.png"
                && loader.texture === fastTexture
                && !loader.texture?.destroyed;
            loader.src = "";
            const loaderCleared = loader.texture == null;
            loader.destroy();

            const texture = await globalThis.Laya.loader.load(
                "__lx_probe_shared.png",
                globalThis.Laya.Loader.IMAGE,
            );
            const firstSprite = new globalThis.Laya.Sprite();
            const secondSprite = new globalThis.Laya.Sprite();
            firstSprite.graphics.drawTexture(texture, 0, 0, 1, 1);
            secondSprite.graphics.drawTexture(texture, 0, 0, 1, 1);
            globalThis.Laya.stage.addChild(firstSprite);
            globalThis.Laya.stage.addChild(secondSprite);
            const sharedReferenceCount = texture.referenceCount;
            firstSprite.destroy();
            globalThis.Laya.Scene.gc();
            await delay(80);
            const sharedSurvivedFirstOwner = !texture.destroyed && texture.referenceCount > 0;
            secondSprite.destroy();
            await delay(80);
            globalThis.Laya.Scene.gc();
            await delay(150);

            const poolId = "__lx_headless_prefab";
            globalThis.lx.pool.register({
                id: poolId,
                url: validation.uiProbe.prefabUrl,
                maxIdle: 1,
                maxActive: 1,
            });
            const firstNode = await globalThis.lx.pool.acquire(poolId);
            globalThis.lx.pool.release(poolId, firstNode);
            const secondNode = await globalThis.lx.pool.acquire(poolId);
            const poolReused = firstNode === secondNode;
            globalThis.lx.pool.release(poolId, secondNode);
            globalThis.lx.pool.drain(poolId);
            const poolDrained = globalThis.lx.pool.snapshot()
                .find((entry) => entry.id === poolId)?.idle === 0;

            globalThis.lx.ui.tip("Headless tip one");
            globalThis.lx.ui.tip("Headless tip two");
            await waitUntil(() => {
                const snapshot = globalThis.lx.ui.snapshot().tips;
                const root = globalThis.Laya.GRoot.inst;
                const view = Array.from({ length: root.numChildren }, (_, index) => root.getChildAt(index))
                    .find((node) => node.name === "UITip");
                return snapshot.active === 1
                    && snapshot.queued === 1
                    && view?.getChildByName?.("messageText")?.text === "Headless tip one";
            }, 3000, "the first queued tip");
            const firstTip = globalThis.lx.ui.snapshot().tips;
            const tipRoot = globalThis.Laya.GRoot.inst;
            const firstTipView = Array.from({ length: tipRoot.numChildren }, (_, index) => tipRoot.getChildAt(index))
                .find((node) => node.name === "UITip");
            const firstTipQueued = firstTip.active === 1
                && firstTip.queued === 1
                && firstTipView?.getChildByName?.("messageText")?.text === "Headless tip one";
            const firstTipAt = performance.now();
            await waitUntil(() => {
                const snapshot = globalThis.lx.ui.snapshot().tips;
                return snapshot.shown >= 2 && snapshot.active === 2 && snapshot.queued === 0;
            }, 3000, "the second queued tip");
            const secondTip = globalThis.lx.ui.snapshot().tips;
            const tipCadence = performance.now() - firstTipAt >= 450
                && secondTip.shown >= 2
                && secondTip.active === 2
                && secondTip.queued === 0;
            await waitUntil(() => {
                const idle = globalThis.lx.pool.snapshot()
                    .find((entry) => entry.id === "lx.ui.tip")?.idle ?? 0;
                return globalThis.lx.ui.snapshot().tips.active === 0 && idle >= 2;
            }, 3000, "queued tips to return to the pool");
            const idleTips = globalThis.lx.pool.snapshot().find((entry) => entry.id === "lx.ui.tip")?.idle ?? 0;
            const tipsReleased = globalThis.lx.ui.snapshot().tips.active === 0 && idleTips >= 2;
            globalThis.lx.ui.tip("Headless tip three");
            await waitUntil(() => {
                const pool = globalThis.lx.pool.snapshot().find((entry) => entry.id === "lx.ui.tip");
                return pool?.active === 1 && pool.idle >= 1;
            }, 3000, "a pooled tip to be reused");
            const reusedTipPool = globalThis.lx.pool.snapshot()
                .find((entry) => entry.id === "lx.ui.tip");
            const tipReused = reusedTipPool?.active === 1 && reusedTipPool.idle >= 1;
            await waitUntil(
                () => globalThis.lx.ui.snapshot().tips.active === 0,
                3000,
                "the reused tip to finish",
            );

            const sceneUI = globalThis.lx.scenes.get(validation.uiProbe.sceneId)?.ui;
            const statusInfo = sceneUI?.snapshot().views
                .find((entry) => entry.routeId === validation.uiProbe.baseRouteId);
            if (!statusInfo) throw new Error("Scene status view was not available for the UI probe.");
            // 启动流程持有独立进度界面；此测试显式加载已注册的应用窗口。
            const loadingWindow = globalThis.lx.ui.snapshot().managed
                .find((entry) => entry.routeId === validation.uiProbe.loadingRouteId)?.window
                ?? await globalThis.lx.ui.show(validation.uiProbe.loadingRouteId, { phase: "ready", scene: 1, resources: 1, overall: 1 });
            globalThis.lx.ui.close(validation.uiProbe.loadingRouteId, loadingWindow);
            const BaseWindow = Object.getPrototypeOf(loadingWindow.constructor);
            const ProbeWindow = class extends BaseWindow { onBind() {} };
            const routeId = "__lx_headless_modal";
            globalThis.lx.ui.register({
                id: routeId,
                url: validation.uiProbe.prefabUrl,
                layer: 3,
                modal: true,
                multiplicity: "multiple",
                retention: "destroy",
                create: (pane) => new ProbeWindow(pane),
            });
            const popup = await globalThis.lx.ui.show(routeId, validation.uiProbe.args);
            await delay(40);
            const root = globalThis.Laya.GRoot.inst;
            const modalLayer = root.modalLayer;
            const popupIndex = root.getChildIndex(popup);
            const modalIndex = root.getChildIndex(modalLayer);
            const modalOrdered = popupIndex === modalIndex + 1
                && modalIndex >= 0
                && statusInfo.view.parent === sceneUI.root
                && !(statusInfo.view instanceof globalThis.Laya.GWindow)
                && modalLayer.zOrder === popup.zOrder
                && globalThis.lx.ui.getTop()?.window === popup;
            const popupMid = popup.contentPane.getChildByName("safeContent").getChildByName("mid");
            const popupAnimating = popup.hasPopupTransition === true
                && popup.mouseEnabled === false
                && popupMid.scaleX !== 1
                && popup.contentPane.scaleX === 1;
            globalThis.lx.ui.close(routeId, popup);
            await waitUntil(
                () => popup.destroyed
                    && !globalThis.lx.ui.snapshot().managed.some((entry) => entry.routeId === routeId),
                1000,
                "the interrupted popup transition to finish destruction",
            );
            const uiDestroyed = popup.destroyed
                && !globalThis.lx.ui.snapshot().managed.some((entry) => entry.routeId === routeId);

            await delay(80);
            globalThis.Laya.Scene.gc();
            await delay(200);
            const sharedReleasedAfterLastOwner = texture.referenceCount === 0
                && texture.bitmap?.destroyed === true;

            return {
                timerCleared,
                loaderLatest,
                loaderCleared,
                sharedReferenceCount,
                sharedSurvivedFirstOwner,
                sharedReleasedAfterLastOwner,
                poolReused,
                poolDrained,
                firstTipQueued,
                tipCadence,
                tipsReleased,
                tipReused,
                modalOrdered,
                popupAnimating,
                uiDestroyed,
            };
        })()`,
        awaitPromise: true,
        returnByValue: true,
    });
    const result = evaluation.result?.value;
    if (evaluation.exceptionDetails
        || result?.timerCleared !== true
        || result?.loaderLatest !== true
        || result?.loaderCleared !== true
        || result?.sharedReferenceCount < 2
        || result?.sharedSurvivedFirstOwner !== true
        || result?.sharedReleasedAfterLastOwner !== true
        || result?.poolReused !== true
        || result?.poolDrained !== true
        || result?.firstTipQueued !== true
        || result?.tipCadence !== true
        || result?.tipsReleased !== true
        || result?.tipReused !== true
        || result?.modalOrdered !== true
        || result?.popupAnimating !== true
        || result?.uiDestroyed !== true) {
        throw new Error(`engine lifecycle probes failed: ${JSON.stringify({ result, exception: evaluation.exceptionDetails })}`);
    }
    return result;
}

function findBrowser() {
    const candidates = [
        process.env.BROWSER_PATH,
        process.env.EDGE_PATH,
        ...(process.platform === "win32" ? [
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        ] : []),
        ...(process.platform === "darwin" ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            join(homedir(), "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
        ] : []),
        ...(process.platform === "linux" ? [
            "/usr/bin/microsoft-edge",
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
        ] : []),
    ].filter(Boolean);
    const path = candidates.find((candidate) => existsSync(candidate));
    if (!path) {
        throw new Error(`Edge/Chrome/Chromium was not found. Set BROWSER_PATH to a Chromium browser executable. See ${environmentGuide}.`);
    }
    return path;
}

function contentType(path) {
    return ({
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".ls": "application/json; charset=utf-8",
        ".lh": "application/json; charset=utf-8",
        ".png": "image/png",
        ".atlas": "application/json; charset=utf-8",
    })[extname(path).toLowerCase()] ?? "application/octet-stream";
}

function listen(httpServer) {
    return new Promise((resolvePromise, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(0, "127.0.0.1", () => resolvePromise(httpServer.address()));
    });
}

function close(httpServer) {
    if (!httpServer.listening) {
        return Promise.resolve();
    }
    return new Promise((resolvePromise) => httpServer.close(resolvePromise));
}

function waitForDebugger(processHandle) {
    return new Promise((resolvePromise, reject) => {
        let stderr = "";
        const timeout = setTimeout(() => reject(new Error(`browser debugger timeout: ${stderr}`)), 10_000);
        processHandle.once("error", reject);
        processHandle.once("exit", (code) => reject(new Error(`browser exited before debugger was ready (${code}): ${stderr}`)));
        processHandle.stderr.on("data", (chunk) => {
            stderr += chunk.toString();
            const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
            if (match) {
                clearTimeout(timeout);
                resolvePromise(match[1]);
            }
        });
    });
}

async function waitForPageTarget(origin) {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
        const targets = await fetch(`${origin}/json/list`).then((response) => response.json());
        const page = targets.find((target) => target.type === "page");
        if (page?.webSocketDebuggerUrl) {
            return page;
        }
        await delay(50);
    }
    throw new Error("browser page target was not created.");
}

function connect(url) {
    return new Promise((resolvePromise, reject) => {
        const webSocket = new WebSocket(url);
        webSocket.addEventListener("open", () => resolvePromise(webSocket), { once: true });
        webSocket.addEventListener("error", () => reject(new Error("could not connect to browser debugger.")), { once: true });
    });
}

function createCdpClient(webSocket) {
    let sequence = 0;
    const pending = new Map();
    const listeners = new Map();
    webSocket.addEventListener("message", (message) => {
        const payload = JSON.parse(message.data);
        if (payload.id) {
            const request = pending.get(payload.id);
            if (!request) {
                return;
            }
            pending.delete(payload.id);
            if (payload.error) {
                request.reject(new Error(payload.error.message));
            } else {
                request.resolve(payload.result);
            }
            return;
        }
        for (const listener of listeners.get(payload.method) ?? []) {
            listener(payload);
        }
    });
    return {
        send(method, params = {}) {
            const id = ++sequence;
            return new Promise((resolvePromise, reject) => {
                pending.set(id, { resolve: resolvePromise, reject });
                webSocket.send(JSON.stringify({ id, method, params }));
            });
        },
        on(method, listener) {
            const methodListeners = listeners.get(method) ?? [];
            methodListeners.push(listener);
            listeners.set(method, methodListeners);
        },
    };
}

async function waitForRuntime(cdp, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let lastState;
    while (Date.now() < deadline) {
        const evaluation = await cdp.send("Runtime.evaluate", {
            expression: `(() => {
                const validation = ${JSON.stringify(headlessValidation)};
                const findStatusText = (node, depth = 0) => {
                    if (!node || depth > 8) return null;
                    if (validation.status && node.name === validation.status.childName) return node.text ?? null;
                    if (node.contentPane && node.contentPane !== node) {
                        const result = findStatusText(node.contentPane, depth + 1);
                        if (result !== null) return result;
                    }
                    const count = node.numChildren ?? 0;
                    for (let index = 0; index < count; index += 1) {
                        const result = findStatusText(node.getChildAt?.(index), depth + 1);
                        if (result !== null) return result;
                    }
                    return null;
                };
                const statusText = findStatusText(globalThis.Laya?.stage);
                const ready = globalThis.lx?.ready === true;
                const configReady = !validation.runtimeConfig
                    || (ready && globalThis.lx.config.ready === true);
                const tablesReady = !validation.tables
                    || (ready && globalThis.lx.tables.ready === true);
                const configValue = validation.runtimeConfig && configReady
                    ? globalThis.lx.config.require(validation.runtimeConfig.id)?.[validation.runtimeConfig.property] ?? null
                    : null;
                const tableValue = validation.tables && tablesReady
                    ? globalThis.lx.tables.require()?.[validation.tables.table]
                        ?.get(validation.tables.key)?.[validation.tables.property] ?? null
                    : null;
                let render = null;
                let ownershipReady = false;
                let sceneId = validation.uiProbe.sceneId;
                if (ready) {
                    const sample = globalThis.lx.performance.capture();
                    if (sample.statisticsReady) {
                        render = globalThis.lx.performance.assertBudget(${JSON.stringify(startupRenderBudget)}, sample);
                    }
                    const ui = globalThis.lx.ui.snapshot();
                    const expectedRoute = validation.uiProbe?.baseRouteId;
                    if (!sceneId) {
                        const registry = globalThis.lx.scenes;
                        const matches = registry.snapshot().scenes.filter(row => row.loaded && !row.unloading
                            && registry.get(row.routeId)?.ui?.snapshot().views.some(view =>
                                view.routeId === expectedRoute && view.visible));
                        if (matches.length === 1) sceneId = matches[0].routeId;
                    }
                    const sceneUI = sceneId && globalThis.lx.scenes.get(sceneId)?.ui;
                    const statusView = sceneUI?.snapshot().views
                        .find((entry) => entry.routeId === expectedRoute);
                    ownershipReady = (!expectedRoute
                        || (statusView?.visible === true
                            && statusView.view.parent === sceneUI.root
                            && !(statusView.view instanceof globalThis.Laya.GWindow)
                            && sceneUI.snapshot().pendingRequests.length === 0
                            && ui.scenes.some((scene) => scene.views.some((entry) => entry.view === statusView.view))
                            && !ui.managed.some((entry) => entry.routeId === expectedRoute)))
                        && globalThis.lx.res === globalThis.Laya.loader
                        && typeof globalThis.lx.scenes.get === "function"
                        && typeof globalThis.lx.worlds.enter === "function"
                        && typeof globalThis.lx.data.get === "function"
                        && !("scene" in globalThis.lx);
                }
                return {
                    ready,
                    uiReady: ready && Boolean(globalThis.lx.ui),
                    configReady,
                    configValue,
                    tablesReady,
                    tableValue,
                    spineReady: ready && typeof globalThis.Laya.Spine2DRenderNode === "function",
                    spineVersion: globalThis.Laya?.PlayerConfig?.spineVersion ?? null,
                    performanceReady: render !== null
                        && Number.isFinite(render.drawCalls2D)
                        && Number.isFinite(render.drawCalls)
                        && Number.isFinite(render.triangles),
                    ownershipReady, sceneId,
                    render,
                    statusText: statusText ?? null,
                    title: document.title,
                    engineVersion: globalThis.Laya?.LayaEnv?.version ?? null,
                    has3D: typeof globalThis.Laya?.Scene3D === "function",
                    stageChildren: globalThis.Laya?.stage?.numChildren ?? -1,
                    entryReady: typeof globalThis.$_main_ === "function" && typeof globalThis.lx?.stop === "function",
                };
            })()`,
            returnByValue: true,
        });
        const state = evaluation.result?.value;
        lastState = state;
        if (state?.ready
            && state?.uiReady
            && state?.configReady
            && state?.tablesReady
            && state?.performanceReady
            && state?.ownershipReady
            && (!headlessValidation.status || state?.statusText === headlessValidation.status.expected)) {
            return state;
        }
        await delay(100);
    }
    throw new Error(`LXFamework did not reach READY in the browser before timeout: ${JSON.stringify(lastState)}`);
}

function delay(milliseconds) {
    return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

async function waitForNetworkIdle(pendingRequests, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let idleSince;
    while (Date.now() < deadline) {
        if (pendingRequests.size === 0) {
            idleSince ??= Date.now();
            if (Date.now() - idleSince >= 250) {
                return;
            }
        } else {
            idleSince = undefined;
        }
        await delay(50);
    }
    throw new Error(`browser network did not become idle (${pendingRequests.size} request(s) still pending).`);
}
