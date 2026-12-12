import type { BootstrapProgress } from "../lifecycle/AppService";

export type RuntimeStage = "initializing" | "service" | "ready" | "entering-world" | "started"
    | "startup-failed" | "stopping" | "stopped" | "stop-failed" | "trim" | "trim-failed";

export interface RuntimeRecord {
    readonly stage: RuntimeStage;
    readonly elapsedMs: number;
    readonly service?: string;
    readonly durationMs?: number;
    readonly failures?: readonly string[];
}

/** 只保留稳定分类和耗时。异常对象、消息、堆栈、账号及启动参数不进入历史。 */
export class RuntimeDiagnostics {
    private readonly history: RuntimeRecord[] = [];
    private readonly origin = Date.now();
    private lastTime = 0;
    private completed = 0;
    private serviceStart = 0;
    private currentService?: string;

    public constructor(private readonly capacity = 64) {
        if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1024) {
            throw new RangeError("Expected 1–1024 diagnostic records.");
        }
    }

    public progress(progress: BootstrapProgress): void {
        if (progress.completed === this.completed) {
            this.serviceStart = this.time();
            this.currentService = progress.serviceName;
            return;
        }
        this.completed = progress.completed;
        const elapsedMs = this.time();
        this.append({ stage: "service", service: progress.serviceName, elapsedMs,
            durationMs: elapsedMs - this.serviceStart });
        this.currentService = undefined;
    }

    public mark(stage: Exclude<RuntimeStage, "service">, error?: unknown): void {
        this.append({ stage, elapsedMs: this.time(),
            ...(this.currentService && stage === "startup-failed" ? { service: this.currentService } : {}),
            ...(error === undefined ? {} : { failures: failureTypes(error) }) });
    }

    public snapshot(): readonly RuntimeRecord[] {
        return this.history.slice();
    }

    private time(): number {
        return this.lastTime = Math.max(this.lastTime, Date.now() - this.origin);
    }

    private append(record: RuntimeRecord): void {
        if (this.history.length === this.capacity) this.history.shift();
        this.history.push(Object.freeze(record));
    }
}

/** 限制深度、宽度和总量，避免递归聚合错误阻塞原始回滚。 */
function failureTypes(root: unknown): readonly string[] {
    const queue: unknown[] = [root], names: string[] = [];
    const seen = new Set<unknown>();
    for (let i = 0; i < queue.length && i < 16; i++) {
        const item = queue[i];
        if (seen.has(item)) continue;
        seen.add(item);
        try {
            names.push(item instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,62}Error$/.test(item.name) ? item.name : "Error");
            if (!item || typeof item !== "object") continue;
            const record = item as Record<string, unknown>;
            for (const key of ["cause", "originalError", "cleanupError", "errors", "rollbackErrors", "failures"]) {
                const value = record[key];
                if (value === undefined || queue.length >= 16) continue;
                if (Array.isArray(value)) queue.push(...value.slice(0, 16 - queue.length));
                else queue.push(value);
            }
        } catch { /* 异常的 getter 也可能抛错，继续处理其他原因。 */ }
    }
    return Object.freeze(names);
}
