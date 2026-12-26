// A small stand-in for the design tool's own script, only to click through these pages. Do not build on it.
window.DCLogic=class{constructor(){this.state={}}setState(p){this.state=Object.assign({},this.state,typeof p==='function'?p(this.state):p);window.__render()}};
window.__warn=new Set();
document.addEventListener('DOMContentLoaded',async()=>{
 const src=await (await fetch(location.href)).text();
 const a=src.indexOf('<x-dc>')+6,b=src.indexOf('</x-dc>');let t=src.slice(a,b);
 const hm=t.match(/<helmet>([\s\S]*?)<\/helmet>/);const helmet=hm[1];t=t.replace(hm[0],'');
 const sm=src.match(/<script type="text\/x-dc"[^>]*data-props='([^']*)'[^>]*>([\s\S]*?)<\/script>/)||src.match(/<script type="text\/x-dc"([^>]*)>([\s\S]*?)<\/script>/);
 const VOID=new Set('area base br col embed hr img input link meta source track wbr path0'.split(' '));
 const re=/<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|[^<]+|</g;
 const root={c:[]};const st=[root];let m;
 while(m=re.exec(t)){const top=st[st.length-1];
  if(m[1]){if(top.tag!==m[1]){window.__warn.add('close </'+m[1]+'> but open <'+top.tag+'> near '+t.slice(Math.max(0,m.index-80),m.index))}else st.pop()}
  else if(m[2]){const at={};for(const x of (m[3]||'').matchAll(/([\w:-]+)(?:="([^"]*)")?/g))at[x[1]]=x[2]??'';const n={tag:m[2],at,c:[]};top.c.push(n);if(!VOID.has(m[2])&&!m[4])st.push(n)}
  else if(!m[0].startsWith('<!--'))top.c.push(m[0])}
 if(st.length>1)window.__warn.add('unclosed <'+st[st.length-1].tag+'>');
 const C=(0,eval)('('+sm[2].replace(/^\s*(\/\/.*\n)*\s*class Component/,'class Component')+')');
 const inst=new C();let props={};try{const d=JSON.parse(sm[1]);for(const k in d)if(k[0]!=='$')props[k]=d[k].default}catch(e){}inst.props=props;window.__c=inst;
 const get=(p,s)=>{let v=s;for(const k of p.split('.')){if(v==null){window.__warn.add('hole '+p);return undefined}v=v[k]}if(v===undefined)window.__warn.add('hole '+p);return v};
 const ESC=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
 let H=[];
 const sub=(x,s)=>x.replace(/\{\{\s*([\w.]+)\s*\}\}/g,(_,p)=>{const v=get(p,s);return v==null?'':ESC(v)});
 const R=(n,s)=>{if(typeof n==='string')return sub(n,s);
  if(n.tag==='sc-if'){const v=get(n.at.value.replace(/[{}\s]/g,''),s);return v?n.c.map(c=>R(c,s)).join(''):''}
  if(n.tag==='sc-for'){const l=get(n.at.list.replace(/[{}\s]/g,''),s)||[];return l.map(i=>{const q=Object.assign({},s,{[n.at.as]:i});return n.c.map(c=>R(c,q)).join('')}).join('')}
  let o='<'+n.tag;for(const k in n.at){const v=n.at[k];if(/^on[A-Z]/.test(k)){const f=get(v.replace(/[{}\s]/g,''),s);if(typeof f!=='function')window.__warn.add('handler '+v);H.push([k.slice(2).toLowerCase(),f]);o+=' data-h'+(H.length-1)+'=""'}
   else if(/^(disabled|checked)$/.test(k)&&/^\{\{/.test(v)){if(get(v.replace(/[{}\s]/g,''),s))o+=' '+k}
   else o+=' '+k+'="'+sub(v,s)+'"'}
  if(n.tag==='textarea')return o+'>'+sub(n.at.value||'',s)+'</textarea>';
  return o+'>'+(VOID.has(n.tag)?'':n.c.map(c=>R(c,s)).join('')+'</'+n.tag+'>')};
 document.body.innerHTML='<div id=r></div>';document.head.insertAdjacentHTML('beforeend',helmet);
 window.__render=()=>{H=[];const F=document.activeElement,ix=F&&/^(INPUT|TEXTAREA)$/.test(F.tagName)?[...document.querySelectorAll('input,textarea')].indexOf(F):-1,ps=ix<0?null:F.selectionStart;try{const v=inst.renderVals();document.getElementById('r').innerHTML=root.c.map(c=>R(c,v)).join('')}catch(e){window.__warn.add('ERR '+e.stack);return}
  H.forEach(([ev,f],i)=>{const e=document.querySelector('[data-h'+i+']');if(e&&f)e.addEventListener(ev==='change'&&e.matches('textarea,input:not([type=checkbox]):not([type=radio])')?'input':ev,f)});
  if(ix>=0){const e=document.querySelectorAll('input,textarea')[ix];if(e){e.focus();try{e.setSelectionRange(ps,ps)}catch{}}}};
 window.__render();window.__ready=true;
});
