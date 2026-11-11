import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const fixtureRoots: string[] = [];
const script = resolve("tools/framework-distribution.mjs");
const distributionTestTimeoutMs = 20_000;

afterEach(() => {
    const temporaryRoot = resolve(tmpdir());
    for (const fixture of fixtureRoots.splice(0)) {
        const local = relative(temporaryRoot, resolve(fixture));
        if (!local || local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) {
            throw new Error(`Refusing unsafe fixture cleanup: ${fixture}`);
        }
        rmSync(fixture, { recursive: true, force: true });
    }
});

describe("framework distribution", () => {
    it.each(["LayaProject/assets/bootstrap/**", "LayaProject/assets/bootstrap/ui/UITip.lh", "LayaProject/assets/**"])(
        "rejects ownership of game resources through %s", managed => {
            const source = fixture("lx-framework-asset-contract-");
            writeJson(join(source, "framework.manifest.json"), {
                schemaVersion: 1, name: "LayaLXFamework", version: "1.0.0",
                repository: "https://example.invalid/LayaLXFamework.git", managedPaths: [managed],
            });
            expect(() => run("manifest", "--destination", source)).toThrow(/downstream-owned path/);
        },
    );

    it("preserves editable bootstrap assets, including files released from an old lock", () => {
        const source = fixture("lx-framework-assets-source-");
        const destination = fixture("lx-framework-assets-consumer-");
        writeJson(join(source, "framework.manifest.json"), {
            schemaVersion: 1, name: "LayaLXFamework", version: "1.0.0",
            repository: "https://example.invalid/LayaLXFamework.git", managedPaths: ["framework.manifest.json"],
        });
        const resource = "LayaProject/assets/bootstrap/ui/UITip.lh";
        write(join(source, resource), "upstream starter skin\n");
        write(join(destination, resource), "game custom skin\n");
        const legacy = "LayaProject/assets/bootstrap/framework/ui/Tip.lh";
        write(join(destination, legacy), "legacy game skin\n");
        const owners = ".github/CODEOWNERS";
        write(join(destination, owners), "* @game-maintainer\n");
        // 模拟旧发布版本的持有记录；下次同步应移交归属，不删除资源。
        writeJson(join(destination, ".framework-lock.json"), { files: [{ path: legacy }, { path: owners }] });
        git(source, "init");
        git(source, "config", "user.name", "Framework Test");
        git(source, "config", "user.email", "framework-test@example.invalid");
        git(source, "add", ".");
        git(source, "commit", "-m", "test: publish game-owned bootstrap contract");
        git(source, "tag", "v1.0.0");
        run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0");
        expect(readFileSync(join(destination, resource), "utf8")).toBe("game custom skin\n");
        expect(readFileSync(join(destination, legacy), "utf8")).toBe("legacy game skin\n");
        expect(readFileSync(join(destination, owners), "utf8")).toBe("* @game-maintainer\n");
        const lock = JSON.parse(readFileSync(join(destination, ".framework-lock.json"), "utf8"));
        expect(lock.files.some((entry: { path: string }) => entry.path.includes("/assets/"))).toBe(false);
        write(join(destination, resource), "game revised skin\n");
        expect(run("check", "--destination", destination)).toContain("Framework integrity OK");
    }, distributionTestTimeoutMs);

    it("reports downstream changes without rejecting them, preserves provenance and confirms replacement", () => {
        const source = fixture("lx-framework-source-");
        const destination = fixture("lx-framework-consumer-");
        writeJson(join(source, "framework.manifest.json"), {
            schemaVersion: 1,
            name: "LayaLXFamework",
            version: "1.0.0",
            repository: "https://example.invalid/LayaLXFamework.git",
            managedPaths: [
                "framework.manifest.json",
                "LayaProject/src/framework/**",
            ],
            jsonContracts: {
                "LayaProject/package.json": {
                    scripts: { "check:framework-integrity": "node tools/framework-distribution.mjs check" },
                },
            },
        });
        write(join(source, "LayaProject", "src", "framework", "Example.ts"), "export const value = 1;\n");
        git(source, "init");
        git(source, "config", "user.name", "Framework Test");
        git(source, "config", "user.email", "framework-test@example.invalid");
        git(source, "add", ".");
        git(source, "commit", "-m", "test: publish fixture");
        git(source, "tag", "v1.0.0");

        run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0");
        expect(run("check", "--destination", destination)).toContain("Framework integrity OK");
        expect(run("upstream", "--source", source, "--destination", destination)).toContain("Framework upstream OK");

        const lockPath = join(destination, ".framework-lock.json");
        const currentLock = JSON.parse(readFileSync(lockPath, "utf8"));
        expect(currentLock).toMatchObject({
            schemaVersion: 2,
            source: { mode: "release", ref: "v1.0.0" },
            manifestVersion: "1.0.0",
        });
        const { source: _source, manifestVersion: _manifestVersion, ...legacyLock } = currentLock;
        writeJson(lockPath, { ...legacyLock, schemaVersion: 1, version: "v1.0.0" });
        expect(run("check", "--destination", destination)).toContain("Framework integrity OK");
        expect(run("upstream", "--source", source, "--destination", destination)).toContain("Framework upstream OK");
        run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0");

        const managedFile = join(destination, "LayaProject", "src", "framework", "Example.ts");
        write(managedFile, "export const value = 2;\n");
        const baselineLock = readFileSync(lockPath, "utf8");
        expect(run("check", "--destination", destination)).toContain("Framework local changes:");
        expect(run("upstream", "--source", source, "--destination", destination)).toContain("Framework upstream OK");
        expect(readFileSync(lockPath, "utf8")).toBe(baselineLock);
        expect(() => run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0"))
            .toThrow(/would overwrite local changes/);
        expect(readFileSync(managedFile, "utf8")).toBe("export const value = 2;\n");
        expect(readFileSync(lockPath, "utf8")).toBe(baselineLock);

        rmSync(managedFile);
        expect(run("check", "--destination", destination)).toContain("missing LayaProject/src/framework/Example.ts");
        rmdirSync(join(destination, "LayaProject/src/framework"));
        expect(run("check", "--destination", destination)).toContain("Framework local changes:");
        expect(() => run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0"))
            .toThrow(/locally deleted/);
        write(managedFile, "export const value = 2;\n");

        const lock = JSON.parse(readFileSync(lockPath, "utf8"));
        const entry = lock.files.find((item: { path: string }) => item.path.endsWith("Example.ts"));
        if (!entry) {
            throw new Error("Fixture lock did not contain Example.ts.");
        }
        entry.sha256 = createHash("sha256").update(readFileSync(managedFile)).digest("hex");
        entry.size = statSync(managedFile).size;
        writeJson(lockPath, lock);
        expect(run("check", "--destination", destination)).toContain("Framework integrity OK");
        expect(() => run("upstream", "--source", source, "--destination", destination))
            .toThrow(/Framework upstream verification failed/);

        write(join(destination, "LayaProject", "src", "framework", "DownstreamPatch.ts"), "export {};\n");
        expect(run("check", "--destination", destination)).toContain("unlocked");

        expect(() => run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0"))
            .toThrow(/local-only/);
        run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0", "--overwrite-local");
        expect(run("check", "--destination", destination)).toContain("Framework integrity OK");
        expect(readFileSync(managedFile, "utf8")).toBe("export const value = 1;\n");
        expect(existsSync(join(destination, "LayaProject/src/framework/DownstreamPatch.ts"))).toBe(false);
    }, distributionTestTimeoutMs);

    it("updates a channel snapshot explicitly while keeping the previous commit reproducible", () => {
        const source = fixture("lx-framework-channel-source-");
        const destination = fixture("lx-framework-channel-consumer-");
        writeJson(join(source, "framework.manifest.json"), {
            schemaVersion: 1,
            name: "LayaLXFamework",
            version: "1.0.0",
            repository: "https://example.invalid/LayaLXFamework.git",
            managedPaths: [
                "framework.manifest.json",
                "LayaProject/src/framework/**",
            ],
        });
        const managedFile = join(source, "LayaProject", "src", "framework", "Example.ts");
        write(managedFile, "export const value = 1;\n");
        git(source, "init");
        git(source, "config", "user.name", "Framework Test");
        git(source, "config", "user.email", "framework-test@example.invalid");
        git(source, "add", ".");
        git(source, "commit", "-m", "test: initial channel snapshot");
        git(source, "branch", "-M", "main");

        run("sync", "--repository", source, "--destination", destination, "--channel", "main");
        const firstLock = JSON.parse(readFileSync(join(destination, ".framework-lock.json"), "utf8"));
        expect(firstLock).toMatchObject({
            schemaVersion: 2,
            source: { mode: "snapshot", ref: "main" },
            manifestVersion: "1.0.0",
        });
        expect(readFileSync(join(destination, "LayaProject", "src", "framework", "Example.ts"), "utf8"))
            .toBe("export const value = 1;\n");

        write(managedFile, "export const value = 2;\n");
        git(source, "add", ".");
        git(source, "commit", "-m", "test: advance channel");
        expect(run("upstream", "--repository", source, "--destination", destination))
            .toContain(firstLock.commit);

        run("sync", "--repository", source, "--destination", destination, "--channel", "main");
        const secondLock = JSON.parse(readFileSync(join(destination, ".framework-lock.json"), "utf8"));
        expect(secondLock.commit).not.toBe(firstLock.commit);
        expect(secondLock.source).toEqual({ mode: "snapshot", ref: "main" });
        expect(readFileSync(join(destination, "LayaProject", "src", "framework", "Example.ts"), "utf8"))
            .toBe("export const value = 2;\n");
        expect(run("check", "--destination", destination)).toContain("main snapshot");
        expect(gitOutput(source, "tag")).toBe("");
    }, distributionTestTimeoutMs);

    it("preserves the downstream project resolution while applying PlayerSettings contracts", () => {
        const source = fixture("lx-framework-settings-source-");
        const destination = fixture("lx-framework-settings-consumer-");
        writeJson(join(source, "framework.manifest.json"), {
            schemaVersion: 1,
            name: "LayaLXFamework",
            version: "1.0.0",
            repository: "https://example.invalid/LayaLXFamework.git",
            managedPaths: ["framework.manifest.json"],
            jsonContracts: {
                "LayaProject/settings/PlayerSettings.json": {
                    modules: { "laya.ui": true },
                    addons: { "laya.ui": "ui2" },
                    spineVersion: "3.8",
                },
            },
        });
        const settingsPath = join(destination, "LayaProject", "settings", "PlayerSettings.json");
        writeJson(settingsPath, {
            resolution: {
                designWidth: 720,
                designHeight: 1280,
                scaleMode: "fixedwidth",
                screenMode: "vertical",
            },
            modules: { "laya.ui": false, "laya.d3": false },
            spineVersion: "4.2",
        });
        git(source, "init");
        git(source, "config", "user.name", "Framework Test");
        git(source, "config", "user.email", "framework-test@example.invalid");
        git(source, "add", ".");
        git(source, "commit", "-m", "test: publish settings contract");
        git(source, "tag", "v1.0.0");

        run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0");

        const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
        expect(settings.resolution).toEqual({
            designWidth: 720,
            designHeight: 1280,
            scaleMode: "fixedwidth",
            screenMode: "vertical",
        });
        expect(settings.modules).toEqual({ "laya.ui": true, "laya.d3": false });
        expect(settings.addons).toEqual({ "laya.ui": "ui2" });
        expect(settings.spineVersion).toBe("3.8");
        expect(run("check", "--destination", destination)).toContain("Framework integrity OK");
    }, distributionTestTimeoutMs);

    it("retires unchanged framework scripts while retaining local custom commands", () => {
        const source = fixture("lx-framework-scripts-source-");
        const destination = fixture("lx-framework-scripts-consumer-");
        const manifestPath = join(source, "framework.manifest.json");
        const packagePath = "LayaProject/package.json";
        const manifest = { schemaVersion: 1, name: "LayaLXFamework", version: "1.0.0",
            repository: "https://example.invalid/framework.git", managedPaths: ["framework.manifest.json"],
            jsonContracts: { [packagePath]: { scripts: { retired: "node old.mjs", customized: "node original.mjs" } as Record<string, string> } } };
        writeJson(manifestPath, manifest);
        writeJson(join(source, packagePath), manifest.jsonContracts[packagePath]);
        git(source, "init");
        git(source, "config", "user.name", "Framework Test");
        git(source, "config", "user.email", "framework-test@example.invalid");
        git(source, "add", ".");
        git(source, "commit", "-m", "publish scripts fixture");
        git(source, "tag", "v1.0.0");
        run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0");
        writeJson(join(destination, packagePath), { scripts: {
            retired: "node old.mjs", customized: "node game.mjs", game: "node play.mjs",
        } });
        manifest.version = "1.1.0";
        manifest.jsonContracts[packagePath].scripts = { current: "node current.mjs" };
        writeJson(manifestPath, manifest);
        writeJson(join(source, packagePath), manifest.jsonContracts[packagePath]);
        git(source, "add", ".");
        git(source, "commit", "-m", "retire old scripts");
        git(source, "tag", "v1.1.0");
        run("sync", "--source", source, "--destination", destination, "--ref", "v1.1.0");
        expect(JSON.parse(readFileSync(join(destination, packagePath), "utf8")).scripts).toEqual({
            customized: "node game.mjs", game: "node play.mjs", current: "node current.mjs",
        });
    }, distributionTestTimeoutMs);

    it("removes GitHub workflows retired by a newer framework manifest", () => {
        const source = fixture("lx-framework-workflow-source-");
        const destination = fixture("lx-framework-workflow-consumer-");
        const manifestPath = join(source, "framework.manifest.json");
        const legacyWorkflow = join(source, ".github", "workflows", "release-validation.yml");
        const syncWorkflow = join(source, ".github", "workflows", "framework-sync.yml");
        writeJson(manifestPath, {
            schemaVersion: 1,
            name: "LayaLXFamework",
            version: "1.0.0",
            repository: "https://example.invalid/LayaLXFamework.git",
            managedPaths: [
                ".github/workflows/release-validation.yml",
                "framework.manifest.json",
            ],
        });
        write(legacyWorkflow, "name: Legacy release validation\n");
        git(source, "init");
        git(source, "config", "user.name", "Framework Test");
        git(source, "config", "user.email", "framework-test@example.invalid");
        git(source, "add", ".");
        git(source, "commit", "-m", "test: publish legacy workflow");
        git(source, "tag", "v1.0.0");

        run("sync", "--source", source, "--destination", destination, "--ref", "v1.0.0");
        expect(existsSync(join(destination, ".github", "workflows", "release-validation.yml"))).toBe(true);

        writeJson(manifestPath, {
            schemaVersion: 1,
            name: "LayaLXFamework",
            version: "1.1.0",
            repository: "https://example.invalid/LayaLXFamework.git",
            managedPaths: [
                ".github/workflows/framework-sync.yml",
                "framework.manifest.json",
            ],
        });
        rmSync(legacyWorkflow);
        write(syncWorkflow, "name: Framework sync contract\n");
        git(source, "add", ".");
        git(source, "commit", "-m", "test: replace validation workflows");
        git(source, "tag", "v1.1.0");

        run("sync", "--source", source, "--destination", destination, "--ref", "v1.1.0");
        expect(existsSync(join(destination, ".github", "workflows", "release-validation.yml"))).toBe(false);
        expect(readFileSync(join(destination, ".github", "workflows", "framework-sync.yml"), "utf8"))
            .toContain("Framework sync contract");
    }, distributionTestTimeoutMs);
});

function fixture(prefix: string): string {
    const root = mkdtempSync(join(tmpdir(), prefix));
    fixtureRoots.push(root);
    return root;
}

function git(cwd: string, ...args: string[]): void {
    execFileSync("git", args, { cwd, stdio: "ignore" });
}

function gitOutput(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function run(...args: string[]): string {
    return execFileSync(process.execPath, [script, ...args], {
        cwd: resolve("."),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    });
}

function write(path: string, source: string): void {
    mkdirSync(resolve(path, ".."), { recursive: true });
    writeFileSync(path, source, "utf8");
}

function writeJson(path: string, value: unknown): void {
    write(path, `${JSON.stringify(value, null, 2)}\n`);
}
