import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const tool = (name: string) => import(pathToFileURL(resolve("tools/" + name + ".mjs")).href);
const { auditTextures, stageTextures, verifyStage, inside, auditNativeTextures } = await tool("texture-audit");
const { summarize, markdown } = await tool("release-doctor");
let root: string;
const name = "bootstrap/images/a.png", other = "bootstrap/images/b.png";
const put = (path: string, data: string | Buffer) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), data);
};
const meta = (uuid: string, srgb = true) => JSON.stringify({ uuid, importer: { textureType: 2, sRGB: srgb } });
// 16×12 的纯色测试样本。两张 PNG 只差一个红色通道级别，基础测试无需图像库。
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAYAAABr5z2BAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGklEQVR4nGMQMar4TwlmGDXg/2gYVAyHMAAAcKFN0CeBWyAAAAAASUVORK5CYII=", "base64");
const changed = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAYAAABr5z2BAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGklEQVR4nGMQNar4TwlmGDXg/2gYVAyHMAAAllBOkGHD3XAAAAAASUVORK5CYII=", "base64");
const jpeg = Buffer.from("/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAMABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCLAK4O/9k=", "base64");
const webp = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvD8ACAAdQmVIUr/+BiOh/AAA=", "base64");

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "lx-texture-"));
    put("settings/ResourceLayout.json", JSON.stringify({ roots: { bootstrap: "bootstrap", shared: "shared", packages: "packages" } }));
    put("assets/" + name, png);
    put("assets/" + name + ".meta", meta("uid-a"));
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("通用纹理诊断", () => {
    it("默认按文件哈希核对 PNG、JPG、JPEG 及兼容格式，统计分级纹理内存", async () => {
        for (const [ext, data] of [["jpg", jpeg], ["jpeg", jpeg], ["webp", webp]] as const) {
            const path = "assets/bootstrap/images/test." + ext;
            put(path, data);
            put(path + ".meta", meta(ext));
        }
        const audit = await auditTextures(root);
        expect(audit.comparison).toBe("sha256");
        expect(audit.violations).toEqual([]);
        expect(audit.count).toBe(4);
        expect(audit.estimatedRgbaBytes).toBe(4 * 16 * 12 * 4);
        expect(audit.savedBytes).toBe(jpeg.length);
        for (const row of audit.rows) {
            expect(row).toMatchObject({ width: 16, height: 12, estimatedRgbaBytes: 768 });
            expect(row).not.toHaveProperty("pixels");
        }
        put("assets/" + name + ".meta", JSON.stringify({ uuid: "uid-a", importer: { textureType: 2, generateMipmap: true } }));
        const next = await auditTextures(root);
        expect(next.largest[0].estimatedRgbaBytes).toBe((192 + 48 + 12 + 2 + 1) * 4);
    });

    it("拒绝文件头和扩展名不符、非法尺寸和越界路径", async () => {
        put("assets/" + name, jpeg);
        expect((await auditTextures(root)).violations[0]).toContain("extension");
        put("assets/" + name, Buffer.from("broken"));
        expect((await auditTextures(root)).violations[0]).toContain("header");
        expect(() => inside(root, "../outside")).toThrow();
    });

    it("文件字节不同时不能因像素字段均为空而通过，旧授权也不能绕过", async () => {
        put("assets/" + other, changed);
        put("assets/" + other + ".meta", meta("uid-b"));
        const aliases = [{ source: name, target: other, approval: { reason: "manual" } }];
        expect((await auditTextures(root)).savedBytes).toBe(0);
        const audit = await auditTextures(root, aliases);
        expect(audit.violations[0]).toContain("byte-mismatch");
        expect(() => stageTextures(root, audit)).toThrow();
    });
});

describe("精确去重和实际文件核对", () => {
    it("合并相同数据，阻断导入差异、跨包映射和篡改", async () => {
        put("assets/" + other, png);
        put("assets/" + other + ".meta", meta("uid-b"));
        const audit = await auditTextures(root);
        expect(audit.rows.filter((row: { mode: string }) => row.mode === "identical")).toHaveLength(1);
        const dir = stageTextures(root, audit);
        verifyStage(dir, audit);
        expect(audit.violations).toEqual([]);
        writeFileSync(join(dir, audit.rows[0].target), "wrong");
        verifyStage(dir, audit);
        expect(audit.violations.length).toBeGreaterThan(0);
        put("assets/" + other + ".meta", meta("uid-b", false));
        expect((await auditTextures(root, [{ source: name, target: other }])).violations[0]).toContain("incompatible");
        const target = "packages/sample/images/c.png";
        put("assets/" + target, png);
        put("assets/" + target + ".meta", meta("uid-c"));
        expect((await auditTextures(root, [{ source: name, target }])).violations[0]).toContain("incompatible");
    });

    it("原生发布产物核对区分改名缺失、像素变化与原字节", async () => {
        const audit = await auditTextures(root);
        const check = () => auditNativeTextures(root, join(root, "release"), audit.rows);
        expect((await check()).unresolved).toEqual([name]);
        put("release/" + name, png);
        expect((await check()).identical).toBe(1);
        put("release/" + name, changed);
        expect((await check()).violations[0].issue).toBe("byte-mismatch");
    });

    it("按需启用像素比对，解码器缺失时明确失败，像素差异要求匹配的授权", async () => {
        put("assets/" + other, changed);
        put("assets/" + other + ".meta", meta("uid-b"));
        const alias = { source: name, target: other };
        const inspect = (entries: unknown[]) => auditTextures(root, entries, { pixels: true });
        try { createRequire(import.meta.url).resolve("sharp"); }
        catch {
            await expect(inspect([alias])).rejects.toThrow("optional decoder");
            return;
        }
        const audit = await inspect([alias]);
        const row = audit.rows.find((r: { source: string }) => r.source === name);
        expect(row.diff).toEqual({ changedPixels: 192, maxChannelDelta: 1, maxAlphaDelta: 0 });
        expect(() => stageTextures(root, audit)).toThrow();
        const approval = { sourceHash: row.sha256, targetHash: row.targetHash, policyHash: row.policy, reason: "reviewed" };
        const aliases = [{ ...alias, approval }];
        expect((await inspect(aliases)).violations).toEqual([]);
        put("assets/" + other, png);
        expect((await inspect(aliases)).violations).toEqual([]);
        put("assets/" + name, changed);
        expect((await inspect(aliases)).violations[0]).toContain("pixel-mismatch");
    });
});

it("报告区分待复核、失败和跳过，并转义 Markdown", () => {
    expect(summarize([{ status: "WARN" }])).toBe("review-required");
    expect(summarize([{ status: "WARN" }, { status: "SKIP" }])).toBe("failed");
    expect(summarize([{ status: "FAIL" }])).toBe("failed");
    expect(markdown({ steps: [{ name: "test", status: "FAIL", detail: "a|b\nc" }] })).toContain("a b c");
});
