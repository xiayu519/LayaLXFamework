import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { changedFiles, normalizeInput, planChanges } from "./codex-plan.mjs";

const project = fileURLToPath(new URL("../", import.meta.url));
const json = process.argv.includes("--json");

function execute({ script }) {
    const start = Date.now();
    // 脚本只来自固定的分类表。文件名不作为命令、脚本名或 shell 参数执行。
    const result = spawnSync(process.execPath, [process.env.npm_execpath, "run", script], {
        cwd: project, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
        stdio: json ? "pipe" : "inherit",
    });
    const ok = result.status === 0 && !result.error;
    return { script, ok, elapsedMs: Date.now() - start, exitCode: result.status,
        ...(!ok && json ? { tail: [result.stdout, result.stderr, result.error?.message].filter(Boolean).join("\n").slice(-4000) } : {}) };
}

try {
    const [mode, ...args] = process.argv.slice(2);
    if (!["plan", "check"].includes(mode)) throw Error("Expected plan or check");
    const { values, positionals } = parseArgs({ args, allowPositionals: true,
        options: { json: { type: "boolean" }, engine: { type: "boolean" } } });
    const plan = planChanges(positionals.length ? positionals.map(normalizeInput) : changedFiles());
    const selected = [...plan.checks, ...(values.engine ? plan.engine : [])];
    const deferred = values.engine ? [] : plan.engine;
    if (!json) {
        console.log("[codex] files:", plan.files.length, "| skills:", plan.skills.join(", ") || "-");
        for (const step of selected) console.log("npm run", step.script, "—", step.reasons.join("、"));
        for (const step of deferred) console.log("[optional --engine]", step.script, "—", step.reasons.join("、"));
        for (const item of plan.manual) console.log("[review]", item);
    }
    if (mode === "check" && !process.env.npm_execpath) throw Error("Run checks via npm run codex:check");
    const results = [];
    if (mode === "check") for (const step of selected) {
        if (["audit:matrix", "audit:press"].includes(step.script) && !results.some(r => r.script === "test:headless" && r.ok)) {
            results.push({ script: step.script, ok: false, skipped: true, reason: "缺少本轮成功构建" });
        } else results.push(execute(step));
    }
    const outcome = mode === "plan" ? "planned" : !plan.files.length ? "no-changes"
        : results.some(item => !item.ok) ? "failed" : deferred.length || plan.manual.length ? "review-required" : "passed";
    if (json) console.log(JSON.stringify({ ...plan, selected, deferred, results, outcome }, null, 2));
    else console.log("[codex]", outcome, ...results.filter(row => !row.ok).map(row => row.script));
    if (outcome === "failed") process.exitCode = 1;
} catch (error) {
    if (json) console.log(JSON.stringify({ schemaVersion: 1, outcome: "error", error: error.message }));
    else console.error(error.message);
    process.exitCode = 2;
}
