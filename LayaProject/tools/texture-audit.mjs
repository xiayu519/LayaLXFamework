import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readImageHeader } from "./content-asset-policy.mjs";

export const project = fileURLToPath(new URL("../", import.meta.url));
export const digest = data => createHash("sha256").update(data).digest("hex");
export const json = file => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));

export function inside(root, relative) {
    if (!relative || /[:\\\0]/.test(relative) || relative.split("/").some(s => !s || s === "." || s === "..")) {
        throw Error("Unsafe relative path: " + relative);
    }
    let result = resolve(root);
    for (const name of relative.split("/")) {
        result = join(result, name);
        if (lstatSync(result, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error("Symbolic link: " + result);
    }
    return result;
}

export function* files(root, dir) {
    const base = inside(root, dir);
    if (!existsSync(base)) return;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
        const path = dir + "/" + entry.name;
        if (entry.isDirectory()) yield* files(root, path);
        else if (entry.isFile()) yield path;
        else throw Error("Unsupported asset entry: " + path);
    }
}

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    return value && typeof value === "object"
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
}

async function pixelDecoder() {
    try { return (await import("sharp")).default; }
    catch (error) {
        throw Error("Pixel audit requires the optional decoder. Run npm install --no-save sharp@0.34.5 or omit --pixels. " + error.message);
    }
}

async function decode(input, sharp) {
    const image = sharp(input, { failOn: "warning", limitInputPixels: 4096 * 4096 });
    const m = await image.metadata();
    if ((m.pages ?? 1) > 1 || (m.orientation ?? 1) !== 1 || m.depth !== "uchar") {
        throw Error("Only single-frame, upright 8-bit textures are supported");
    }
    const rgba = await image.ensureAlpha().toColourspace("srgb").raw().toBuffer();
    return { rgba, width: m.width, height: m.height, profile: m.icc ? digest(m.icc) : "", format: m.format };
}

