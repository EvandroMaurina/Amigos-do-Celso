'use strict';
(() => {
 const recover='Se você já usava o Google com este e-mail, pode definir uma senha do jogo em “Esqueci a senha”. Use o mesmo e-mail para manter o acesso.';
 const messages={
  'auth/invalid-email':'Confira o endereço de e-mail.',
  'auth/invalid-credential':'E-mail ou senha do jogo não conferem. Se é seu primeiro acesso por e-mail, toque em Criar conta.',
  'auth/email-already-in-use':'Já existe uma conta com este e-mail. '+recover,
  'auth/weak-password':'Crie uma senha do jogo com pelo menos 8 caracteres.',
  'auth/too-many-requests':'Muitas tentativas. Aguarde alguns minutos antes de tentar de novo.',
  'auth/network-request-failed':'Sem conexão com o Firebase. Confira a internet e tente novamente.',
  'auth/operation-not-allowed':'O login por e-mail ainda não está disponível. Tente novamente em instantes.'
 };
 const msg=e=>messages[e?.code]||'Não consegui concluir esta etapa. Tente de novo.';
 globalThis.acrLeagueEmail=function(F,auth,{note,onUser,root=document}){
  const form=root.querySelector('#acr-email-form'),email=form.elements.email,pwd=form.elements.password;
  const buttons=[...form.querySelectorAll('button')], pending=root.querySelector('#acr-verify'),
   resend=root.querySelector('#acr-resend'),again=root.querySelector('#acr-check-email'),change=root.querySelector('#acr-change-email');
  const busy=(v)=>[...buttons,resend,again,change].forEach(x=>x.disabled=v);
  const verificationUrl=()=>{const u=new URL(location.href);u.search='';u.hash='';return u.href;};
  async function perform(fn){busy(true);try{await fn();}catch(e){note(msg(e));}finally{busy(false);}}
  function show(user){
   pending.hidden=!user;form.hidden=!!user;
   if(user)note('Abra o e-mail de confirmação enviado para '+(user.email||'você')+'. Depois volte aqui e toque em “Já confirmei”.');
  }
  form.addEventListener('submit',e=>{
   e.preventDefault();
   const intent=e.submitter?.value||'signin',address=email.value.trim(),password=pwd.value;
   if(intent!=='reset'&&password.length<8&&intent==='register'){note('Crie uma senha do jogo com pelo menos 8 caracteres.');return;}
   if(intent!=='reset'&&!password){note('Digite a senha do jogo. Ela não é a senha do seu Gmail.');return;}
   pwd.value='';
   void perform(async()=>{
    if(intent==='reset'){
     await F.sendPasswordResetEmail(auth,address);
     note('Se existir uma conta com esse endereço, o link para definir a senha foi enviado. Confira também a pasta Spam.');
     return;
    }
    if(intent==='register'){
     const credentials=await F.createUserWithEmailAndPassword(auth,address,password);
     await F.sendEmailVerification(credentials.user,{url:verificationUrl()});
     show(credentials.user);
    }else{
     const credentials=await F.signInWithEmailAndPassword(auth,address,password);
     onUser(credentials.user);
    }
   });
  });
  resend.addEventListener('click',()=>void perform(async()=>{if(!auth.currentUser)return;await F.sendEmailVerification(auth.currentUser,{url:verificationUrl()});show(auth.currentUser);}));
  again.addEventListener('click',()=>void perform(async()=>{
   const user=auth.currentUser;if(!user)return;
   await F.reload(user);
   if(!user.emailVerified){note('O endereço ainda não foi confirmado. Abra o link do último e-mail e volte aqui.');return;}
   await user.getIdToken(true); onUser(user);
  }));
  change.addEventListener('click',()=>void perform(async()=>{await F.signOut(auth);show(null);note('Digite o endereço que você quer usar.');}));
  return {show};
 };
})();
