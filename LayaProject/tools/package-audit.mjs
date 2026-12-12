import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const project = fileURLToPath(new URL("../", import.meta.url));
const numberFlags = ["main-limit-bytes", "subpackage-limit-bytes", "total-limit-bytes", "reserve-bytes"];
const strings = ["build-root", "remote-root", "app-id", ...numberFlags];

export function parseAuditOptions(args) {
    const { values } = parseArgs({ args, options: {
        ...Object.fromEntries(strings.map(name => [name, { type: "string" }])),
        json: { type: "boolean" }, strict: { type: "boolean" },
    } });
    for (const name of numberFlags) {
        if (values[name] === undefined) continue;
        const n = Number(values[name]);
        if (!/^\d+$/.test(values[name]) || !Number.isSafeInteger(n) || n < (name === "reserve-bytes" ? 0 : 1)) {
            throw Error("Invalid byte count for --" + name);
        }
        values[name] = n;
    }
    if (values.strict && (!values["main-limit-bytes"] || !values["total-limit-bytes"] || !values["app-id"]?.trim())) {
        throw Error("--strict requires --main-limit-bytes, --total-limit-bytes and --app-id");
    }
    if (values["reserve-bytes"] && !values["total-limit-bytes"]) throw Error("--reserve-bytes requires --total-limit-bytes");
    return values;
}

const readJson = file => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const contains = (root, file) => file === root || file.startsWith(root + sep);
const portable = file => file.split(sep).join("/");

function *walk(root) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
        const file = join(root, entry.name);
        if (entry.isSymbolicLink()) throw Error("Package contains a symbolic link: " + file);
        if (entry.isDirectory()) yield* walk(file);
        else if (entry.isFile()) yield file;
        else throw Error("Unsupported package entry: " + file);
    }
}

function normalizeRoot(input) {
    const name = typeof input === "string" ? input.replaceAll("\\", "/").replace(/\/+$/, "") : "";
    if (!name || name.includes(":") || name.split("/").some(part => !part || part === ".." || part === ".")) {
        throw Error("Invalid subpackage root: " + input);
    }
    return name;
}

/** 以发布目录实测字节。存在 game.json 时核对平台拆包结果，远端资源单列。 */
export function auditPackages(options, settings = readJson(join(project, "settings/BuildSettings.json"))) {
    if (!options["build-root"]) throw Error("Missing --build-root <directory>");
    const buildRoot = resolve(project, options["build-root"]);
    const remoteRoot = options["remote-root"] ? resolve(project, options["remote-root"]) : buildRoot;
    const violations = [];
    const expected = settings.enableSubpackages ? settings.subpackages : [];
    if (!Array.isArray(expected)) throw Error("Invalid BuildSettings.subpackages");
    const configured = expected.map(entry => ({ name: normalizeRoot(entry.path), remote: !!entry.remote }));
    const manifest = join(buildRoot, "game.json");
    const hasManifest = existsSync(manifest);
    const game = hasManifest ? readJson(manifest) : {};
    const actual = game.subpackages ?? game.subPackages ?? [];
    if (!Array.isArray(actual)) throw Error("Invalid game.json subpackages");
    const declared = actual.map(entry => normalizeRoot(entry.root));
    const local = configured.filter(row => !row.remote).map(row => row.name);
    if (new Set(configured.map(row => row.name)).size !== configured.length) throw Error("Duplicate configured subpackage");
    if (hasManifest) {
        for (const name of local) if (!declared.includes(name)) violations.push("Missing in game.json: " + name);
        for (const name of declared) if (!local.includes(name)) violations.push("Undeclared local subpackage: " + name);
    }
    if (options.strict) {
        for (const name of ["game.json", "game.js", "project.config.json"]) {
            const file = join(buildRoot, name);
            if (!existsSync(file) || !lstatSync(file).isFile() || statSync(file).size === 0) violations.push("Missing or empty " + name);
        }
    }
    if (options["app-id"] !== undefined) {
        const file = join(buildRoot, "project.config.json");
        const id = existsSync(file) ? readJson(file).appid : undefined;
        if (typeof id !== "string" || !id.trim() || /^(touristappid|testappid)$/i.test(id.trim())
            || id !== options["app-id"]) violations.push("Missing, development or unexpected AppID");
    }
    const entries = [
        ...(hasManifest ? declared : local).map(name => ({ name, remote: false })),
        ...configured.filter(row => row.remote),
    ];
    const bucket = (name, kind, root) => ({ name, kind, root, bytes: 0, files: 0, largest: [] });
    const main = bucket("main", "main", buildRoot);
    const packages = entries.map(({ name, remote }) => {
        const base = remote ? remoteRoot : buildRoot;
        const root = resolve(base, name);
        if (!contains(base, root) || root === base || contains(root, buildRoot)) throw Error("Invalid package boundary: " + name);
        for (let dir = root; dir !== base; dir = resolve(dir, "..")) {
            if (!lstatSync(dir).isDirectory()) throw Error("Invalid package directory: " + name);
        }
        return bucket(name, remote ? "remote" : "subpackage", root);
    });
    for (const row of packages) {
        if (packages.some(other => other !== row && contains(other.root, row.root))) throw Error("Overlapping package roots: " + row.name);
    }
    function count(row, file) {
        const bytes = statSync(file).size;
        row.bytes += bytes;
        row.files++;
        row.largest.push({ path: portable(relative(row.root, file)), bytes });
        row.largest.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
        if (row.largest.length > 5) row.largest.pop();
    }
    for (const file of walk(buildRoot)) count(packages.find(p => contains(p.root, file)) ?? main, file);
    for (const row of packages) {
        if (!contains(buildRoot, row.root)) for (const file of walk(row.root)) count(row, file);
    }
    const reports = [main, ...packages].map(({ root, ...row }) => {
        const limit = options[row.kind + "-limit-bytes"];
        if (row.kind !== "remote" && row.bytes === 0) violations.push("Empty package: " + row.name);
        if (limit !== undefined && row.bytes > limit) violations.push(row.name + " exceeds budget by " + (row.bytes - limit) + " bytes");
        return { ...row, limit, remaining: limit === undefined ? undefined : limit - row.bytes };
    });
    const totalBytesLocal = reports.reduce((sum, row) => row.kind === "remote" ? sum : sum + row.bytes, 0);
    const limit = options["total-limit-bytes"], reserve = options["reserve-bytes"] ?? 0;
    const remainingBytes = limit === undefined ? undefined : limit - totalBytesLocal;
    if (remainingBytes < reserve) violations.push("Local total exceeds usable budget by " + (reserve - remainingBytes) + " bytes");
    const outcome = violations.length ? "failed" : numberFlags.some(flag => flag.endsWith("limit-bytes") && options[flag])
        ? "passed" : "measured-only";
    return { buildRoot, reports, totalBytesLocal, remainingBytes, reserve, outcome, violations };
}

export function reportPackages(options) {
    const result = auditPackages(options);
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else {
        for (const row of result.reports) {
            console.log(row.kind, row.name, row.bytes, "bytes | largest:", row.largest.map(f => f.path + " (" + f.bytes + ")").join(", "));
        }
        console.log("TOTAL LOCAL", result.totalBytesLocal, "bytes | remaining", result.remainingBytes ?? "unbudgeted", "|", result.outcome);
        for (const violation of result.violations) console.error(violation);
    }
    if (result.violations.length) process.exitCode = 1;
}

export function auditCli(args) {
    try { reportPackages(parseAuditOptions(args)); }
    catch (error) { console.error(error.message); process.exitCode = 2; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) auditCli(process.argv.slice(2));
