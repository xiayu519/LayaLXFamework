import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const gameRoot = join(projectRoot, "src", "game");
const argumentsByName = parseArguments(process.argv.slice(2));
const id = argumentsByName.get("id");
const providedName = argumentsByName.get("name");
const name = providedName === undefined ? id : providedName.trim();
const dryRun = argumentsByName.has("dry-run");
const reserved = new Set(["application", "bootstrap", "domain", "generated", "infrastructure", "logic", "platform", "presentation"]);

if (!id || !/^[a-z][a-z0-9-]*$/.test(id) || reserved.has(id)) {
    throw new Error("--id must be a non-reserved English lowercase kebab-case game id; translate the user-provided business name before invoking this command.");
}
if (!name || name.length > 80 || /[\r\n\u0000-\u001f]/.test(name)) {
    throw new Error("--name must be a single-line business name of at most 80 characters.");
}
const target = resolve(gameRoot, id);
if (!target.startsWith(`${resolve(gameRoot)}${sep}`)) {
    throw new Error(`Game target escaped src/game: ${target}`);
}
if (!dryRun && existsSync(target)) {
    throw new Error(`Game directory already exists: src/game/${id}`);
}

const agents = renderAgents(id, name);
if (dryRun) {
    console.log(`Game workflow template OK: '${name}' -> src/game/${id}/AGENTS.md layers over repository AGENTS.md.`);
} else {
    for (const directory of [
        target,
        join(target, "application"),
        join(target, "bootstrap"),
        join(target, "domain"),
        join(target, "generated"),
        join(target, "infrastructure"),
        join(target, "platform"),
        join(target, "presentation"),
    ]) {
        mkdirSync(directory, { recursive: true });
    }
    writeFileSync(join(target, "AGENTS.md"), agents, { encoding: "utf8", flag: "wx" });
    writeFileSync(join(target, "AGENTS.md.meta"), metadataFor(`src/game/${id}/AGENTS.md`), {
        encoding: "utf8",
        flag: "wx",
    });
    console.log(`Game created: '${name}' -> src/game/${id}`);
    console.log(`Start Codex with: codex --cd src/game/${id}`);
}

function parseArguments(args) {
    const result = new Map();
    for (let index = 0; index < args.length; index += 1) {
        const token = args[index];
        if (token === "--dry-run") {
            result.set("dry-run", true);
        } else if (token === "--id" || token === "--name") {
            const key = token.slice(2);
            const value = args[++index];
            if (!value || value.startsWith("--") || result.has(key)) {
                throw new Error(`${token} requires exactly one value.`);
            }
            result.set(key, value);
        } else {
            throw new Error(`Unknown argument '${token}'.`);
        }
    }
    return result;
}

function renderAgents(gameId, gameName) {
    return `# ${gameName}\n\nGame ID: \`${gameId}\`.\n\n`
        + "当前目录是本游戏的代码边界，可调用 LayaProject/src/game/logic/ 示例库；游戏之间不互相依赖。\n\n"
        + "此处只补玩法、平台和资产等游戏专属约束，公共规则由仓库根 AGENTS.md 提供；有实际需要时再创建游戏专属 Skills。\n";
}

function metadataFor(identity) {
    const bytes = Buffer.from(createHash("sha256").update(`LXFamework:${identity}`).digest().subarray(0, 16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString("hex");
    const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    return `${JSON.stringify({ uuid }, undefined, 2)}\n`;
}
