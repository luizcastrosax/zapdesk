// Pure transformations, shared with the offline tests.
export const digits = s => String(s ?? '').replace(/\D/g,'');
const special = new Set(['history','smb_app_state_sync','smb_message_echoes']);
export function split(payload, waba, phone) {
  const records=[], passthrough=[];
  for(const entry of payload.entry) {
    const changes=[];
    for(const change of entry.changes) {
      if(!special.has(change.field)) { changes.push(change); continue; }
      const v=change.value;
      if(String(entry.id)!==waba || v.metadata?.phone_number_id!==phone) throw Error('channel');
      const put=(kind,key,peer,time,data)=>{
        if(!key || !time || !Number.isSafeInteger(Number(time))) throw Error('invalid record');
        records.push({kind,key,peer,at:Number(time),data});
      };
      const msg=(m,peer,out)=>{
        if(!peer || !m.id) throw Error('message');
        put('message',m.id,peer,m.timestamp,{direction:out?'out':'in',type:m.type,
          text:m.text?.body ?? m[m.type]?.caption ?? '',media:m[m.type]?.id ?? null});
      };
      if(change.field==='history') {
        for(const h of v.history??[]) {
          for(const thread of h.threads??[]) for(const m of thread.messages??[]) {
            const peer=digits(thread.id);
            msg(m,peer,!!m.to && digits(m.to)===peer || digits(m.from)===digits(v.metadata.display_phone_number) && !!digits(m.from));
          }
          if(h.metadata) {
            const {phase,chunk_order,progress}=h.metadata;
            put('chunk',JSON.stringify([phase,chunk_order,progress]),'',Math.floor(Date.now()/1000),{phase,chunk_order,progress});
          }
        }
      } else if(change.field==='smb_message_echoes') {
        for(const m of v.message_echoes??[]) msg(m,digits(m.to),true);
      } else {
        for(const s of v.state_sync??[]) {
          if(s.type!=='contact') continue;
          const key=digits(s.contact.phone_number);
          put('contact',key,key,s.metadata.timestamp,{action:s.action,name:/remove|delete/i.test(s.action)?'':s.contact.full_name||s.contact.first_name||''});
        }
      }
      // Preserve opt-outs, unsupported media updates and unknown variants for review.
      if(v.errors?.length || v.history?.some(h=>h.errors?.length)) records.push({kind:'notice'});
    }
    if(changes.length) passthrough.push({...entry,changes});
  }
  return {records,forward:passthrough.length?{...payload,entry:passthrough}:null};
}
const words=s=>new Set(String(s).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(x=>!['que','para','por','uma','dos','das','com','qual','como','tem','voces','você','voce'].includes(x)));
export function retrieve(rows,channel,question){
  const q=words(question);
  return rows.filter(r=>r.channel===channel && r.approved===true).map(r=>{
    const w=words(r.title+' '+r.answer);
    const n=[...q].filter(x=>w.has(x)).length;
    return {...r,score:n/Math.max(1,q.size)};
  }).filter(r=>r.score>=0.4).sort((a,b)=>b.score-a.score).slice(0,3);
}
export async function draft(rows,channel,question,generate){
  const docs=retrieve(rows,channel,question);
  if(!docs.length) return {draft:'Sem fonte suficiente. Encaminhe para revisão humana.',sources:[]};
  const sources=docs.map(({id,title,answer})=>({id,title,answer}));
  const text=generate?await generate(question,sources):sources.map(s=>s.answer).join('\n');
  return {draft:text,sources,mode:generate?'IA':'consulta local'};
}
export function syncBody(type){
  if(!['smb_app_state_sync','history'].includes(type)) throw Error('sync');
  return {messaging_product:'whatsapp',sync_type:type};
}

export function profile(slug){
 if(slug==='horizontal')return {slot:1,prefix:'HZ_',agent:'Mayara',company:'Horizontal',end:'4745'};
 if(slug==='igreen')return {slot:2,prefix:'IG_',agent:'Luiz Castro',company:'iGreen Energy',end:'2238'};
 throw Error('unknown workspace');
}
export function supervised(payload,waba,channel){
 if(!channel||!waba)throw Error('not bound');
 for(const e of payload.entry)for(const c of e.changes){
  if(e.id!==waba||c.value.metadata?.phone_number_id!==channel)throw Error('channel mismatch');
 }
 const {records,forward}=split(payload,waba,channel);
 for(const entry of forward?.entry||[])for(const change of entry.changes){
  if(change.field!=='messages')continue;
  for(const m of change.value.messages||[]){
   if(!m.id||!digits(m.from)||!Number.isSafeInteger(Number(m.timestamp)))throw Error('invalid message');
   records.push({kind:'message',key:m.id,peer:digits(m.from),at:Number(m.timestamp),data:{
    direction:'in',type:m.type,text:m.text?.body??m[m.type]?.caption??'',media:m[m.type]?.id??null}});
  }
 }
 return records;
}
