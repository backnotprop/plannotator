const {rows,groups,photos,sizes}=input
const $=(s,p=document)=>p.querySelector(s), all=(s,p=document)=>[...p.querySelectorAll(s)]
const chat=$('#chat'), index=$('#index'), feed=$('#feed'), side=$('#side'), pane=$('[data-co-chat]')
const svg=path=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>'
const zoom=document.createElement('button')
zoom.id='zoom'
$('.ib-co-head').append(zoom)
const glass='M16 16l5 5M17.5 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM7 10h6'
const comment=svg('M20.5 11.5c0 4.2-3.9 7.5-8.5 7.5-1.2 0-2.5-.2-3.5-.6L4 20l.9-4.2a7 7 0 0 1-1.4-4.3C3.5 7.3 7.2 4 12 4s8.5 3.3 8.5 7.5Z')
const jumpIcon=svg('M6 18 18 6M8 6h10v10')
const motion=()=>!matchMedia('(prefers-reduced-motion:reduce)').matches
// Each shared answer stays in the time line once. Other requests can link to it.
const group=n=>groups.find(g=>g.n===n)||groups.find(g=>g.answers.includes(n))
const opened=new Set(),visited=new Set()
function outcome(o,n,compact=false){
 const fresh=o.latest&&!visited.has(o.key)
 return '<button class="outcome" data-open="'+n+'" data-key="'+o.key+'">'+
 '<span class="mark">'+input.icons[o.host]+'</span><span class="title">'+o.name+'</span><span class="state" data-active="'+(o.state==='Working')+'">'+o.state+'</span>'+
 (fresh?'<span class="dot"></span>'+(!compact?'<span class="update">'+o.latest+'</span>':''):'')+'</button>'
}
function under(g,compact=false){
 if(!g?.out.length)return ''
 const extra=g.out.length-1
 return '<div class="outcomes" data-list="'+g.n+'">'+outcome(g.out[0],g.n,compact)+
 (extra?'<button class="more" data-more="'+g.n+'" aria-expanded="'+opened.has(g.n)+'">'+(opened.has(g.n)?'Show less':extra+' more')+'</button>':'')+
 (opened.has(g.n)?g.out.slice(1).map(o=>outcome(o,g.n,compact)).join(''):'')+'</div>'
}
const row=n=>rows.find(r=>r.n===+n)
const at=n=>$('#turn'+n),topOf=el=>el.getBoundingClientRect().top-feed.getBoundingClientRect().top
let far=false,anchor=null,where=0,peek=null,lastFocus=null,seen=new Set(),savedPeek=null
function content(r){
 const div=document.createElement('div')
 div.className='words'; div.innerHTML=r.html
 all('img[data-src]',div).forEach(img=>{
  const id=img.dataset.src,[w,h]=sizes[id]
  img.width=w;img.height=h;img.style.aspectRatio=w+'/'+h;img.style.height='auto'
  if(photos[id])img.src=photos[id]
  else img.outerHTML='<span class="image" style="aspect-ratio:'+w+'/'+h+'" data-pic="'+id+'"></span>'
 })
 return div
}
function turn(r,i,inSide=false){
 let item=document.createElement('article')
 item.className='turn '+(r.me?'you':'agent')
 item.dataset.n=r.n
 if(!inSide)item.id='turn'+r.n
 if(inSide||r.me||!i||rows[i-1].me){
  item.innerHTML='<div class="author"><b>'+(r.me?'You':'Coordinator')+'</b><time>'+r.t+' PM</time>'+(inSide?'<button class="jump" data-go="'+r.n+'">In chat '+jumpIcon+'</button>':'')+'</div>'
 }
 if(!inSide&&!r.me){
  const g=group(r.n)
  if(g&&!rows.slice(Math.max(0,i-2),i).some(x=>x.n===g.n)){
   item.insertAdjacentHTML('beforeend','<button class="origin" data-go="'+g.n+'"><span>'+g.ask+'</span>'+svg('M9 5 3 11l6 6M3 11h11q7 0 7 8')+'</button>')
  }
 }
 item.append(content(r))
 if(r.me)item.insertAdjacentHTML('beforeend','<button hidden class="fold">Show more</button>')
 const g=groups.find(g=>g.n===r.n)
 if(g&&!inSide)item.insertAdjacentHTML('beforeend',under(g))
 return item
}
for(let [i,r] of rows.entries())chat.append(turn(r,i))
function reflow(el){
 for(const item of all('.you',el)){
  const words=$('.words',item),fold=$('.fold',item)
  const long=words.scrollHeight>99
  words.classList.toggle('cut',long);fold.hidden=!long
 }
}
function makeIndex(){
 index.replaceChildren()
 for(let g of groups){
  const line=document.createElement('div')
  line.className='line'+(g.n===anchor.g?' here':'')
  line.dataset.n=g.n
  line.innerHTML='<button class="ask" data-go="'+g.n+'">'+g.ask+'</button>'+(under(g,true)||'<button class="latest" data-go="'+g.answers.at(-1)+'">'+g.last+'</button>')
  if(g.n===anchor.g)$('.ask',line).setAttribute('aria-current','location')
  index.append(line)
 }
}
function position(){
 const items=all('.turn',chat)
 const el=items.find(el=>topOf(el)+el.offsetHeight>25)||items.at(-1)
 const n=+el.dataset.n
 return {n,y:topOf(el),g:group(n)?.n||n}
}
function restore(a){if(a&&at(a.n))feed.scrollTop+=topOf(at(a.n))-a.y}
function updateZoom(){
 zoom.innerHTML=svg(glass+(far?'M10 7v6':''))+(far?'Back to chat':'Zoom out')
 zoom.setAttribute('aria-pressed',far)
 zoom.title=far?'Return to your reading position':'See your requests and their threads'
}
function arrive(el,delta){
 if(!motion())return
 el.getAnimations().forEach(x=>x.cancel())
 el.animate([{opacity:.2,transform:'translateY('+Math.max(-80,Math.min(80,delta))+'px)'},{opacity:1,transform:'translateY(0)'}],{duration:220,easing:'cubic-bezier(.2,.75,.22,1)'})
}
function overview(){

 anchor=position()
 far=true
 makeIndex();chat.hidden=true;index.hidden=false;updateZoom()
 feed.scrollTop=where
 const here=$('.here',index)
 if(here){
  if(topOf(here)<0||topOf(here)>feed.clientHeight-180)feed.scrollTop+=topOf(here)-feed.clientHeight*.4
  const delta=Math.min(60,Math.max(6,anchor.y+28))-topOf(here)
  for(const line of all('.line',index)){
   if(line!==here)arrive(line,(topOf(line)-topOf(here))*.35)
   else if(motion())line.animate([{transform:'translateY('+delta+'px)',opacity:.65},{transform:'translateY(0)',opacity:1}],{duration:245,easing:'cubic-bezier(.22,.8,.25,1)'})
  }
 }
}
function go(n,source){
 let start=0,back=!n
 if(far){
  const origin=source||$('.here',index)
  start=origin?topOf(origin):0
  where=feed.scrollTop
  far=false;index.hidden=true;chat.hidden=false;updateZoom()
 }

 reflow(chat)
 if(back){
  restore(anchor)

 }
 else {
  const target=at(n)
  if(!target)return
  feed.scrollTop+=topOf(target)-24
  if(n===896)seen.add(n)
 }
 const main=at(n||anchor.n)
 arrive(chat,start-topOf(main))
 if(!back){
  main.tabIndex=-1
  main.focus({preventScroll:true})
  if(motion())($('.author b',main)||$('.words',main)).animate([{color:'#c2beff'},{color:getComputedStyle($('.author b',main)||$('.words',main)).color}],{duration:750})
 }
}
let tabs=[]
function closeSide(){
 const saved=far?null:position()
 side.hidden=true;side.replaceChildren();peek=null
 if(saved){reflow(chat);restore(saved)}
 if(lastFocus?.isConnected)lastFocus.focus({preventScroll:true})
}
function openSide(n,key,button){
 const saved=far?null:position(),g=group(n),o=g.out.find(x=>x.key===key)
 if(button)lastFocus=button
 visited.add(key)
 if(!tabs.some(t=>t.key===key))tabs.push({...o,n})
 side.hidden=false
 side.innerHTML='<header><button class="pick" data-list-tabs>Threads</button>'+tabs.slice(-3).map(t=>'<button class="pick" data-open="'+t.n+'" data-key="'+t.key+'" aria-pressed="'+(t.key===key)+'"><span class="title">'+t.name+'</span></button>').join('')+'<button class="dismiss" aria-label="Close panel">'+svg('M6 6l12 12M18 6 6 18')+'</button></header><div class="reader"><div class="author"><span class="mark">'+input.icons[o.host]+'</span><span class="title">'+o.name+'</span><span>'+o.state+'</span></div></div>'
 const reader=$('.reader',side)
 if(o.host==='goal'){
  reader.insertAdjacentHTML('beforeend','<h3>You asked</h3>')
  reader.append(content(row(n)))
  reader.insertAdjacentHTML('beforeend','<h3>What was done</h3><p class="words">'+(o.note||o.name)+'</p>')
 }else reader.insertAdjacentHTML('beforeend','<div class="words">'+o.note+'</div>')
 reader.insertAdjacentHTML('beforeend','<button class="jump" data-go="'+n+'">In chat '+jumpIcon+'</button>')
 all('.outcome[data-key="'+key+'"]').forEach(el=>all('.dot,.update',el).forEach(x=>x.remove()))
 if(saved){reflow(chat);restore(saved)}
 if(motion())side.animate([{opacity:0,transform:'translateX(12px)'},{opacity:1,transform:'none'}],{duration:170,easing:'ease-out'})
 $('.dismiss',side).focus({preventScroll:true})
}
zoom.onclick=()=>far?go():overview()
document.addEventListener('click',e=>{
 const btn=e.target.closest('button')
 if(!btn&&e.target.closest('.line'))return go(+e.target.closest('.line').dataset.n)
 if(!btn)return
 if(btn.dataset.go)return go(+btn.dataset.go,btn)
 if(btn.dataset.open)return openSide(+btn.dataset.open,btn.dataset.key,btn)
 if(btn.dataset.more){
  const n=+btn.dataset.more
  if(opened.has(n))opened.delete(n);else opened.add(n)
  all('[data-list="'+n+'"]').forEach(el=>{el.outerHTML=under(group(n),index.contains(el))})
  $('[data-more="'+n+'"]',far?index:chat).focus({preventScroll:true})
 }
 if(btn.hasAttribute('data-list-tabs')){
  $('.reader',side).innerHTML=groups.flatMap(g=>g.out.map(o=>outcome(o,g.n,true))).join('')
 }
 if(btn.classList.contains('dismiss'))return closeSide()
 if(btn.classList.contains('fold')){
  const words=$('.words',btn.parentElement),open=words.classList.toggle('open')
  btn.textContent=open?'Show less':'Show more'
  if(!open)btn.closest('article').scrollIntoView({block:'nearest'})
 }
 if(btn.dataset.photo&&photos[btn.dataset.photo]){
  const dlg=$('#photo');$('img',dlg).src=photos[btn.dataset.photo];$('img',dlg).alt=$('img',btn)?.alt||'Picture'
  dlg.showModal()
 }
})
$('#photo').onclick=e=>{if(!e.target.matches('img'))$('#photo').close()}
const seenObserver=new IntersectionObserver(entries=>{if(!far&&entries.some(e=>e.isIntersecting))seen.add(896)},{root:feed,rootMargin:'0px 0px -125px 0px'})
document.fonts.ready.then(()=>{
 updateZoom()
 pane.style.setProperty('--co-foot',$('.ib-pfoot').offsetHeight+'px')
 reflow(chat)
 restore({n:886,y:14})
 seenObserver.observe(at(896))
 window.addEventListener('resize',()=>{if(!far){const a=position();reflow(chat);restore(a);if(!side.hidden)reflow(side)}})
 document.documentElement.dataset.ready='yes'
})
