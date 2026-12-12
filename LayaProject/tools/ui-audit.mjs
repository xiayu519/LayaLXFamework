import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { reuse: { type: "boolean" }, matrix: { type: "boolean" } } });
const mode = positionals[0] ?? "all";
if (positionals.length > 1 || !["all", "interaction", "responsive", "lifecycle"].includes(mode)) throw Error("Invalid UI audit mode");

function run(tool, args = [], selected = mode) {
    const result = spawnSync(process.execPath, ["tools/" + tool + ".mjs", ...args], {
        stdio: "inherit", windowsHide: true, env: { ...process.env, LX_UI_AUDIT_MODE: selected },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
}

if (values.reuse) run("validate-build");
// framework 组覆盖真实弹窗、100 次复用与组件验收，专项适配仅需布局探针。
if (values.matrix && (!values.reuse || mode !== "responsive")) throw Error("Use matrix with responsive --reuse");
if (!values.matrix) run(values.reuse ? "test-browser" : "test-headless", mode === "responsive"
    ? ["--suite", "targeted", "--probe", "tools/browser-ui-audit.mjs"] : ["--suite", "framework"]);
if (mode === "all" || mode === "interaction") {
    run("test-browser", ["--suite", "targeted", "--probe", "tests/framework/production-compatibility.browser.mjs"]);
}
if (mode === "all" || mode === "responsive") {
    for (const size of ["390x844", "768x1024", "844x390"]) {
        run("test-browser", ["--suite", "targeted", "--probe", "tools/browser-ui-audit.mjs", "--viewport", size], "responsive");
    }
}
