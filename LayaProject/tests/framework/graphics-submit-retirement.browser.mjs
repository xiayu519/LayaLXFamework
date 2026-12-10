export const startupTimeoutMs=60000;
/** 真实 WebGL 渲染中反复替换图元并销毁 Sprite，检查已经提交的 element 在本次绘制内仍可用。 */
export default function graphicsSubmitRetirement(){
    return '('+String(async function(){
        const pool=Laya.WebGraphicsRenderUnitPool,frame=()=>new Promise(requestAnimationFrame);
        const original=pool.recover,root=Laya.stage.addChild(new Laya.Sprite());
        const children=[];
        let retired=0,lost=0;
        pool.recover=function(unit){
            const element=unit?.element,owner=element?.owner,shader=element?.value2DShaderData;
            const result=original.call(this,unit);
            if(owner&&shader){retired++;if(element.owner!==owner||element.value2DShaderData!==shader)lost++;}
            return result;
        };
        try{
            for(let i=0;i<24;i++){const child=root.addChild(new Laya.Sprite());child.pos((i%8)*16,Math.floor(i/8)*16);children.push(child);}
            for(let i=0;i<32;i++){
                for(const child of children){
                    child.graphics.clear();
                    child.graphics.drawRect(0,0,12,12,'#38aaff');
                    if(i%2)child.graphics.drawCircle(7,7,4,'#ffffff');
                }
                await frame();
            }
            root.destroy(true);await frame();await frame();
            if(retired===0||lost)throw Error('实际 WebGL 已排入绘制的图元被提前清空 '+JSON.stringify({retired,lost}));
            return {passed:true,retired,lost};
        }finally{
            pool.recover=original;
            if(!root.destroyed)root.destroy(true);
        }
    })+')()';
}
