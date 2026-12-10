export const startupTimeoutMs=60000;
export const timeoutMs=60000;

/** 在正式 WebGL 图元的 _render 入口插入公开的 Sprite/Graphics 生命周期动作。 */
export default function graphicsSubmitDetach(){
    const expectOldFaults=process.env.LX_GRAPHICS_EXPECT_UNFIXED==='1';
    return '('+String(async function(expectOldFaults){
        const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
        const elementPrototype=Laya.WebGLPrimitiveRenderElement2D.prototype;
        const passPrototype=Laya.WebRender2DPass.prototype;
        const previousRender=elementPrototype._render,previousPass=passPrototype.fowardRender;
        const root=Laya.stage.addChild(new Laya.Sprite());
        let currentPass,caseState,clock=0;
        const canary=root.addChild(new Laya.Sprite());canary.pos(120,10);canary.size(24,24);
        canary.scrollRect=new Laya.Rectangle(0,0,24,24);
        canary.graphics.drawRect(1,1,19,19,'#38e269');
        let canaryDraws=0;
        const pool=Laya.WebGraphicsRenderUnitPool,previousRecover=pool.recover;
        const clockTick=()=>{clock++;};Laya.timer.frameLoop(1,root,clockTick);
        const faults=[],rows=[];
        passPrototype.fowardRender=function(...args){
            const prev=currentPass;currentPass=this;
            try{return previousPass.apply(this,args);}finally{currentPass=prev;}
        };
        const drawn=new WeakSet();
        elementPrototype._render=function(...args){
            drawn.add(this);
            if(this.owner===canary._struct){
                const result=previousRender.apply(this,args);canaryDraws++;return result;
            }
            const state=caseState;
            if(!state)return previousRender.apply(this,args);
            const owner=this.owner;
            if(owner===state.struct&&currentPass){
                state.draws++;state.pass=currentPass;
                if(state.armed&&!state.fired){
                    state.fired=true;state.frame=clock;state.element=this;
                    const list=currentPass._renderElements;
                    state.inNativeList=list.elements.slice(0,list.length).includes(this);
                    state.apply();
                    state.ownerAfterAction=this.owner===owner;
                    state.shaderAfterAction=!!this.value2DShaderData;
                }else if(state.fired&&clock>state.frame)state.submittedAfterRemoval++;
            }
            if(state.element===this&&!this.owner)state.ownerlessCalls++;
            if(state.element===this&&state.fired&&clock>state.frame)state.sameElementCalls++;
            if(owner!==state.struct&&this!==state.element)return previousRender.apply(this,args);
            try{return previousRender.apply(this,args);}catch(error){
                faults.push({action:state.name,frame:clock,owner:!!this.owner,shader:!!this.value2DShaderData,stack:String(error.stack)});
                // 只在观测到实际异常后隔离该次绘制，使下一种边界仍能独立执行。
            }
        };
        try{
            const cases=[{cached:false,destroy:false},{cached:false,destroy:true},{cached:true,destroy:false},{cached:true,destroy:true}];
            for(const {cached,destroy} of cases){
                const holder=root.addChild(new Laya.Sprite());holder.size(100,80);
                holder.graphics.drawRect(0,0,100,80,'#532e70');
                if(cached)holder.cacheAs='bitmap';
                const target=holder.addChild(new Laya.Sprite());target.pos(11,15);target.size(42,38);
                target.scrollRect=new Laya.Rectangle(0,0,42,38);
                target.graphics.drawRect(0,0,42,38,'#49c7f2');
                const spare=holder.addChild(new Laya.Sprite());spare.pos(61,11);
                spare.graphics.drawRect(0,0,12,12,'#dc7022');
                const state=caseState={name:(cached?'cached':'stage')+'-'+(destroy?'destroy':'detach'),struct:target._struct,
                    cached,destroy,draws:0,armed:false,fired:false,inNativeList:false,submittedAfterRemoval:0,ownerlessCalls:0,sameElementCalls:0,
                    apply:()=>{if(destroy)target.destroy(true);else target.removeSelf();}};
                for(let i=0;i<12&&!state.draws;i++)await frame();
                if(!state.draws)throw Error('未观察到测试节点的 WebGL 绘制 '+state.name);
                state.armed=true;
                target.graphics.drawRect(1,1,5,5,'#ee7788');
                for(let i=0;i<12&&!state.fired;i++)await frame();
                if(!state.fired||!state.inNativeList)throw Error('未在已收集的原生绘制队列中触发 '+state.name);
                const inQueue=()=>{const list=state.pass._renderElements;return list.elements.slice(0,list.length).includes(state.element);};
                const queueOwner=()=>!inQueue()?'absent':state.element.owner==null?'cleared':state.element.owner===state.struct?'removed-sprite':'other-sprite';
                const retainedImmediately=inQueue();
                const canaryBefore=canaryDraws;
                await frame();await frame();await frame();
                const retainedAfterThree=inQueue(),ownerAfterThree=queueOwner();
                spare.graphics.drawCircle(2,3,4,'#3472de');
                await frame();await frame();
                rows.push({action:state.name,draws:state.draws,queuedAtAction:state.inNativeList,ownerAfterAction:state.ownerAfterAction,
                    shaderAfterAction:state.shaderAfterAction,retainedImmediately,retainedAfterThree,retainedAfterRepaint:inQueue(),
                    ownerAfterThree,ownerAfterRepaint:queueOwner(),submittedAfterRemoval:state.submittedAfterRemoval,sameElementCalls:state.sameElementCalls,
                    ownerlessCalls:state.ownerlessCalls,liveReferenceDraws:canaryDraws-canaryBefore});
                caseState=undefined;if(!target.destroyed)target.destroy();holder.destroy(true);
                await frame();
            }
            const target=root.addChild(new Laya.Sprite()),struct=target._struct;
            target.scrollRect=new Laya.Rectangle(0,0,70,60);
            const command=new Laya.CommandBuffer2D();
            let captured,previouslyDrawn=false,returned=0;
            pool.recover=function(unit){
                const element=unit?.element;
                if(element?.owner===struct){
                    returned++;
                    if(!captured&&drawn.has(element)){
                        previouslyDrawn=true;captured=element;command.drawRenderElement(element,null);
                    }
                }
                return previousRecover.call(this,unit);
            };
            try{
                for(let i=0;i<32&&!captured;i++){
                    target.graphics.clear();target.graphics.drawRect(2,3,33,28,'#499acf');
                    if(i%2)target.graphics.drawCircle(20,20,8,'#eeeeee');
                    await frame();
                }
                target.destroy(true);
                for(let i=0;i<10&&(!captured||captured.owner);i++)await frame();
                const ownerCleared=!!captured&&captured.owner==null,shaderCleared=!!captured&&captured.value2DShaderData==null;
                if(!ownerCleared||!shaderCleared)throw Error('原生归还和引用条件未达到 '+JSON.stringify({returned,previouslyDrawn,ownerCleared,shaderCleared}));
                const canaryBefore=canaryDraws;
                try{command.apply(true,false);}
                catch(error){faults.push({action:'retained-command',frame:clock,owner:!!captured.owner,shader:!!captured.value2DShaderData,stack:String(error.stack)});}
                canary.graphics.drawCircle(7,7,3,'#ffffff');await frame();await frame();
                const liveReferenceDraws=canaryDraws-canaryBefore;
                const known=[['stage-destroy','clipInfo',true],['cached-destroy','clipInfo',true],['retained-command','getClipInfo',false]];
                const exactOldFaults=faults.length===known.length&&known.every(([action,property,owner])=>faults.some(fault=>
                    fault.action===action&&fault.owner===owner&&fault.stack.includes("reading '"+property+"'")&&
                    (action!=='retained-command'||fault.stack.includes('drawRenderElementOne'))));
                const pass=expectOldFaults?exactOldFaults:faults.length===0;
                return {passed:pass&&liveReferenceDraws>0&&rows.every(r=>r.submittedAfterRemoval===0&&r.liveReferenceDraws>0),
                    expected:expectOldFaults?'original-three-failures':'no-render-errors',rows,command:{returned,previouslyDrawn,ownerCleared,shaderCleared,liveReferenceDraws},faults};
            }finally{pool.recover=previousRecover;command.clear();if(!target.destroyed)target.destroy(true);}
        }finally{
            caseState=undefined;elementPrototype._render=previousRender;passPrototype.fowardRender=previousPass;
            Laya.timer.clear(root,clockTick);root.destroy(true);
        }
    })+')('+JSON.stringify(expectOldFaults)+')';
}
