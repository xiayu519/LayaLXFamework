import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const { parseAuditOptions, auditPackages } = await import(pathToFileURL(resolve("tools/package-audit.mjs")).href);

function fixture(run: (dir: string) => void) {
    const dir = mkdtempSync(join(tmpdir(), "lx-size-"));
    try {
        for (const segment of ["assets", "remote", "assets/nested"]) mkdirSync(join(dir, segment));
        writeFileSync(join(dir, "assets", "a.bin"), Buffer.alloc(9));
        writeFileSync(join(dir, "remote", "b.bin"), Buffer.alloc(1000));
        writeFileSync(join(dir, "game.js"), "run()");
        writeFileSync(join(dir, "game.json"), JSON.stringify({ subPackages: [{ root: "assets/" }] }));
        writeFileSync(join(dir, "project.config.json"), JSON.stringify({ appid: "fixture" }));
        run(dir);
    } finally { rmSync(dir, { recursive: true, force: true }); }
}
const settings = { enableSubpackages: true, subpackages: [{ path: "assets" }, { path: "remote", remote: true }] };
describe("包体检查", () => {
    it("本地总量排除远程资源，测量不能误报为预算通过", () => fixture(dir => {
        const plain = { "build-root": dir };
        const { reports, totalBytesLocal, outcome } = auditPackages(plain, settings);
        expect(outcome).toBe("measured-only");
        expect(totalBytesLocal).toBe(reports[0].bytes + 9);
        expect(reports[1].largest[0]).toEqual({ path: "a.bin", bytes: 9 });
        expect(reports[2].bytes).toBe(1000);
        const flags = parseAuditOptions(["--strict", "--build-root", dir, "--app-id", "fixture",
            "--main-limit-bytes", String(reports[0].bytes), "--total-limit-bytes", String(totalBytesLocal),
            "--subpackage-limit-bytes", "9"]);
        expect(auditPackages(flags, settings).outcome).toBe("passed");
        expect(auditPackages({ ...flags, "reserve-bytes": 1 }, settings).outcome).toBe("failed");
        expect(auditPackages({ ...flags, "app-id": "other" }, settings).violations).toContain("Missing, development or unexpected AppID");
    }));
    it("实际拆包漂移、空包、嵌套、重复路径和目录越界不能通过", () => fixture(dir => {
        const plain = { "build-root": dir };
        expect(auditPackages(plain, { enableSubpackages: false }).outcome).toBe("failed");
        for (const root of ["assets/nested", "assets", "../escape", "/root"]) {
            writeFileSync(join(dir, "game.json"), JSON.stringify({ subpackages: [{ root: "assets" }, { root }] }));
            expect(() => auditPackages(plain, settings)).toThrow();
        }
        writeFileSync(join(dir, "game.json"), JSON.stringify({ subpackages: [{ root: "assets/nested" }] }));
        expect(auditPackages(plain, settings).violations).toContain("Empty package: assets/nested");
    }));
    it("严格模式必须显式传入目标身份和限额", () => {
        expect(() => parseAuditOptions(["--strict"])).toThrow(/requires/);
        expect(() => parseAuditOptions(["--reserve-bytes", "5"])).toThrow(/requires/);
        expect(() => parseAuditOptions(["--total-limit-bytes", "0"])).toThrow(/Invalid/);
    });
});
