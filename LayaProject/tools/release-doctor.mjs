import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { auditPackages, parseAuditOptions } from "./package-audit.mjs";
import { auditNativeTextures, auditTextures, inside, json, project, verifyStage } from "./texture-audit.mjs";
import { releaseChecks } from "./verification-plan.mjs";

export function summarize(steps) {
    if (steps.some(s => s.status === "FAIL" || s.status === "SKIP")) return "failed";
    return steps.some(s => s.status === "WARN") ? "review-required" : "passed";
}

export function markdown(report) {
    const escape = value => String(value).replace(/[|\r\n]/g, " ");
    return ["# 发布质量报告", "", report.at + " · " + report.outcome, "",
        "| 检查 | 状态 | 说明 |", "| --- | --- | --- |",
        ...report.steps.map(s => "| " + escape(s.name) + " | " + s.status + " | " + escape(s.detail) + " |"),
        "", "JSON 文件包含各项耗时、纹理映射、包体统计及运行时探针结果。", ""].join("\n");
}

function packageOptions(platform, config) {
    const flags = [];
    for (const field of ["main-limit-bytes", "subpackage-limit-bytes", "total-limit-bytes", "reserve-bytes"]) {
        if (config[field] !== undefined) flags.push("--" + field, String(config[field]));
    }
    const appId = process.env["LX_" + platform.toUpperCase() + "_APP_ID"];
    if (appId) flags.push("--app-id", appId);
    if (config.strict) flags.push("--strict");
    flags.push("--build-root", "release/" + platform);
    return parseAuditOptions(flags);
}

export async function releaseDoctor(values) {
    if (!process.env.npm_execpath) throw Error("Use npm run release:doctor");
    const steps = [], probes = [];
    const report = { schemaVersion: 1, at: new Date().toISOString(), reusedWebBuild: !!values.reuse, steps, probes, packages: {} };
    function step(name, status, detail, durationMs) {
        steps.push({ name, status, detail, durationMs });
        if (!values.json) console.log("[" + status + "] " + name + " " + detail);
    }
    function run(name) {
        const started = Date.now();
        const result = spawnSync(process.execPath, [process.env.npm_execpath, "run", name], {
            cwd: project, windowsHide: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
        });
        const log = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join("\n");
        let warnings = 0;
        for (const line of log.split(/\r?\n/)) {
            const match = /^(runUIAudit|Extra browser probe|runFrameworkProbes): (\{.*\})$/.exec(line);
            if (match) {
                const value = JSON.parse(match[2]);
                probes.push(value);
                warnings += value.warningCount ?? 0;
            }
        }
        const ok = result.status === 0 && !result.error;
        const checks = { "audit:matrix": "三个附加视口", "audit:press": "原生输入、资源释放与图形回归",
            "test:browser": "完整浏览器验收", "test:headless": "本轮原地构建和完整浏览器验收" };
        const text = ok ? (warnings ? warnings + " 项界面提示" : name === "test" ? log.match(/Tests\s+(\d+ passed)/)?.[1] ?? "" : checks[name] ?? "")
            : "退出码 " + result.status + "，运行 npm run " + name + " 复现";
        if (!ok && !values.json) console.error(log.slice(-3500));
        step(name, ok ? warnings ? "WARN" : "PASS" : "FAIL", text, Date.now() - started);
        return ok;
    }
    run("doctor");
    for (const name of releaseChecks) {
        if (name !== "audit:textures") { run(name); continue; }
        try {
            const aliases = values.aliases ? json(values.aliases).aliases : undefined;
            if (values.aliases && !Array.isArray(aliases)) throw Error("Expected aliases array");
            const audit = report.textures = await auditTextures(project, aliases, { pixels: values.pixels });
            if (values["texture-output"]) verifyStage(resolve(values["texture-output"]), audit);
            const loss = audit.rows.filter(row => row.mode === "approved-loss").length;
            step(name, audit.violations.length ? "FAIL" : loss ? "WARN" : "PASS",
                audit.comparison + " · " + audit.count + " 张源图，预计 RGBA8 占用 " + audit.estimatedRgbaBytes + " B，" + audit.violations.length + " 项异常，" + loss + " 项有损授权");
            if (values.aliases && !values["texture-output"]) step("texture-output", "WARN", "已检查映射，尚未核对物理文件");
        } catch (error) { step(name, "FAIL", error.message); }
    }
    const engine = values.reuse ? ["validate:build", "test:browser"] : ["test:headless"];
    let ready = !steps.some(s => s.status === "FAIL");
    for (const name of [...engine, "audit:matrix", "audit:press"]) {
        if (ready) ready = run(name);
        else step(name, "SKIP", "前置检查失败");
    }
    for (const platform of new Set(values.platform ?? [])) {
        if (!["wxgame", "bytedancegame"].includes(platform)) throw Error("Unsupported platform");
        try {
            const config = values.budgets ? json(values.budgets)[platform] : {};
            if (!config) throw Error("No budget for " + platform);
            const options = packageOptions(platform, config);
            const audit = report.packages[platform] = auditPackages(options);
            for (const entry of ["game.js", "game.json", "project.config.json"]) {
                const file = inside(audit.buildRoot, entry);
                if (!existsSync(file) || !statSync(file).isFile() || !statSync(file).size) {
                    audit.violations.push("Missing or empty " + entry);
                } else if (entry.endsWith(".json")) json(file);
            }
            if (report.textures) {
                const delivered = audit.textures = await auditNativeTextures(project, audit.buildRoot, report.textures.rows, { pixels: values.pixels });
                step(platform + "/textures", delivered.violations.length ? "FAIL" : delivered.unresolved.length ? "WARN" : "PASS",
                    (delivered.identical + delivered.samePixels) + " 张一致，" + delivered.unresolved.length
                    + " 张路径未匹配，" + delivered.violations.length + " 项差异");
            } else step(platform + "/textures", "SKIP", "缺少源图检测结果");
            const complete = options.strict && (options["subpackage-limit-bytes"] || !audit.reports.some(r => r.kind === "subpackage"));
            step(platform, audit.violations.length ? "FAIL" : complete ? "PASS" : "WARN",
                audit.totalBytesLocal + " B · " + (audit.violations.join(", ") || (complete ? "严格校验通过" : "未完成严格预算或 AppID 核验")));
        } catch (error) { step(platform, "FAIL", error.message); }
    }
    if (!values.platform?.length) step("minigame", "WARN", "未选择实际小游戏产物");
    step("device", "WARN", "需在目标设备验收解码、交互、内存及平台接口");
    report.outcome = summarize(steps);
    return report;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { platform: { type: "string", multiple: true },
        aliases: { type: "string" }, "texture-output": { type: "string" }, budgets: { type: "string" },
        pixels: { type: "boolean" }, json: { type: "boolean" }, reuse: { type: "boolean" } } });
    const result = await releaseDoctor(values);
    const dir = inside(project, "local/release-doctor");
    mkdirSync(dir, { recursive: true });
    const output = JSON.stringify(result, null, 2);
    writeFileSync(inside(dir, "report.json"), output + "\n");
    writeFileSync(inside(dir, "report.md"), markdown(result));
    console.log(values.json ? output : result.outcome + " · " + join(dir, "report.md"));
    if (result.outcome === "failed") process.exitCode = 1;
}
