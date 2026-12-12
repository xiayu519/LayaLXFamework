import { inspectUISyntax } from "./ui-syntax.mjs";

const ROOT_CHILDREN = Object.freeze(["full", "safeContent"]);
const SAFE_CHILDREN = Object.freeze(["top", "full", "mid", "bottom"]);

/** 检查挂载 UIViewLifecycle 的 .lh 是否完整静态声明窗口骨架。 */
export function collectStaticUIViewAssetFailures(asset) {
    const failures = [];
    if (!asset || typeof asset !== "object" || Array.isArray(asset)) {
        return ["UIViewLifecycle asset must be an object."];
    }
    if (asset._$type !== "GWidget") failures.push("UIViewLifecycle root must use GWidget.");
    const rootChildren = children(asset);
    checkOrder(rootChildren, ROOT_CHILDREN, "root", failures);
    const rootFull = rootChildren.find(node => node?.name === "full");
    const safe = rootChildren.find(node => node?.name === "safeContent");
    checkWidget(rootFull, "root/full", failures);
    checkWidget(safe, "root/safeContent", failures);
    if (!safe) return failures;
    if (safe.mouseThrough !== true) failures.push("root/safeContent must set mouseThrough=true.");

    const safeChildren = children(safe);
    checkOrder(safeChildren, SAFE_CHILDREN, "safeContent", failures);
    for (const name of SAFE_CHILDREN) {
        const slot = safeChildren.find(node => node?.name === name);
        checkWidget(slot, `safeContent/${name}`, failures);
        if (!slot || children(slot).length > 0) continue;
        if ((name === "top" || name === "bottom") && slot.height !== 0) {
            failures.push(`empty safeContent/${name} must have height=0.`);
        }
        if (slot.mouseThrough !== true) failures.push(`empty safeContent/${name} must set mouseThrough=true.`);
    }
    return failures;
}

/** 固定窗口 Runtime 不得创建显示节点，也不得在脚本中重写静态节点坐标。 */
export function collectStaticUIRuntimeFailures(sourceText) {
    return inspectUISyntax(sourceText, true);
}

function children(node) {
    return Array.isArray(node?._$child) ? node._$child : [];
}

function checkOrder(actual, expected, owner, failures) {
    const names = actual.map(node => node?.name ?? "<unnamed>");
    if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
        failures.push(`${owner} children must be exactly [${expected.join(", ")}], found [${names.join(", ")}].`);
    }
}

function checkWidget(node, path, failures) {
    if (node && node._$type !== "GWidget") failures.push(`${path} must use GWidget.`);
}
