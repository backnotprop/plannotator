import { EARLY_FRAMES_MAX, EVENTS_CHANNEL, listPath, SETTINGS_PATH } from '../packages/inbox/earlyList';

/**
 * The settings read starts here for every window, thread links and the phone's included: the first rows wait for it
 * (firstRows.ts), so it must not start after the entry script while the list is already here.
 * The list read: the ordinary window at /, and at a thread link (#thread=…), whose pane waits for the list: started
 * here, the list reaches the Inbox before the window's other first reads (the decisions, the sessions) and is not
 * queued behind them. Other links and specialised windows keep their own request order.
 * The browser downloads the responses during the entry transfer. The app still reads and checks them.
 * Buffer the other tabs' stream exactly as prepareInboxEvents does until it takes over the channel.
 */
export const FIRST_LIST_SCRIPT = `<script>(function(){
  try {
    const load=crypto.randomUUID?.(),headers={Accept:"application/json"};
    if(load)headers["X-Plannotator-Load"]=load;
    const read=(path)=>{const controller=new AbortController(),response=fetch(path,{headers,cache:"no-store",signal:controller.signal});response.catch(()=>controller.abort());return {path,load,controller,response};};
    globalThis.__inboxFirstSettings=read(${JSON.stringify(SETTINGS_PATH)});
    if(location.pathname!=="/"||(location.hash&&!/^#thread=msg_/.test(location.hash))||location.search)return;
    const path=${JSON.stringify(listPath('', false))},controller=new AbortController();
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
    const response=fetch(path,{headers,cache:"no-store",signal:controller.signal});
    response.catch(()=>controller.abort());
    globalThis.__inboxFirstList={path,load,controller,response,events};
  }catch{}
})();</script>`;
