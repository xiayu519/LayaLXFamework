import { describe, expect, it, vi } from "vitest";
import { WechatAudioCompatibility } from "../../src/framework/infrastructure/audio/WechatAudioCompatibility";
import {
    AudioService,
    type AudioBackend,
    type AudioChannel,
} from "../../src/framework/infrastructure/audio/AudioService";

interface FakeChannel extends AudioChannel {
    readonly stopMock: ReturnType<typeof vi.fn>;
    complete(): void;
}

it("微信长音频的 seek 同步触发 canplay 时只开始一次并清理注册", () => {
    const listeners=new Set<()=>void>();
    const notify=()=>{for(const listener of [...listeners])listener();};
    const context={
        onCanplay(listener:()=>void){listeners.add(listener);},
        offCanplay(listener:()=>void){listeners.delete(listener);},
        seek:vi.fn((_seconds:number)=>notify()),
        play:vi.fn(),
    };
    class NativeChannel {
        protected createContext(){return context;}
        public load(startTime:number){
            const audio=this.createContext();
            const ready=()=>{audio.seek(startTime);audio.play();audio.offCanplay(ready);};
            audio.onCanplay(ready);
        }
    }
    const media={longAudioClass:NativeChannel};
    vi.stubGlobal("Laya",{LayaEnv:{version:"3.4.1"},PAL:{media},MgInnerAudioChannel:NativeChannel});
    const service=new WechatAudioCompatibility();
    try {
        service.start();
        new media.longAudioClass().load(12);
        notify();notify();
        expect(context.seek.mock.calls).toEqual([[12]]);
        expect(context.play).toHaveBeenCalledOnce();
        expect(listeners.size).toBe(0);
    } finally {
        service.stop();
        vi.unstubAllGlobals();
    }
    expect(media.longAudioClass).toBe(NativeChannel);
});

function harness() {
    const channels: FakeChannel[] = [];
    const createChannel = (complete: () => void): FakeChannel => {
        const stopMock = vi.fn();
        const channel: FakeChannel = {
            isStopped: false,
            stop: () => stopMock(),
            stopMock,
            complete,
        };
        channels.push(channel);
        return channel;
    };
    const backend: AudioBackend = {
        muted: false,
        musicVolume: 1,
        soundVolume: 1,
        playMusic: vi.fn((_url, _loops, complete) => createChannel(complete)),
        playSound: vi.fn((_url, _loops, complete) => createChannel(complete)),
        stopMusic: vi.fn(),
        stopAllSound: vi.fn(),
    };
    return { service: new AudioService(backend), backend, channels };
}

describe("AudioService", () => {
    it("BGM原生起始秒与公开位置保留，停止/非法参数不误替换已有音乐",()=>{
        let position=2.5;const backend:AudioBackend={muted:false,musicVolume:1,soundVolume:1,playMusic:vi.fn(()=>({get position(){return position;},stop:vi.fn()})),playSound:vi.fn(()=>({stop:vi.fn()})),stopMusic:vi.fn(),stopAllSound:vi.fn()},service=new AudioService(backend),handle=service.playBgm("audio/speed.mp3",0,2);
        expect(backend.playMusic).toHaveBeenCalledWith("audio/speed.mp3",0,expect.any(Function),2);expect(handle.position).toBe(2.5);position=3;expect(handle.position).toBe(3);
        expect(()=>service.playBgm("audio/next.mp3",0,-1)).toThrow("start time");expect(handle.stopped).toBe(false);handle.stop();expect(handle.position).toBeUndefined();
    });
    it("tracks owner-scoped channels and handles native completion", () => {
        const { service, channels } = harness();
        const owner = {};
        const first = service.playSfx("audio/click.wav", 1, owner);
        service.playSfx("audio/other.wav", 1, "other");

        expect(service.snapshot().activeSfx).toBe(2);
        channels[0].complete();
        expect(first.stopped).toBe(true);

        service.stopOwner("other");
        expect(channels[1].stopMock).toHaveBeenCalledOnce();
        expect(service.snapshot().activeSfx).toBe(0);
    });

    it("replaces BGM and preserves clamped settings", () => {
        const { service, backend } = harness();
        service.applySettings({ muted: true, musicVolume: 2, soundVolume: -1 });
        const first = service.playBgm("audio/one.mp3");
        const second = service.playBgm("audio/two.mp3");

        expect(service.settings).toEqual({ muted: true, musicVolume: 1, soundVolume: 0 });
        expect(first.stopped).toBe(true);
        expect(backend.stopMusic).toHaveBeenCalledOnce();
        expect(second.stopped).toBe(false);
        service.stopBgm();
        expect(backend.stopMusic).toHaveBeenCalledTimes(2);
    });
});
