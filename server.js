'use strict';
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const express=require('express'),{WebSocketServer}=require('ws');
const PORT=+process.env.PORT||3000,DIR=process.env.DATA_DIR||path.join(__dirname,'data'),F=path.join(DIR,'db.json');
fs.mkdirSync(DIR,{recursive:true});

/* Accounts and meetings are saved in DATA_DIR. Live data (students, chat, signaling) stays in memory. */
let store={users:{},rooms:{}};
try{store=Object.assign(store,JSON.parse(fs.readFileSync(F,'utf8')))}catch(e){}
for(const u of Object.values(store.users))u.role='b'; /* every account is Host and Attendant */
const mem={students:{},sig:{},chat:{}},COLS={rooms:store.rooms,...mem},ADM={},conns=new Set();
/* ACT: the one meeting an account is in right now. uid -> {code, role:'t' host | 's' attendant, c: connection, pid: browser page id} */
const ACT={};
let dirty=false;const save=()=>{dirty=true};
const flushDisk=()=>{if(!dirty)return;dirty=false;try{fs.writeFileSync(F+'.tmp',JSON.stringify(store));fs.renameSync(F+'.tmp',F)}catch(e){console.error('save failed',e.message)}};
setInterval(flushDisk,2000);
for(const s of['SIGTERM','SIGINT'])process.on(s,()=>{dirty=true;flushDisk();process.exit(0)});

/* ---- sessions: signed cookie, guests get a random id ---- */
let SECRET=process.env.SESSION_SECRET;
if(!SECRET){const sf=path.join(DIR,'secret');try{SECRET=fs.readFileSync(sf,'utf8')}catch(e){SECRET=crypto.randomBytes(32).toString('hex');try{fs.writeFileSync(sf,SECRET,{mode:0o600})}catch(e2){}}}
const sign=s=>crypto.createHmac('sha256',SECRET).update(s).digest('base64url');
const mk=(u,t)=>{const p=Buffer.from(JSON.stringify({u,t,e:Date.now()+30*864e5})).toString('base64url');return p+'.'+sign(p)};
function who(cookie){
  const m=/(?:^|;\s*)nw=([^;]+)/.exec(cookie||'');if(!m)return null;
  const[p,s]=m[1].split('.');if(!p||!s||s.length!==sign(p).length||!crypto.timingSafeEqual(Buffer.from(s),Buffer.from(sign(p))))return null;
  try{const d=JSON.parse(Buffer.from(p,'base64url'));if(d.e<Date.now())return null;
    if(d.t==='u'){const u=store.users[d.u];return u?{uid:u.id,user:u}:null}
    return /^g_[0-9a-f]{16}$/.test(d.u)?{uid:d.u,user:null}:null}catch(e){return null}
}
const setCookie=(q,s,v,age=2592000)=>s.setHeader('Set-Cookie','nw='+v+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+age+(q.secure?'; Secure':''));
function session(q,s){let w=who(q.headers.cookie);if(!w){const g='g_'+crypto.randomBytes(8).toString('hex');w={uid:g,user:null};setCookie(q,s,mk(g,'g'))}return w}
const pub=u=>u&&{name:u.name,email:u.email,role:u.role};
const scrypt=(pw,salt)=>new Promise((r,j)=>crypto.scrypt(pw,salt,64,(e,k)=>e?j(e):r(k.toString('hex'))));
const hits=new Map();
const limited=(k,max,ms)=>{const n=Date.now(),a=(hits.get(k)||[]).filter(t=>n-t<ms);a.push(n);hits.set(k,a);return a.length>max};
setInterval(()=>{const n=Date.now();for(const[k,a]of hits)if(!a.some(t=>n-t<36e5))hits.delete(k)},6e5);

