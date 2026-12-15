const fs=require('fs'),{createCanvas,GlobalFonts,loadImage}=require('../fourth/node_modules/@napi-rs/canvas')
const {rows,groups}=require('./content.cjs'), photos=require('../second/source/photos.json')
const read=p=>fs.readFileSync(p,'utf8')
const base=require('../fourth/stage/shell.json')
const data=(path,mime)=>'data:'+mime+';base64,'+fs.readFileSync(path).toString('base64')
let {body,css,html}=base
const font=data('../source/inter-latin-wght-normal.woff2','font/woff2')
css=css.replace(/@font-face\{[^}]+\}/g,s=>s.includes('/assets/inter-latin-wght')?s.replace(/\/assets\/[^)]+/,font):'')
body=body.slice(0,body.indexOf('<div class="ib-pbody'))+'<div class="ib-pbody" id="feed"><div id="chat"></div><div id="index" hidden></div></div>'+body.slice(body.indexOf('<div class="ib-pfoot"'))
body=body.slice(0,body.indexOf('<div id="ib-co-dock-'))+'<aside id="side" hidden></aside>'+body.slice(body.lastIndexOf('</main>'))
body=body.slice(0,body.indexOf('<div class="ib-sb"'))+body.slice(body.indexOf('<main class="ib-main"'))
body=body.replaceAll('Look after the 2.4 release across our repos','Coordinator').replace(/(href|srcset|target)="[^"]*"/g,'').replace(/\/assets\/tater-sidebar-[^&]+\.webp/g,data('../source/tater-sidebar.webp','image/webp')).replace('</body>','')
const toggle=read('../fourth/speakers/stage/render.cjs').split("insertAdjacentHTML('afterend','")[1].split("')")[0].replace("'+dock+'","false")
body=body.replace('<span>Recap</span></button>','<span>Recap</span></button>'+toggle)
const dict=[]
GlobalFonts.registerFromPath('../fourth/font.ttf','Inter')
const c=createCanvas(3,3).getContext('2d')
const clean=s=>s.replaceAll('&#39;',"'").replaceAll('&quot;','"').replaceAll('&amp;','&').replaceAll('&lt;','<').replaceAll('&gt;','>')
function widths(s,weight=400,sz=15){
 let bold=false
 return s.split(/(<[^>]+>)/g).map(t=>{
 if(t.startsWith('<')){if(t==='<strong>')bold=true;if(t==='</strong>')bold=false;return t.replace(/alt="[^"]+"/g,'alt="Picture"')}
 return (clean(t).match(/\S+|\s+/g)||[]).map(w=>{
 if(!w.trim())return ' '
 const wt=bold?700:weight
 c.font=wt+' '+sz+'px Inter'
 const width=c.measureText(w).width,k=dict.push([w,wt,sz])-1
 return '<i data-w="'+k+'" style="width:'+width.toFixed(2)+'px"></i>'
 }).join('')
 }).join('')
}
const marks=read(process.env.REPO+'/packages/ui/components/icons/AgentIcons.tsx')
const icons={codex:'<img alt="" src="'+marks.match(/"data:image\/png;base64,([^"]+)"/)[0].slice(1,-1)+'">','claude-code':marks.split('function ClaudeIcon')[1].match(/<svg[\s\S]*?<\/svg>/)[0].replace('className={className}',''),goal:'<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="10" r="8"/><path d="m6 10 3 3 5-6"/></svg>'}
const js=read('app.js'),styles=read('app.css')
;(async()=>{
const sizes={}
for(let [id,url] of Object.entries(photos)){const {width,height}=await loadImage(url);sizes[id]=[width,height]}
for(let real of [true,false]){
const input=real?{rows,groups,photos,sizes,icons}:{icons,rows:rows.map(r=>({...r,html:widths(r.html)})),groups:groups.map(g=>({...g,ask:widths(g.ask,500),last:widths(g.last),out:g.out.map(o=>({...o,name:widths(o.name,500,13),latest:widths(o.latest,400,13),note:widths(o.note,400)}))})),photos:{},sizes}
const doc='<!doctype html>'+html.split('</html>')[0].replace(' light ',' dark ')+'<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src '+ "'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:"+'"><title>Coordinator · Plannotator Inbox</title><style>'+css+'\n'+styles+'</style></head>'+body+'<dialog id="photo"><button aria-label="Close picture">×</button><img alt=""></dialog><script>const input='+JSON.stringify(input).replace(/</g,'\\u003c')+';\n'+js+'</script></body></html>'
fs.writeFileSync(real?'Coordinator.html':'stage/window.html',doc)
}
fs.writeFileSync('words.json',JSON.stringify(dict))
})()
