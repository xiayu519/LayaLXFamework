import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const root = resolve(project, "..");
const portable = value => value.split(sep).join("/");

/** 只按路径规划。显式输入适用于无 Git 的独立工程以及修改前的任务。 */
export function normalizeInput(input) {
    const path = input.trim().replaceAll("\\", "/");
    if (!path || path.includes("\0")) throw Error("Empty or invalid input path");
    const base = /^(?:LayaProject|Books|Design|\.agents|\.github|\.codex)(?:\/|$)|^(?:AGENTS\.md|framework\.manifest\.json)$/.test(path)
        ? root : project;
    const local = portable(relative(root, resolve(base, path)));
    if (!local || local === ".." || local.startsWith("../") || isAbsolute(local)) throw Error("Path outside the workspace: " + input);
    return local;
}

export function changedFiles() {
    const result = spawnSync("git", ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames",
        "--untracked-files=all", "--", "."], { cwd: root, windowsHide: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (result.status !== 0) throw Error("Cannot read working tree. Pass paths explicitly, for example src/framework/lx.ts");
    return result.stdout.split("\0").filter(Boolean).map(row => normalizeInput(resolve(root, row.slice(3))));
}

export function planChanges(input) {
    const files = [...new Set(input)].sort();
    const skills = new Set(), checks = new Map(), manual = new Set(), engine = new Set();
    function check(script, reason) {
        if (!checks.has(script)) checks.set(script, new Set());
        checks.get(script).add(reason);
    }
    for (const file of files) {
        const path = file.replace(/^LayaProject\//, "");
        if (/\.md$|^\.agents\/.*\/references\//i.test(path)) {
            manual.add("核对文档差异、相对链接与实际命令");
            continue;
        }
        if (/\.(?:png|jpe?g|webp|atlas|atlascfg|ktx2?|pvr|dds)(?:\.meta)?$|AssetImportPolicy|(?:texture|atlas|image).*(?:audit|convert|encoder|compress|compact)|(?:compact|convert|compress|encode).*?(?:texture|atlas|image)|content-asset-policy/i.test(path)) {
            skills.add("laya-texture");
            check("validate:content-assets", "纹理导入、Alpha 和颜色空间");
            check("audit:textures", "图片尺寸、显存估算、重复文件与导入兼容性");
            if (/^tools\//.test(path)) {
                skills.add("laya-minigame-packaging");
                manual.add("使用实际发布映射和产物目录复核 audit:textures --aliases 与 --output");
            }
            engine.add("真实资产解码和显示验证");
        }
        if (/SceneUI|UIRouter|UIViewLifecycle|UIHitArea|UIBackgroundFitter|UITextEffects|UIDynamicImage|UIPressFeedback|ui-audit|ui-syntax|ui-static-contract|production-compatibility\.browser/.test(path)) {
            skills.add("laya-ui2");
            check("validate:assets", "UI 静态结构及 Runtime 约束");
            engine.add("热区、弹窗层级、背景、文字回收和 UI 循环探针");
        }
        if (/check-architecture|architecture-analysis|ui-syntax/.test(path)) check("check:architecture", "验证 AST 规则和现有调用方");
        if (/^src\//.test(path)) {
            check("typecheck", "生产类型与测试调用方");
            check("check:architecture", "分层、环依赖与引擎使用约束");
            check("test:unit", "运行时契约");
            skills.add("ts-maintainability");
            if (/\/bootstrap\/|\/world\/|\/(?:lx|AppEntry)\.ts/.test(path)) skills.add("lx-architecture");
            if (/\/presentation\/ui\/|\/UI[^/]*\.ts/.test(path)) skills.add("laya-ui2");
            if (/\/presentation\/scene\//.test(path)) skills.add("laya-scene");
            if (/\/lifecycle\/|\/diagnostics\//.test(path)) skills.add("laya-runtime-lifecycle");
            if (/\/platform\/|RewardedVideo/.test(path)) skills.add("laya-platform");
            if (/\/pool\//.test(path)) skills.add("laya-prefab-pool");
            if (/\/(?:content|pool)\/|Loader|Resource/.test(path)) {
                skills.add("laya-resource");
                engine.add("异步加载取消、晚到资源与回收");
            }
            if (/\/platform\//.test(path)) manual.add("按目标宿主验证启动、前后台与 SDK 回调");
            if (/\/audio\//.test(path)) skills.add("laya-audio");
            if (/\/network\//.test(path)) skills.add("client-network");
            if (/\/storage\//.test(path)) skills.add("client-storage");
            if (/\/purchase\//.test(path)) skills.add("iap-client");
            if (/\/content\//.test(path)) skills.add("laya-resource");
            if (/\/performance\//.test(path)) skills.add("laya-render-performance");
            if (!/\/(domain|application)\//.test(path)) engine.add("真实启动、引擎行为和停机");
        } else if (/^assets\/|^settings\/(BuildSettings|ResourceLayout|AssetImportPolicy)/.test(path)) {
            skills.add("laya-assets");
            check("validate:assets", "资产和 UUID");
            check("validate:content-assets", "导入与纹理策略");
            check("validate:resource-layout", "启动依赖与分包边界");
            if (/\.(?:ls|lh)(?:\.meta)?$/i.test(path)) {
                skills.add("laya-ui2");
                check("validate:assets:laya", "原生反序列化");
            }
            engine.add("发布包中的资产引用");
        } else if (/^tests\/(framework|game)\//.test(path)) {
            if (/\.ts$/.test(path)) check("typecheck", "测试类型");
            if (/\.mjs$/.test(path)) manual.add("按探针入口运行对应浏览器测试，独立探针需 --probe");
            else check("test:unit", "运行时测试");
        } else if (/^(tools|tests\/workflow|\.agents)\//.test(path)) {
            if (/\.ts$/.test(path)) check("typecheck", "工具和测试类型");
            check("test:workflow", "工程工具与工作流");
            if (/browser|headless|verify\.mjs/.test(path)) engine.add("浏览器验证链");
        } else if (/^Design\/|^settings\/GameProject/.test(path)) {
            skills.add("luban-tables");
            check("tables:check", "配置与生成物一致性");
        } else if (/^(package(-lock)?\.json|framework\.manifest\.json|tsconfig.*\.json|settings\/|engine\/)/.test(path)) {
            check("check:project", "工程基线");
            if (/package|manifest/.test(path) && existsSync(resolve(root, "framework.manifest.json"))) {
                check("framework:manifest", "分发契约");
            }
            if (/tsconfig|package|engine\//.test(path)) check("typecheck", "编译基线");
            if (/HeadlessValidation|PlayerSettings|CompilerSettings/.test(path)) engine.add("运行入口与探针配置");
            if (/PerformanceBudgets/.test(path)) check("validate:performance", "性能预算配置");
            if (/LayaSourceBaseline|engine\//.test(path)) check("check:engine-source", "引擎源码基线");
        } else {
            manual.add("手工确认未分类路径：" + file);
        }
        if (/minigame|package-audit|release-doctor|BuildSettings|ResourceLayout/i.test(path)) {
            skills.add("laya-minigame-packaging");
            manual.add("按目标平台检查实际产物、发布参数和设备运行结果");
        }
    }
    const press = files.some(file => /UIHitArea|UIPressFeedback|production-compatibility\.browser/.test(file));
    const responsive = files.some(file => /(?:\.(?:lh|ls)(?:\.meta)?$|UIBackgroundFitter|UILayoutService|SceneUI|UIViewLifecycle|ui-audit)/i.test(file));
    if (engine.size) skills.add("laya-headless");
    if (checks.has("validate:assets:laya")) checks.delete("validate:assets");
    return {
        schemaVersion: 1, files, skills: [...skills].sort(),
        checks: [...checks].map(([script, reasons]) => ({ script, reasons: [...reasons] })),
        engine: engine.size ? [{ script: "test:headless", reasons: [...engine] },
            ...(press ? [{ script: "audit:press", reasons: ["原生按压、边缘命中、停用和复用"] }] : []),
            ...(responsive ? [{ script: "audit:matrix", reasons: ["复用本轮构建，覆盖长屏、平板和横向视口"] }] : [])] : [],
        manual: [...manual],
    };
}