/* ---- HTTP ---- */
const app=express();app.set('trust proxy',1);app.use(express.json({limit:'10kb'}));
app.use((q,s,n)=>{s.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','Permissions-Policy':'camera=(self), microphone=(self), display-capture=(self)'});n()});
app.get('/healthz',(q,s)=>s.send('ok'));
/* WebRTC servers. STUN is built in; set TURN_URL (+ TURN_USER, TURN_PASS) so voice and screen also work across strict networks. */
app.get('/api/ice',(q,s)=>{
  const l=[{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302']}];
  if(process.env.TURN_URL)l.push({urls:process.env.TURN_URL.split(',').map(x=>x.trim()).filter(Boolean),username:process.env.TURN_USER||'',credential:process.env.TURN_PASS||''});
  s.set('Cache-Control','no-store').json({iceServers:l});
});
app.get('/api/me',(q,s)=>{const w=session(q,s);s.set('Cache-Control','no-store').json({uid:w.uid,account:pub(w.user)})});
app.post('/api/signup',async(q,s)=>{
  if(limited('su'+q.ip,10,36e5))return s.status(429).json({error:'Too many attempts. Try again later.'});
  const b=q.body||{},e=String(b.email||'').trim().toLowerCase(),n=String(b.name||'').trim().slice(0,30),pw=b.password,role=b.role;
  if(!/^\S+@\S+\.\S+$/.test(e)||e.length>80)return s.status(400).json({error:'Enter a valid email.'});
  if(!n)return s.status(400).json({error:'Enter your name.'});
  if(typeof pw!=='string'||pw.length<8||pw.length>100)return s.status(400).json({error:'Password must be 8 to 100 characters.'});
  
  const salt=crypto.randomBytes(16).toString('hex'),h=await scrypt(pw,salt);
  if(Object.values(store.users).some(u=>u.email===e))return s.status(409).json({error:'That email already has an account. Log in instead.'});
  const u={id:'u_'+crypto.randomBytes(8).toString('hex'),email:e,name:n,role:'b',salt,hash:h,created:Date.now()};
  store.users[u.id]=u;save();setCookie(q,s,mk(u.id,'u'));s.json({account:pub(u)});
});
app.post('/api/login',async(q,s)=>{
  if(limited('li'+q.ip,20,9e5))return s.status(429).json({error:'Too many attempts. Wait a few minutes.'});
  const b=q.body||{},e=String(b.email||'').trim().toLowerCase(),pw=String(b.password||'').slice(0,100),u=Object.values(store.users).find(x=>x.email===e);
  const h=await scrypt(pw,u?u.salt:'0'.repeat(32));
  if(!u||!crypto.timingSafeEqual(Buffer.from(h),Buffer.from(u.hash)))return s.status(401).json({error:'Wrong email or password.'});
  setCookie(q,s,mk(u.id,'u'));s.json({account:pub(u)});
});
app.post('/api/logout',(q,s)=>{setCookie(q,s,'',0);s.json({ok:true})});
app.get('/',(q,s)=>s.sendFile(path.join(__dirname,'index.html')));
app.get('/client.js',(q,s)=>s.sendFile(path.join(__dirname,'client.js')));

/* ---- live database over WebSocket, with the access rules enforced here ---- */
const STAT=['idle','present','warning','break','returning','absent','left','waiting'];
const str=(v,n)=>typeof v==='string'?v.slice(0,n):'';
const num=(v,a,b)=>Math.min(b,Math.max(a,+v||0));
const hostOf=(c,code)=>{const r=store.rooms[code];return!!r&&r.host===c.uid};
const isAdm=(c,code)=>c.joined.has(code)&&!!ADM[code]&&ADM[code].has(c.uid);
const admit=(code,uid)=>(ADM[code]=ADM[code]||new Set()).add(uid);
const ALL=['rooms','students','sig','chat'];
let tm=null;const pend=new Set();
function notify(...cols){cols.forEach(x=>pend.add(x));if(!tm)tm=setTimeout(()=>{tm=null;const cs=[...pend];pend.clear();for(const c of conns)for(const s of c.subs.values())if(cs.includes(s.col))pushSub(c,s)},60)}
function visible(c,col,id,d){
  const code=col==='rooms'?id:d.room;
  if(hostOf(c,code))return d;
  if(!c.joined.has(code))return null;
  if(col==='rooms'){const{ph,lk,host,...p}=d;return p}
  if(col==='students')return id===c.uid?d:null;
  if(col==='sig')return isAdm(c,code)&&id===code+'_'+c.uid?d:null;
  return isAdm(c,code)?d:null;
}
function snapOf(c,s){
  const C=COLS[s.col];
  if(s.doc!==undefined){const d=C[s.doc],v=d&&visible(c,s.col,s.doc,d);return{doc:v?{id:s.doc,d:v}:null}}
  const docs=[];for(const id in C){const d=C[id];if(d[s.f]!==s.v)continue;const v=visible(c,s.col,id,d);if(v)docs.push({id,d:v})}
  return{docs};
}
function pushSub(c,s,force){const snap=snapOf(c,s),j=JSON.stringify(snap);if(!force&&j===s.last)return;s.last=j;if(c.ws.readyState===1)c.ws.send(JSON.stringify({sub:s.id,snap}))}
function okQ(c,m){
  if(!COLS[m.col])return false;
  if(m.doc!==undefined)return typeof m.doc==='string'&&m.doc.length<=80;
  return typeof m.v==='string'&&(m.col==='rooms'?m.f==='host'&&m.v===c.uid:m.f==='room');
}
function dropRoom(code){
  delete store.rooms[code];delete ADM[code];
  for(const u in ACT)if(ACT[u].code===code)delete ACT[u];
  for(const k in mem)for(const id in mem[k])if(mem[k][id].room===code)delete mem[k][id];
  save();notify(...ALL);
}
const ROOMK=['hname','title','when','ph','lk','live','created','reqPic','reqId','micmode','wr','sharing','sens'];
function pickRoom(d){
  const o={};
  for(const k of ROOMK){const v=d[k];if(typeof v==='string')o[k]=v.slice(0,120);else if(typeof v==='number'||typeof v==='boolean')o[k]=v}
  if(o.micmode&&!['off','opt','req'].includes(o.micmode))delete o.micmode;
  if('sens' in o)o.sens=Math.round(Math.min(10,Math.max(1,+o.sens||6)));
  return o;
}
function join(c,m){
  const code=str(m.code,8).toUpperCase(),r=store.rooms[code];
  if(!r)return{error:'nf'};
  if(hostOf(c,code))return{error:'host'}; /* hybrid accounts can't be host and attendant of the same meeting */
  const ok=!r.ph||(m.lk&&r.lk&&m.lk===r.lk)||(m.ph&&m.ph===r.ph);
  if(!ok)return limited('jf'+c.ip+code,10,6e5)?{error:'rate'}:{error:'pw'};
  c.joined.add(code);if(!r.wr)admit(code,c.uid);
  notify(...ALL);
  const{ph,lk,host,...p}=r;return{room:p};
}
/* One meeting at a time: claim it when entering, release it when leaving or when the connection drops. */
function release(c){const a=ACT[c.uid];if(a&&a.c===c)delete ACT[c.uid]}
function meetOp(c,m){
  const pid=str(m.pid,40),a=ACT[c.uid];
  if(m.action==='leave'){if(a&&(a.c===c||(pid&&a.pid===pid)))delete ACT[c.uid];return{ok:true}}
  if(m.action!=='claim')return{error:'bad'};
  const code=str(m.code,8).toUpperCase(),role=m.role==='t'?'t':'s';
  if(!store.rooms[code])return{error:'nf'};
  if(role==='t'&&!hostOf(c,code))return{error:'denied'};
  if(role==='s'&&hostOf(c,code))return{error:'host'};
  if(role==='s'&&!c.joined.has(code))return{error:'denied'};
  if(a){
    const same=a.code===code&&a.role===role;
    if(a.c===c){if(!same)return{error:'busy',code:a.code,role:a.role}}
    else if(!(same&&pid&&a.pid===pid)&&conns.has(a.c)&&a.c.ws.readyState===1)return{error:'busy',code:a.code,role:a.role};
  }
  ACT[c.uid]={code,role,c,pid};return{ok:true};
}
function read(c,m){
  if(!COLS[m.col])throw'bad';
  if(m.op==='get'){
    const d=COLS[m.col][m.doc];if(!d)return{exists:false};
    const v=visible(c,m.col,m.doc,d);
    return v?{exists:true,d:v}:m.col==='rooms'?{exists:true,d:{}}:{exists:false};
  }
  if(!okQ(c,m))throw'denied';
  return snapOf(c,m);
}
function write(c,m){
  const{op,col,doc:id}=m,C=COLS[col];
  if(!C||!['set','update','delete'].includes(op)||typeof id!=='string'||!/^[\w.:~-]{1,80}$/.test(id))throw'bad';
  const d=m.data&&typeof m.data==='object'&&!Array.isArray(m.data)?m.data:{},prev=C[id];
  if(col==='rooms'){
    if(!/^[A-Z0-9]{4,8}$/.test(id))throw'bad';
    if(prev&&prev.host!==c.uid)throw'denied';
    if(op==='delete'){if(prev)dropRoom(id);return}
    if(!prev){
      if(op!=='set'||(c.user&&c.user.role==='s'))throw'denied'; /* guests (no account) can host too */
      if(Object.values(store.rooms).filter(r=>r.host===c.uid).length>=50)throw'limit';
    }
    if(d.live===true){const a=ACT[c.uid];if(!a||a.role!=='t'||a.code!==id)throw'busy'}
    C[id]={...(op==='update'&&prev?prev:{}),...pickRoom(d),host:c.uid};
    if(op==='update'&&!prev)throw'nf';
    save();return;
  }
  if(col==='students'){
    if(prev&&hostOf(c,prev.room)){
      if(op==='delete'){delete C[id];return}
      if(op!=='update')throw'denied';
      for(const k of['admit','deny'])if(k in d)prev[k]=!!d[k];
      for(const k of['excuse','lower'])if(k in d)prev[k]=num(d[k],0,9e15);
      if(d.admit===true)admit(prev.room,id);
      if(d.deny===true)setTimeout(()=>{
        if(mem.students[id]!==prev)return;
        delete mem.students[id];if(ADM[prev.room])ADM[prev.room].delete(id);
        for(const x of conns)if(x.uid===id)x.joined.delete(prev.room);
        notify(...ALL);
      },3000);
      return;
    }
    if(id!==c.uid)throw'denied';
    if(op==='delete'){if(prev&&!c.joined.has(prev.room))throw'denied';delete C[id];return}
    if(op!=='set')throw'denied';
    const room=str(d.room,8).toUpperCase();
    if(!c.joined.has(room)||hostOf(c,room))throw'denied';
    const act=ACT[c.uid];if(!act||act.role!=='s'||act.code!==room)throw'busy';
    /* Keep each meeting's record of this person: moving to another meeting files the old row away instead of overwriting it. */
    let cur=prev;
    if(cur&&cur.room!==room){C[id+'~'+cur.room]=cur;delete C[id];cur=undefined}
    const ak=id+'~'+room;
    if(!cur&&C[ak]){cur=C[ak];delete C[ak]}
    const o={name:str(d.name,30),room,pic:/^data:image\/jpeg;base64,[\w+\/=]{0,30000}$/.test(d.pic||'')?d.pic:'',av:str(d.av,16),sid:str(d.sid,20),mic:!!d.mic,
      status:STAT.includes(d.status)?d.status:'idle',breaks:num(d.breaks,0,3),hand:!!d.hand,pool:num(d.pool,0,900),ok:num(d.ok,0,1e4),miss:num(d.miss,0,1e4),
      detected:!!d.detected,absentAt:num(d.absentAt,0,9e15),ts:num(d.ts,0,9e15)||Date.now()};
    if(!isAdm(c,room))o.status='waiting';
    for(const k of['admit','deny','excuse','lower'])if(cur&&k in cur)o[k]=cur[k];
    C[id]=o;return;
  }
  if(col==='sig'){
    if(op==='set'){
      const room=str(d.room,8);
      if(!hostOf(c,room)||id!==room+'_'+str(d.uid,40))throw'denied';
      C[id]={room,uid:d.uid,oid:str(d.oid,40),offer:str(d.offer,60000),ts:num(d.ts,0,9e15)};return;
    }
    if(!prev)throw'nf';
    if(op==='delete'){if(!hostOf(c,prev.room))throw'denied';delete C[id];return}
    if(id===prev.room+'_'+c.uid&&isAdm(c,prev.room)&&typeof d.answer==='string'){prev.answer=d.answer.slice(0,60000);return}
    throw'denied';
  }
  if(col==='chat'){
    const room=str(d.room,8),text=str(d.text,300).trim();
    if(op!=='set'||prev||!(hostOf(c,room)||isAdm(c,room)))throw'denied';
    if(!text)throw'bad';
    C[id]={room,uid:c.uid,name:str(d.name,30),t:hostOf(c,room),text,ts:Date.now()};
    const mine=Object.keys(C).filter(k=>C[k].room===room);
    if(mine.length>200)mine.sort((a,b)=>C[a].ts-C[b].ts).slice(0,mine.length-200).forEach(k=>delete C[k]);
    return;
  }
  throw'bad';
}

const server=http.createServer(app);
const wss=new WebSocketServer({server,path:'/ws',maxPayload:256*1024,verifyClient:({req})=>{
  const o=req.headers.origin;if(!o)return true;try{return new URL(o).host===req.headers.host}catch(e){return false}}});
wss.on('connection',(ws,req)=>{
  const w=who(req.headers.cookie);if(!w)return ws.close(4401,'no session');
  const c={ws,uid:w.uid,user:w.user,joined:new Set(),subs:new Map(),n:0,ip:String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',')[0].trim()};
  conns.add(c);ws.alive=true;ws.on('pong',()=>{ws.alive=true});
  ws.on('close',()=>{conns.delete(c);release(c)});ws.on('error',()=>{});
  ws.on('message',raw=>{
    if(++c.n>300)return ws.close(1008,'rate');
    let m;try{m=JSON.parse(String(raw))}catch(e){return}
    if(!m||typeof m!=='object')return;
    const reply=x=>{if(m.id!==undefined&&ws.readyState===1)ws.send(JSON.stringify({id:m.id,...x}))};
    try{
      if(m.op==='unsub'){c.subs.delete(m.id);return}
      if(m.op==='sub'){
        if(!okQ(c,m)){ws.send(JSON.stringify({sub:m.id,error:'denied'}));return}
        const s={id:m.id,col:m.col,doc:m.doc,f:m.f,v:m.v,last:''};c.subs.set(m.id,s);pushSub(c,s,true);return;
      }
      if(m.op==='join')return reply({result:join(c,m)});
      if(m.op==='meet')return reply({result:meetOp(c,m)});
      if(m.op==='get'||m.op==='query')return reply({result:read(c,m)});
      write(c,m);reply({result:true});notify(m.col);
    }catch(e){if(typeof e!=='string')console.error(e);reply({error:typeof e==='string'?e:'error'})}
  });
});
setInterval(()=>{for(const c of conns)c.n=0},1000);
setInterval(()=>wss.clients.forEach(w=>{if(!w.alive)return w.terminate();w.alive=false;w.ping()}),30000);
setInterval(()=>{
  const n=Date.now();
  for(const[code,r]of Object.entries(store.rooms))if(r.when?n-r.when>7*864e5:n-(r.created||n)>864e5)dropRoom(code);
  for(const k in mem)for(const id in mem[k]){const d=mem[k][id];if(!store.rooms[d.room]||(k==='students'&&n-d.ts>432e5))delete mem[k][id]}
},36e5);
server.listen(PORT,()=>console.log('NELTIA Workplace running on port '+PORT));
