// 兼容旧入口。优先选择调用方工程，避免共享 Skills 的目录联接指向其他工程。
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const source = existsSync("LayaProject.laya") ? pathToFileURL(resolve("tools/package-audit.mjs"))
    : new URL("../../../../LayaProject/tools/package-audit.mjs", import.meta.url);
const { auditCli } = await import(source.href);
auditCli(process.argv.slice(2));
