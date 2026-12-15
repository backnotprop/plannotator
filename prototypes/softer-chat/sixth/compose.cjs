const fs=require('fs'), {createCanvas,loadImage,GlobalFonts}=require('../fourth/node_modules/@napi-rs/canvas')
GlobalFonts.registerFromPath('../fourth/font.ttf','Inter')
const dict=require('./words.json')
;(async()=>{
for(let name of ['Near','Far','Thread','Goal']){
 if(!fs.existsSync('out/'+name+'.json'))continue
 const {words,pics,clips,feed,foot}=require('./out/'+name+'.json')
 const bg=await loadImage('out/'+name+'.png')
 const canvas=createCanvas(1900,1100),ctx=canvas.getContext('2d')
 ctx.drawImage(bg,0,0)
 const limit=(side)=>{ctx.beginPath();ctx.rect(side?feed[0]+feed[2]:feed[0],52,side?1900-feed[2]:feed[2],(side?1100:foot[1])-52);ctx.clip()}
 for(const [id,x,y,width,height,side] of pics){
 if(y+height<52||y>1100)continue
 ctx.save();limit(side);ctx.beginPath();ctx.roundRect(x,y,width,height,7);ctx.clip()
 ctx.drawImage(await loadImage('../second/source/'+id+'.webp'),x,y,width,height);ctx.restore()
 }
 for(const [k,x,y,w,h,color,i] of words){
 const [word,wt,sz]=dict[k],[a,b,c,d,side]=clips[i]
 ctx.save();limit(side);ctx.beginPath();ctx.rect(a-1,b,c+1,d);ctx.clip()
 ctx.font=wt+' '+sz+'px Inter';ctx.fillStyle=color;ctx.fillText(word,x,y)
 ctx.restore()
 }
 fs.writeFileSync(name+'.png',canvas.toBuffer('image/png'))
}
})()
