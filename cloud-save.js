/* Optional, account-scoped cloud snapshots. Local game storage remains authoritative. */
(function(){
'use strict';
const LIMIT=890000, MAX_UNPACK=12*1024*1024, KEY='acr-cloud-links-v1:';
const validId=id=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const config=globalThis.ACR_FIREBASE_CONFIG;
const PENDING='acr-cloud-pending-v1:';
function safeConfig(c){return !!(c&&typeof c.projectId==='string'&&/^[a-z0-9-]{6,40}$/.test(c.projectId)&&c.authDomain===c.projectId+'.firebaseapp.com'&&typeof c.apiKey==='string'&&c.apiKey.startsWith('AIza')&&typeof c.appId==='string'&&/^1:[0-9]+:web:[0-9a-f]+$/.test(c.appId));}
function readLinks(uid){try{const v=JSON.parse(localStorage.getItem(KEY+uid)||'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return {};}}
function putLink(uid,local,val){
 const links=readLinks(uid); if(val)links[local]=val;else delete links[local];
 localStorage.setItem(KEY+uid,JSON.stringify(links));
}
function getLink(uid,local){if(!validId(local))return null;const l=readLinks(uid)[local];return l&&validId(l.id)&&Number.isSafeInteger(l.version)&&l.version>=1?l:null;}
function attachLocal(uid,local,l){
 const links=readLinks(uid);
 for(const [id,link] of Object.entries(links))if(id!==local&&link?.id===l.id)delete links[id];
 links[local]=l;
 localStorage.setItem(KEY+uid,JSON.stringify(links));
}
function pendingIds(uid){try{const v=JSON.parse(localStorage.getItem(PENDING+uid)||'[]');return Array.isArray(v)?v.filter(validId):[];}catch{return [];}}
function remember(uid,id,on){try{const set=new Set(pendingIds(uid));if(on)set.add(id);else set.delete(id);localStorage.setItem(PENDING+uid,JSON.stringify([...set]));}catch{}}
function nextVersion(remote,expected){
 if(remote!==expected){const e=Error('Existe uma cópia mais recente na nuvem ou a cópia foi excluída. A sua carreira local não foi alterada.');e.code='acr/conflict';throw e;}
 return (remote??0)+1;
}
async function pack(backup){
 const text=JSON.stringify(backup); if(text.length>MAX_UNPACK)throw Error('Esta carreira excede o tamanho suportado para sincronizar. Use Backup.');
 if(typeof CompressionStream==='function'){
  const zipped=new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  if(zipped.length<=Math.floor((LIMIT-4)*3/4)){
   const parts=[];for(let j=0;j<zipped.length;j+=8192)parts.push(String.fromCharCode(...zipped.subarray(j,j+8192)));
   return 'gz:'+btoa(parts.join(''));
  }
 }
 if(new TextEncoder().encode(text).length+5>LIMIT)throw Error('Esta carreira é grande demais para enviar neste navegador. Use Backup.');
 return 'json:'+text;
}
async function unpack(payload){
 if(typeof payload!=='string'||payload.length>LIMIT)throw Error('Cópia inválida na nuvem.');
 if(payload.startsWith('json:'))return JSON.parse(payload.slice(5));
 if(!payload.startsWith('gz:')||typeof DecompressionStream!=='function')throw Error('Não foi possível abrir este formato neste navegador.');
 const reader=new Blob([Uint8Array.from(atob(payload.slice(3)),c=>c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
 const decoder=new TextDecoder('utf-8',{fatal:true});let bytes=0,out=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>MAX_UNPACK)throw Error('Cópia descompactada grande demais.');out.push(decoder.decode(value,{stream:true}));}out.push(decoder.decode());}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 return JSON.parse(out.join(''));
}
function summary(backup){const g=backup?.record?.game;
 if(backup?.format!=='acr-career-1'||typeof g?.clubId!=='string'||!/^[-a-z0-9_]{1,40}$/i.test(g.clubId)||!Number.isInteger(g.year)||g.year<2026||g.year>2200||!Number.isInteger(g.round)||g.round<1||g.round>200)throw Error('Carreira inválida.');
 return {club:g.clubId,year:g.year,round:g.round};
}
function statusError(e){
 const choices={'auth/popup-blocked':'O navegador bloqueou a janela do Google. Use o formulário de e-mail nesta tela.','auth/popup-closed-by-user':'A janela de entrada foi fechada.','auth/unauthorized-domain':'O domínio do jogo ainda não foi autorizado.','permission-denied':'A conta não tem acesso a essa cópia.','unavailable':'Sem conexão com a nuvem. Seu progresso continua neste navegador.'};
 if(e?.code==='acr/conflict')return e.message;
 if(e?.code)return choices[e.code]||'Não foi possível conectar à nuvem. Tente de novo.';
 return e?.message||'Não foi possível conectar à nuvem.';
}
function cloudFactory(makeAdapter){
 let adapter=null, init=null, uid=null, waitingAccount=null, email='', state='Carreiras locais não são enviadas sem você escolher.', rows=[], open=false, panel, rowNodes;
 const timers=new Map(), running=new Map(), conflicts=new Set(), dirty=new Set();let epoch=0;
 const local=(p,d,o)=>globalThis.canchaLocalApi(p,d,o);
 function reportStatus(){
  document.querySelectorAll('[data-cloud-status]').forEach(node=>{node.textContent=state;});
 }
 const status=msg=>{state=msg;reportStatus();};
 function matches(user,ticket){return user&&uid===user&&ticket===epoch;}
 function requireSession(){if(!uid||!adapter)throw Error('Entre com a sua conta primeiro.');return [uid,epoch];}
 async function refresh(){
  const [user,ticket]=requireSession();const list=await adapter.list(user);
  if(!matches(user,ticket))return; rows=list.filter(r=>validId(r.id)&&Number.isSafeInteger(r.version)&&r.version>0);if(open)paint();
 }
 function schedule(id,wait=1200){
  if(!uid||!validId(id)||!getLink(uid,id)||conflicts.has(id))return;
  dirty.add(id);remember(uid,id,true);status('Sincronização pendente; o progresso está salvo neste navegador.');clearTimeout(timers.get(id));
  timers.set(id,setTimeout(()=>{timers.delete(id);void push(id);},wait));
 }
 async function push(id,initial=false){
  if(running.has(id)){dirty.add(id);return running.get(id);}
  const [user,ticket]=requireSession();
  const existing=getLink(user,id);
  if(!existing&&!initial)return;
  dirty.delete(id);
  const p=(async()=>{
   const result=await local('backup',undefined,{saveId:id});
   if(!result.ok)throw Error('Não foi possível ler esta carreira local.');
   const payload=await pack(result.body);
   if(!matches(user,ticket))return;
   const current=getLink(user,id);if(existing&&(current?.id!==existing.id||current?.version!==existing.version))return;
   const cid=existing?.id??crypto.randomUUID();
   const version=await adapter.write(user,cid,existing?.version??null,{...summary(result.body),payload});
   if(!matches(user,ticket))return;
   putLink(user,id,{id:cid,version});if(!dirty.has(id))remember(user,id,false);
   status('Salvo na nuvem.'); if(open)await refresh();
  })();
  running.set(id,p);
  try{await p;}catch(e){
   if(!matches(user,ticket))return;
   if(e?.code==='acr/conflict')conflicts.add(id);else if(existing)dirty.add(id);
   status(statusError(e));if(open&&e?.code==='acr/conflict')paint();
   return false;
  }finally{running.delete(id);}
  if(matches(user,ticket)&&dirty.has(id)&&!conflicts.has(id))schedule(id);
  return true;
 }
 async function restore(id){
  const [user,ticket]=requireSession();
  const known=Object.entries(readLinks(user)).find(([lid,v])=>validId(lid)&&v?.id===id);
  if(known&&running.has(known[0]))await running.get(known[0]).catch(()=>{});
  const remote=await adapter.read(user,id);
  if(!matches(user,ticket))return;
  if(!remote)throw Error('Esta cópia não existe mais na nuvem.');
  if(known&&known[1].version===remote.version&&!conflicts.has(known[0])){
   const current=await local('game',undefined,{saveId:known[0]});
   if(current.ok){status('Esta carreira já está em Carreiras salvas.');panel.close();await globalThis.acrReloadCareers?.();return;}
  }
  const backup=await unpack(remote.payload);summary(backup);
  if(!matches(user,ticket))return;
  const localId=crypto.randomUUID();
  const imported=await local('careers/import',{requestId:localId,backup},{});
  if(!imported.ok)throw Error(imported.body?.error||'Cópia incompatível com esta versão do jogo.');
  if(!matches(user,ticket))return;
  if(known){clearTimeout(timers.get(known[0]));timers.delete(known[0]);dirty.delete(known[0]);conflicts.delete(known[0]);remember(user,known[0],false);}
  attachLocal(user,localId,{id,version:remote.version});
  status('Cópia da nuvem aberta como carreira neste navegador.');panel.close();
  await globalThis.acrReloadCareers?.();
 }
 function el(tag,text){const node=document.createElement(tag);if(text)node.textContent=text;return node;}
 function action(text,fn,cls='small'){
  const b=el('button',text);b.type='button';b.className=cls;
  b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){status(statusError(e));}finally{b.disabled=false;}};
  return b;
 }
 function paint(){
  if(!panel||!open)return;
  const shell=panel.querySelector('[data-cloud-content]');shell.replaceChildren();
  if(!uid){
   shell.append(el('p','Use o mesmo link em outro aparelho com a mesma conta. Sem entrar, o jogo continua salvando neste navegador.'));
   if(!waitingAccount)shell.append(action('Entrar com Google',()=>adapter.login(),'small'));
   const slot=el('div');
   slot.innerHTML='<form id="acr-email-form" hidden style="margin:1rem 0"><h2>Entrar com e-mail</h2><label>E-mail<input class="field" type="email" name="email" autocomplete="email" required></label><label>Senha do jogo<input class="field" type="password" name="password" autocomplete="current-password" maxlength="128"></label><small>Primeira vez? Crie uma senha para o jogo, diferente da sua senha do Google.</small><div class="actions"><button class="primary" type="submit" value="signin">Entrar</button><button class="small" type="submit" value="register">Criar conta</button><button class="small" type="submit" value="reset">Esqueci a senha</button></div></form><section id="acr-verify" hidden><h2>Confirme seu e-mail</h2><div class="actions"><button class="primary" id="acr-check-email" type="button">Já confirmei</button><button class="small" id="acr-resend" type="button">Reenviar e-mail</button><button class="small" id="acr-change-email" type="button">Trocar e-mail</button></div></section>';
   shell.append(slot);
   try{adapter.bindEmail(slot,status,session).show(waitingAccount);}catch{slot.replaceChildren(el('p','Não consegui carregar a opção de e-mail. Atualize a página.'));}
   return;
  }
  shell.append(el('p','Conta: '+email),el('p','Escolha quais carreiras enviar. Se você jogar a mesma carreira em dois lugares ao mesmo tempo, a cópia mais recente não é sobrescrita. A cópia local fica no aparelho, inclusive após sair.'));
  shell.append(action('Atualizar lista',refresh),action('Sair',()=>adapter.logout()));
  const cloudList=el('section');cloudList.append(el('h3','Na nuvem'));
  if(!rows.length)cloudList.append(el('p','Nenhuma carreira sincronizada.'));
  for(const row of rows){
   const card=el('article');card.className='cloud-row';
   card.append(el('span',(globalThis.acrCloudClubName?.(row.club)||row.club)+' · '+row.year+' · Rodada '+row.round),
    action('Trazer para este navegador',()=>restore(row.id)),
    action('Excluir da nuvem',async()=>{
     const step=el('div');step.append(el('p','Excluir esta cópia da nuvem? A cópia deste navegador não será apagada.'),
      action('Confirmar exclusão',async()=>{
       const [user,ticket]=requireSession();await adapter.remove(user,row.id,row.version);
       if(matches(user,ticket)){status('Cópia removida da nuvem.');await refresh();}
      }),action('Cancelar',()=>step.remove()));
     card.append(step);
    }));
   cloudList.append(card);
  }
  shell.append(cloudList);
  const localList=el('section');localList.append(el('h3','Neste navegador'));shell.append(localList);
  const currentUid=uid,currentEpoch=epoch;
  void local('careers').then(result=>{
   if(!matches(currentUid,currentEpoch)||!localList.isConnected)return;
   const values=Array.isArray(result.body)?result.body:[];
   if(!values.length)localList.append(el('p','Nenhuma carreira local.'));
   for(const game of values){
    if(!validId(game.id))continue;
    const card=el('article');card.className='cloud-row';
    const link=getLink(uid,game.id),conflict=conflicts.has(game.id);
    card.append(el('span',(globalThis.acrCloudClubName?.(game.clubId)||game.clubId)+' · '+game.year+' · Rodada '+game.round+(conflict?' · cópia local preservada':link?' · vinculada':'')));
    if(conflict)card.append(action('Salvar como outra carreira',async()=>{
     putLink(uid,game.id,null);conflicts.delete(game.id);await push(game.id,true);paint();
    }));
    else card.append(action(link?'Salvar agora':'Ativar sincronização',()=>push(game.id,true)));
    localList.append(card);
   }
  }).catch(()=>{if(localList.isConnected)localList.append(el('p','Não consegui ler as carreiras locais.'));});
 }
 function session(user){
  if(user){try{localStorage.setItem('acr-cloud-used-v1','1');}catch{}}
  epoch++;waitingAccount=user&&!user.emailVerified?user:null;uid=user?.emailVerified?user.uid:null;email=user?.email??'';rows=[];conflicts.clear();dirty.clear();timers.forEach(clearTimeout);timers.clear();
  status(uid?'Escolha uma carreira para sincronizar.':waitingAccount?'Confirme seu e-mail antes de sincronizar.':'Entre com seu e-mail ou com Google. Seus dados locais não mudaram.');
  if(open)paint();
  if(uid){for(const id of pendingIds(uid))schedule(id,250);if(open)void refresh().catch(e=>status(statusError(e)));}
 }
 async function connect(){
  if(adapter)return;
  try{init??=makeAdapter().then(a=>{adapter=a;a.listen(session);return a;});await init;}
  catch(e){init=null;throw e;}
 }
 async function show(){
  if(!panel){
   panel=el('dialog');panel.className='arena-profile cloud-dialog';panel.setAttribute('aria-label','Carreiras na nuvem');
   const body=el('div');body.dataset.cloudContent='';const line=el('p',state);line.dataset.cloudStatus='';line.setAttribute('role','status');
   panel.append(el('h2','Carreiras na nuvem'),line,body,action('Fechar',()=>panel.close()));
   panel.addEventListener('close',()=>{open=false;});document.body.append(panel);
  }
  if(panel.open)return;
  open=true;panel.showModal();
  if(!adapter){
   status('Conectando...');
   try{await connect();}
   catch(e){init=null;status(statusError(e));return;}
  }
  paint();if(uid)void refresh().catch(e=>status(statusError(e)));
 }
 function changed(path,id,data,result){
  if(!uid||!id)return;
  if(path==='careers/delete'){clearTimeout(timers.get(id));timers.delete(id);dirty.delete(id);remember(uid,id,false);return;}
  if(path==='backup'||(path==='live/step'&&!data?.finish&&!result?.match?.done&&result?.match&&!result.match.atHalftime))return;
  schedule(id);
 }
 globalThis.addEventListener?.('online',()=>{if(uid)for(const id of [...dirty])schedule(id,100);});
 document.addEventListener('visibilitychange',()=>{if(document.hidden&&uid)for(const id of [...dirty]){
  if(conflicts.has(id))continue;clearTimeout(timers.get(id));timers.delete(id);void push(id);
 }});
 try{if(localStorage.getItem('acr-cloud-used-v1')==='1')void connect().catch(()=>{});}catch{}
 return {show,changed,reportStatus};
}
if(typeof module==='object'&&module.exports){module.exports={validId,safeConfig,nextVersion,pack,unpack,summary,cloudFactory};return;}
if(!safeConfig(config)||location.protocol!=='https:')return;
const sdk='https://www.gstatic.com/firebasejs/12.9.0/';
async function firebase(){
 const [A,U,D]=await Promise.all([import(sdk+'firebase-app.js'),import(sdk+'firebase-auth.js'),import(sdk+'firebase-firestore.js')]);
 const app=A.initializeApp(config),auth=U.getAuth(app),db=D.getFirestore(app);
 const ref=(u,id)=>D.doc(db,'players',u,'careers',id), blob=(u,id)=>D.doc(db,'players',u,'snapshots',id);
 return {
  listen:fn=>U.onAuthStateChanged(auth,fn),bindEmail:(root,note,onUser)=>globalThis.acrLeagueEmail(U,auth,{root,note,onUser}),login:()=>U.signInWithPopup(auth,new U.GoogleAuthProvider()),logout:()=>U.signOut(auth),
  read:async(u,id)=>{const s=await D.getDocFromServer(blob(u,id));return s.exists()?s.data():null;},
  list:async u=>{
   const result=[];let last=null;
   for(;;){
    const args=[D.orderBy('at','desc'),D.limit(25)];if(last)args.push(D.startAfter(last));
    const snap=await D.getDocsFromServer(D.query(D.collection(db,'players',u,'careers'),...args));
    for(const s of snap.docs){const {club,year,round,version}=s.data();result.push({id:s.id,club,year,round,version});}
    if(snap.size<25)return result;
    last=snap.docs.at(-1);
   }
  },
  write:(u,id,expected,data)=>D.runTransaction(db,async tx=>{
   const target=ref(u,id),old=await tx.get(target),version=nextVersion(old.exists()?old.get('version'):null,expected);
   const {payload,...meta}=data;tx.set(target,{...meta,version,at:D.serverTimestamp()});tx.set(blob(u,id),{payload,version});return version;
  }),
  remove:(u,id,expected)=>D.runTransaction(db,async tx=>{
   const target=ref(u,id),old=await tx.get(target);nextVersion(old.exists()?old.get('version'):null,expected);
   tx.delete(blob(u,id));tx.delete(target);
  })
 };
}
globalThis.acrCloud=cloudFactory(firebase);
})();
