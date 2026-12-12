import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runLayaAir } from "./layaair.mjs";
import { parseAuditOptions, reportPackages } from "./package-audit.mjs";

// 仅使用引擎导出的包，不改写宿主入口、AppID、脚本、资源或平台配额。
const project = fileURLToPath(new URL("../", import.meta.url));
try {
    const [platform, ...args] = process.argv.slice(2);
    if (!["wxgame", "bytedancegame"].includes(platform)) throw Error("Expected wxgame or bytedancegame");
    const options = parseAuditOptions(args);
    if (options["build-root"] || options.json) throw Error("Use analyze:packages for existing builds or JSON output.");
    options["build-root"] = resolve(project, "release", platform);
    runLayaAir(["build", platform, "-p", project, "-o", options["build-root"], "--skip-package-install"], { cwd: project });
    reportPackages(options);
} catch (error) {
    console.error(error.message);
    process.exitCode = 2;
}
