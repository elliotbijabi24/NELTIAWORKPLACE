/* Replaces the built-in claude.use('user' | 'db' | 'downloads') services with this site's own server. */
(()=>{
  const meP=fetch('/api/me',{credentials:'same-origin'}).then(r=>r.json()).catch(()=>({uid:'g_offline',account:null}));
  meP.then(m=>{window.__me=m.account});
  let ws,ready,seq=0,meet=null;const pid=Math.random().toString(36).slice(2)+Date.now().toString(36);const pend=new Map(),subs=new Map(),joins=new Map();
  const raw=o=>{try{ws.send(JSON.stringify(o))}catch(e){}};
  function open(){
    ready=meP.then(()=>new Promise(res=>{
      ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');
      ws.onopen=()=>{joins.forEach((j,code)=>raw({op:'join',code,ph:j.ph,lk:j.lk}));
        if(meet)raw({op:'meet',action:'claim',code:meet.code,role:meet.role,pid,id:++seq}),pend.set(seq,{res:r=>{if(r&&r.error)window.dispatchEvent(new CustomEvent('meet-lost',{detail:r}))},rej:()=>{}});
        subs.forEach(s=>raw(s.req));res()};
      ws.onmessage=e=>{
        let m;try{m=JSON.parse(e.data)}catch(x){return}
        if(m.sub){const s=subs.get(m.sub);if(s){if(m.error)s.err&&s.err(new Error(m.error));else s.cb(m.snap)}return}
        const p=pend.get(m.id);if(p){pend.delete(m.id);m.error?p.rej(new Error(m.error)):p.res(m.result)}
      };
      ws.onclose=()=>{pend.forEach(p=>p.rej(new Error('closed')));pend.clear();setTimeout(open,1500)};
    }));
  }
  open();
  const call=req=>new Promise((res,rej)=>{
    const id=++seq;req.id=id;pend.set(id,{res,rej});
    setTimeout(()=>{if(pend.delete(id))rej(new Error('timeout'))},10000);
    ready.then(()=>raw(req));
  });
  const sub=(req,cb,err)=>{
    const id=++seq;req.id=id;req.op='sub';subs.set(id,{req,cb,err});
    ready.then(()=>raw(req));
    return()=>{subs.delete(id);raw({op:'unsub',id})};
  };
  const wd=(id,r)=>({id,exists:!!(r&&r.exists),data:()=>r&&r.d});
  const wq=r=>({docs:(r.docs||[]).map(x=>({id:x.id,data:()=>x.d}))});
  const db={
    collection:col=>({
      doc:id=>({
        set:data=>call({op:'set',col,doc:id,data}),
        update:data=>call({op:'update',col,doc:id,data}),
        delete:()=>call({op:'delete',col,doc:id}),
        get:async()=>wd(id,await call({op:'get',col,doc:id})),
        onSnapshot:(cb,err)=>sub({col,doc:id},s=>cb(wd(id,s.doc?{exists:true,d:s.doc.d}:null)),err)
      }),
      where:(f,o,v)=>({
        get:async()=>wq(await call({op:'query',col,f,v})),
        onSnapshot:(cb,err)=>sub({col,f,v},s=>cb(wq(s)),err)
      })
    }),
    join:async(code,ph,lk)=>{const r=await call({op:'join',code,ph,lk});if(r&&r.room)joins.set(code,{ph,lk});return r},
    /* One meeting at a time: claim before entering as host ('t') or attendant ('s'), release when leaving. */
    meet:async(code,role)=>{const r=await call({op:'meet',action:'claim',code,role,pid});if(r&&!r.error)meet={code,role};return r},
    unmeet:()=>{meet=null;return call({op:'meet',action:'leave',pid}).catch(()=>{})}
  };
  window.claude={use:async n=>{
    const me=await meP;window.__me=me.account;
    if(n==='user')return{id:async()=>me.uid,canEdit:async()=>!!me.account&&me.account.role!=='s',isOwner:async()=>false};
    if(n==='db')return db;
    if(n==='downloads')return{save:async({filename,data})=>{
      const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type:'text/csv'}));a.download=filename;
      document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}};
    return null;
  }};
})();