export function difference(a, b) {
    if (a.length !== b.length) throw Error("Pixel lengths differ");
    let changedPixels = 0, maxChannelDelta = 0, maxAlphaDelta = 0;
    for (let i = 0; i < a.length; i += 4) {
        const alpha = Math.abs(a[i + 3] - b[i + 3]);
        const delta = Math.max(alpha, Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
        if (delta) changedPixels++;
        maxChannelDelta = Math.max(maxChannelDelta, delta);
        maxAlphaDelta = Math.max(maxAlphaDelta, alpha);
    }
    return { changedPixels, maxChannelDelta, maxAlphaDelta };
}

export function texturePaths(root) {
    const { bootstrap, shared, packages } = json(join(root, "settings/ResourceLayout.json")).roots;
    const paths = new Map();
    const config = inside(root, "settings/BuildSettings.json");
    const settings = existsSync(config) ? json(config) : {};
    const packagesInBuild = settings.enableSubpackages ? settings.subpackages
        .map(row => row.path.replace(/\/+$/, "") + "/").sort((a, b) => b.length - a.length) : [];
    for (const dir of [bootstrap, shared, packages]) {
        for (const path of files(root, "assets/" + dir)) {
            if (!/\.(png|webp|jpe?g)$/i.test(path)) continue;
            const source = path.slice(7);
            const zone = dir === packages ? source.split("/").slice(0, 2).join("/") : dir;
            const subpackage = packagesInBuild.find(prefix => source.startsWith(prefix));
            paths.set(source, subpackage ? zone + ":" + subpackage : zone);
        }
    }
    return paths;
}

// 按 RGBA8 估算各级纹理字节。实际平台格式、图集及驱动开销需在设备上复核。
function estimateRgbaBytes(width, height, mipmaps) {
    let total = 0;
    for (;;) {
        total += width * height * 4;
        if (!mipmaps || (width === 1 && height === 1)) return total;
        width = Math.max(1, Math.floor(width / 2));
        height = Math.max(1, Math.floor(height / 2));
    }
}

async function describe(root, source, scope, decoder) {
    const file = inside(root, "assets/" + source);
    const bytes = readFileSync(file);
    const { importer, uuid } = json(inside(root, "assets/" + source + ".meta"));
    if (!uuid || !importer) throw Error("Missing UUID or importer");
    const header = readImageHeader(bytes);
    if (!header?.width || !header.height || !Number.isSafeInteger(header.width * header.height * 8)) throw Error("Invalid image header");
    const { width, height, format } = header;
    if (!source.toLowerCase().endsWith("." + format) && !(format === "jpeg" && /\.jpg$/i.test(source))) {
        throw Error("Image format does not match extension");
    }
    const decoded = decoder ? await decode(bytes, decoder) : undefined;
    if (decoded && (width !== decoded.width || height !== decoded.height || format !== decoded.format)) {
        throw Error("Decoded image does not match its header");
    }
    const policy = digest(JSON.stringify(canonical({ importer, profile: decoded?.profile, width, height, format })));
    return { source, scope, uuid, width, height, format, policy, sha256: digest(bytes),
        ...(decoded ? { pixels: digest(decoded.rgba) } : {}), bytes: bytes.length,
        estimatedRgbaBytes: estimateRgbaBytes(width, height, importer.generateMipmap) };
}

/** 只对同包同规格的精确重复做自动规划。显式清单完全取代自动规划。 */
export async function auditTextures(root, aliases, { pixels = false } = {}) {
    const decoder = pixels ? await pixelDecoder() : undefined;
    const keyFor = row => [row.scope, row.policy, row.pixels ?? row.sha256].join(":");
    const entries = new Map(), candidates = new Map(), violations = [], rows = [];
    for (const [source, scope] of texturePaths(root)) {
        try {
            const row = await describe(root, source, scope, decoder);
            entries.set(source, row);
            const key = keyFor(row);
            if (!candidates.has(key) || candidates.get(key).bytes > row.bytes) candidates.set(key, row);
        } catch (error) { violations.push(source + ": " + error.message); }
    }
    const overrides = new Map();
    if (aliases !== undefined) {
        if (!Array.isArray(aliases)) throw Error("Expected aliases array");
        for (const alias of aliases) {
            if (!entries.has(alias.source) || !entries.has(alias.target) || overrides.has(alias.source)
                || alias.source === alias.target) throw Error("Invalid or duplicate alias: " + alias.source);
            overrides.set(alias.source, alias);
        }
    }
    let savedBytes = 0;
    for (const row of entries.values()) {
        const alias = overrides.get(row.source);
        const target = aliases === undefined ? candidates.get(keyFor(row))
            : alias ? entries.get(alias.target) : row;
        let mode = "original", diff;
        if (target !== row) {
            if (overrides.has(target.source) || row.policy !== target.policy || row.scope !== target.scope) {
                mode = "incompatible";
            } else if (row.sha256 === target.sha256) mode = "identical";
            else if (!decoder) mode = "byte-mismatch";
            else if (row.pixels === target.pixels) mode = "rgba";
            else {
                const read = async path => (await decode(inside(root, "assets/" + path), decoder)).rgba;
                diff = difference(await read(row.source), await read(target.source));
                const review = alias?.approval;
                mode = review?.sourceHash === row.sha256 && review.targetHash === target.sha256
                    && review.policyHash === row.policy && typeof review.reason === "string" && review.reason.trim()
                    ? "approved-loss" : "pixel-mismatch";
            }
            if (["incompatible", "byte-mismatch", "pixel-mismatch"].includes(mode)) violations.push(row.source + " -> " + target.source + ": " + mode);
            else savedBytes += row.bytes;
        }
        rows.push({ ...row, target: target.source, targetHash: target.sha256, mode, diff,
            reason: mode === "approved-loss" ? alias.approval.reason : undefined });
    }
    const estimatedRgbaBytes = rows.reduce((total, row) => total + row.estimatedRgbaBytes, 0);
    const largest = [...rows].sort((a, b) => b.estimatedRgbaBytes - a.estimatedRgbaBytes).slice(0, 5)
        .map(({ source, width, height, estimatedRgbaBytes }) => ({ source, width, height, estimatedRgbaBytes }));
    return { version: 2, comparison: decoder ? "rgba" : "sha256", count: rows.length, estimatedRgbaBytes,
        largest, savedBytes, rows, violations };
}

/** 输出独立资源目录和映射，不动源文件或原生发布包。 */
export function stageTextures(root, report) {
    if (report.violations.length) throw Error("Resolve texture violations before staging");
    const dir = inside(root, "local/texture-stages/" + randomUUID());
    mkdirSync(dir, { recursive: true });
    for (const row of report.rows) {
        const bytes = readFileSync(inside(root, "assets/" + row.source));
        if (digest(bytes) !== row.sha256) throw Error("Changed during staging: " + row.source);
        if (row.target !== row.source) continue;
        const output = inside(dir, row.source);
        mkdirSync(dirname(output), { recursive: true });
        writeFileSync(output, bytes, { flag: "wx" });
    }
    writeFileSync(join(dir, "mapping.json"), JSON.stringify(report, null, 2));
    return dir;
}

export function verifyStage(dir, report) {
    for (const row of report.rows) {
        const file = inside(dir, row.target);
        if (!existsSync(file) || digest(readFileSync(file)) !== row.targetHash) report.violations.push("Invalid output: " + row.target);
    }
}

/** 核对原生包内保留逻辑路径的纹理。改名、裁剪和远程资源不能按原样通过。 */
export async function auditNativeTextures(root, output, rows, { pixels = false } = {}) {
    const decoder = pixels ? await pixelDecoder() : undefined;
    const report = { identical: 0, samePixels: 0, unresolved: [], violations: [] };
    for (const row of rows) {
        const file = inside(output, row.source);
        if (!existsSync(file)) { report.unresolved.push(row.source); continue; }
        try {
            const bytes = readFileSync(file);
            if (digest(bytes) === row.sha256) { report.identical++; continue; }
            if (!decoder) {
                report.violations.push({ source: row.source, issue: "byte-mismatch" });
                continue;
            }
            const original = await decode(inside(root, "assets/" + row.source), decoder);
            const built = await decode(bytes, decoder);
            if (built.format !== original.format || built.width !== original.width || built.height !== original.height || built.profile !== original.profile) {
                report.violations.push({ source: row.source, issue: "format-dimensions-or-profile" });
            } else {
                const diff = difference(original.rgba, built.rgba);
                if (diff.changedPixels) report.violations.push({ source: row.source, ...diff });
                else report.samePixels++;
            }
        } catch (error) { report.violations.push({ source: row.source, issue: error.message }); }
    }
    return report;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { aliases: { type: "string" }, stage: { type: "boolean" },
        output: { type: "string" }, pixels: { type: "boolean" }, json: { type: "boolean" } } });
    const input = values.aliases ? json(values.aliases) : undefined;
    if (values.aliases && !Array.isArray(input?.aliases)) throw Error("Expected aliases array");
    const report = await auditTextures(project, input?.aliases, { pixels: values.pixels });
    if (values.output) verifyStage(resolve(values.output), report);
    if (!report.violations.length && values.stage) report.stage = stageTextures(project, report);
    console.log(values.json ? JSON.stringify(report, null, 2) : JSON.stringify({ ...report, rows: undefined }));
    if (report.violations.length) process.exitCode = 1;
}
