export interface AudioSettings {
    readonly muted: boolean;
    readonly musicVolume: number;
    readonly soundVolume: number;
}

export interface AudioChannel {
    readonly isStopped?: boolean;
    readonly position?: number;
    stop(): void;
}

export interface AudioBackend {
    muted: boolean;
    musicVolume: number;
    soundVolume: number;
    playMusic(url: string, loops: number, complete: () => void, startTime?:number): AudioChannel;
    playSound(url: string, loops: number, complete: () => void): AudioChannel;
    stopMusic(): void;
    stopAllSound(): void;
}

export interface AudioHandle {
    readonly id: number;
    readonly kind: "bgm" | "sfx";
    readonly url: string;
    readonly owner?: object | string;
    readonly stopped: boolean;
    /** 原生声道秒位置；尚未就绪或后端无查询能力时为undefined。 */
    readonly position?:number;
    stop(): void;
}

interface ActiveAudio {
    readonly handle: MutableAudioHandle;
    readonly channel: AudioChannel;
}

interface MutableAudioHandle extends AudioHandle {
    stoppedValue: boolean;
}

export interface AudioSnapshot {
    readonly bgm?: Readonly<Pick<AudioHandle, "id" | "url" | "stopped">>;
    readonly activeSfx: number;
}

export class AudioService {
    private readonly active = new Map<number, ActiveAudio>();
    private sequence = 0;
    private bgmId: number | undefined;
    private disposed = false;

    public constructor(private readonly backend: AudioBackend = new LayaAudioBackend()) {
    }

    public applySettings(settings: AudioSettings): void {
        this.requireActive();
        this.backend.muted = settings.muted;
        this.backend.musicVolume = clampVolume(settings.musicVolume);
        this.backend.soundVolume = clampVolume(settings.soundVolume);
    }

    public get settings(): AudioSettings {
        return {
            muted: this.backend.muted,
            musicVolume: this.backend.musicVolume,
            soundVolume: this.backend.soundVolume,
        };
    }

    public playBgm(url: string, loops = 0,startTime?:number): AudioHandle {
        this.requireActive();
        if(startTime!==undefined&&(!Number.isFinite(startTime)||startTime<0))throw new Error("Audio start time must be non-negative seconds.");
        this.stopBgm();
        const handle = this.play("bgm", url, loops,undefined,startTime);
        if (!handle.stopped) {
            this.bgmId = handle.id;
        }
        return handle;
    }

    public stopBgm(): void {
        const id = this.bgmId;
        if (id === undefined) {
            return;
        }
        this.backend.stopMusic();
        this.finish(id, false);
    }

    public playSfx(
        url: string,
        loops = 1,
        owner?: object | string,
    ): AudioHandle {
        this.requireActive();
        return this.play("sfx", url, loops, owner);
    }

    public stopOwner(owner: object | string): void {
        for (const entry of Array.from(this.active.values())) {
            if (entry.handle.owner === owner) {
                this.finish(entry.handle.id, true);
            }
        }
    }

    public stopAllSfx(): void {
        const ids = Array.from(this.active.values())
            .filter((entry) => entry.handle.kind === "sfx")
            .map((entry) => entry.handle.id);
        if (ids.length > 0) {
            this.backend.stopAllSound();
            for (const id of ids) {
                this.finish(id, false);
            }
        }
    }

    public snapshot(): AudioSnapshot {
        const bgm = this.bgmId === undefined ? undefined : this.active.get(this.bgmId)?.handle;
        return Object.freeze({
            bgm: bgm ? Object.freeze({ id: bgm.id, url: bgm.url, stopped: bgm.stopped }) : undefined,
            activeSfx: Array.from(this.active.values())
                .filter((entry) => entry.handle.kind === "sfx").length,
        });
    }

    public dispose(): void {
        if (this.disposed) {
            return;
        }
        this.stopAllSfx();
        this.stopBgm();
        this.disposed = true;
    }

    private play(
        kind: "bgm" | "sfx",
        url: string,
        loops: number,
        owner?: object | string,
        startTime?:number,
    ): AudioHandle {
        if (!url) {
            throw new Error("Audio url is required.");
        }
        if (!Number.isInteger(loops) || loops < 0) {
            throw new Error("Audio loops must be a non-negative integer.");
        }
        const id = ++this.sequence;
        let completed = false;
        const complete = (): void => {
            completed = true;
            this.finish(id, false);
        };
        const channel = kind === "bgm"
            ? startTime===undefined?this.backend.playMusic(url, loops, complete):this.backend.playMusic(url, loops, complete,startTime)
            : this.backend.playSound(url, loops, complete);
        const handle: MutableAudioHandle = {
            id,
            kind,
            url,
            owner,
            stoppedValue: false,
            get stopped() {
                return this.stoppedValue;
            },
            get position(){return this.stoppedValue?undefined:channel.position;},
            stop: () => this.finish(id, true),
        };
        this.active.set(id, { handle, channel });
        if (completed) {
            this.finish(id, false);
        }
        return handle;
    }

    private finish(id: number, stopChannel: boolean): void {
        const entry = this.active.get(id);
        if (!entry) {
            return;
        }
        this.active.delete(id);
        entry.handle.stoppedValue = true;
        if (this.bgmId === id) {
            this.bgmId = undefined;
        }
        if (stopChannel && !entry.channel.isStopped) {
            entry.channel.stop();
        }
    }

    private requireActive(): void {
        if (this.disposed) {
            throw new Error("AudioService has been disposed.");
        }
    }
}

export class LayaAudioBackend implements AudioBackend {
    public get muted(): boolean {
        return Laya.SoundManager.muted;
    }

    public set muted(value: boolean) {
        Laya.SoundManager.muted = value;
    }

    public get musicVolume(): number {
        return Laya.SoundManager.musicVolume;
    }

    public set musicVolume(value: number) {
        Laya.SoundManager.musicVolume = value;
    }

    public get soundVolume(): number {
        return Laya.SoundManager.soundVolume;
    }

    public set soundVolume(value: number) {
        Laya.SoundManager.soundVolume = value;
    }

    public playMusic(url: string, loops: number, complete: () => void,startTime?:number): Laya.SoundChannel {
        return startTime===undefined?Laya.SoundManager.playMusic(url, loops, complete):Laya.SoundManager.playMusic(url, loops, complete,startTime);
    }

    public playSound(url: string, loops: number, complete: () => void): Laya.SoundChannel {
        return Laya.SoundManager.playSound(url, loops, complete);
    }

    public stopMusic(): void {
        Laya.SoundManager.stopMusic();
    }

    public stopAllSound(): void {
        Laya.SoundManager.stopAllSound();
    }
}

function clampVolume(value: number): number {
    if (!Number.isFinite(value)) {
        throw new Error("Volume must be a finite number.");
    }
    return Math.min(1, Math.max(0, value));
}
