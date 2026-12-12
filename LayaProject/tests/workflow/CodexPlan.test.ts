import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const { normalizeInput, planChanges } = await import(pathToFileURL(resolve("tools/codex-plan.mjs")).href);

describe("Codex 验证选择", () => {
    it("跨平台路径合并，包括尚未创建的文件，静态建议不触发真实构建", () => {
        const a = normalizeInput("src\\framework\\presentation\\ui\\Example.ts");
        const b = normalizeInput("LayaProject/src/framework/presentation/ui/Example.ts");
        const plan = planChanges([a, b, "LayaProject/assets/bootstrap/ui/Example.lh"]);
        expect(plan.files.length).toBe(2);
        expect(plan.skills).toContain("laya-ui2");
        expect(plan.checks).toContainEqual(expect.objectContaining({ script: "validate:assets:laya" }));
        expect(plan.engine[0].script).toBe("test:headless");
        const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
        for (const step of [...plan.checks, ...plan.engine]) expect(scripts[step.script]).toBeTruthy();
        for (const skill of plan.skills) expect(existsSync("../.agents/skills/" + skill + "/SKILL.md")).toBe(true);
        expect(() => normalizeInput("../../outside.ts")).toThrow("outside");
    });
    it("纯逻辑和说明文档无需引擎，未知路径不可静默通过", () => {
        const docs = planChanges(["AGENTS.md"]);
        expect(docs.checks).toEqual([]);
        expect(docs.manual.length).toBe(1);
        expect(planChanges(["LayaProject/src/framework/domain/Sample.ts"]).engine).toEqual([]);
        expect(planChanges(["unmapped-file"]).manual.length).toBe(1);
    });
    it("便于自动处理的 JSON 输出可区分待验证与已选检查", () => {
        const args = ["tools/codex-check.mjs", "plan", "--json", "src/framework/lx.ts"];
        for (const engine of [false, true]) {
            const result = spawnSync(process.execPath, engine ? [...args, "--engine"] : args, { encoding: "utf8" });
            expect(result.status).toBe(0);
            const report = JSON.parse(result.stdout);
            expect(report.deferred).toHaveLength(engine ? 0 : 1);
            expect(report.outcome).toBe("planned");
            expect(report.results).toEqual([]);
        }
    });
});

it("图像编码工具、图片元数据和界面改动选择完整的验证链", () => {
    const plan = planChanges(["LayaProject/assets/shared/images/sample.png.meta", "LayaProject/assets/shared/images/photo.jpg",
        "LayaProject/tools/texture-audit.mjs", "LayaProject/src/framework/presentation/ui/SceneUI.ts"]);
    expect(plan.skills).toEqual(expect.arrayContaining(["laya-texture", "laya-ui2", "laya-minigame-packaging"]));
    expect(plan.checks).toContainEqual(expect.objectContaining({ script: "audit:textures" }));
    expect(plan.engine).toEqual([expect.objectContaining({ script: "test:headless" }), expect.objectContaining({ script: "audit:matrix" })]);
});
