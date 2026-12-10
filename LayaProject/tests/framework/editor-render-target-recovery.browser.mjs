export default function editorRenderTargetRecovery(){
    return `(${run})(${process.env.LX_RENDER_TARGET_EXPECT_OLD_ERROR==='1'})`;
}

function run(expectOldError){
    const context=Laya.Render2DProcessor.rendercontext2D;
    const oldViewport=new Laya.Vector4();context.getOffscreenView(oldViewport);
    const oldState={pipeline:context.pipelineMode,invertY:context.invertY,pass:context.passData};
    const assert=(value,reason)=>{if(!value)throw Error(reason);};
    const rows=[];
    for(const scenario of ['screen','live','disposed']){
        const saved=scenario==='screen'?null:new Laya.RenderTexture2D(32,32,Laya.RenderTargetFormat.R8G8B8A8);
        const output=new Laya.RenderTexture2D(24,24,Laya.RenderTargetFormat.R8G8B8A8);
        const command=new Laya.CommandBuffer2D('editor-recover-target');
        try{
            context.setOffscreenView(32,32,0,0);
            context.setRenderTarget(saved?._renderTarget??null,false,Laya.Color.BLACK);
            context.pipelineMode='Forward';context.invertY=false;
            if(scenario==='disposed')saved.destroy();
            command.setRenderTarget(output,true,new Laya.Color(.1,.7,.3,1),true);
            let fault;
            try{command.apply();}catch(error){fault=String(error.stack);}
            const stackMatches=!!fault&&fault.includes("reading '0'")&&fault.includes('bindRenderTarget')&&fault.includes('_recoverContextState');
            const restored=context.getRenderTarget()===(scenario==='live'?saved._renderTarget:null);
            const viewport=new Laya.Vector4();context.getOffscreenView(viewport);
            const restoredState=viewport.x===0&&viewport.y===0&&viewport.z===32&&viewport.w===32&&context.pipelineMode==='Forward'&&!context.invertY;
            const color=Array.from(output.getData(12,12,1,1));
            assert(color[0]>10&&color[0]<44&&color[1]>160&&color[1]<202&&color[2]>60&&color[2]<98,'命令缓冲区没有绘制到原请求目标 '+color);
            rows.push({scenario,restored,restoredState,color,fault});
            if(expectOldError&&scenario==='disposed')assert(stackMatches,'修前未命中截图中的原生堆栈 '+JSON.stringify(rows));
            else assert(!fault&&restored&&restoredState,'没有恢复可用的目标与上下文 '+JSON.stringify(rows));
        }finally{
            context.setOffscreenView(oldViewport.z,oldViewport.w,oldViewport.x,oldViewport.y);
            context.setRenderTarget(null,false,Laya.Color.BLACK);
            context.pipelineMode=oldState.pipeline;context.invertY=oldState.invertY;context.passData=oldState.pass;
            command.clear();command.shaderData.destroy();output.destroy();if(saved&&!saved.destroyed)saved.destroy();
        }
    }
    return {passed:true,expectOldError,rows};
}
