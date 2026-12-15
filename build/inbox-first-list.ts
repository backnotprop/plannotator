import { EARLY_FRAMES_MAX, EVENTS_CHANNEL, listPath } from '../packages/inbox/earlyList';

/**
 * Only the ordinary window at /. Direct links and specialised windows keep their own request order.
 * The browser downloads the response during the entry transfer. The app still reads and checks it.
 * Buffer the other tabs' stream exactly as prepareInboxEvents does until it takes over the channel.
 */
export const FIRST_LIST_SCRIPT = `<script>(function(){
  if(location.pathname!=="/"||location.hash||location.search)return;
  try {
    const path=${JSON.stringify(listPath('', false))},load=crypto.randomUUID?.(),controller=new AbortController();
    let events;
    if(typeof BroadcastChannel==="function"&&navigator.locks?.request&&typeof EventSource==="function"){
      const channel=new BroadcastChannel(${JSON.stringify(EVENTS_CHANNEL)}),frames=[];
      events={channel,frames};
      channel.onmessage=({data})=>{
        if(data?.type==="frame"&&data.frame?.name==="heartbeat")return;
        if(frames.length<${EARLY_FRAMES_MAX})frames.push(data);
        else controller.abort();
      };
    }
    const headers={Accept:"application/json"};
    if(load)headers["X-Plannotator-Load"]=load;
    const response=fetch(path,{headers,cache:"no-store",signal:controller.signal});
    response.catch(()=>controller.abort());
    globalThis.__inboxFirstList={path,load,controller,response,events};
  }catch{}
})();</script>`;
