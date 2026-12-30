/* Igiena Campus: per-QR live participation counters.
 * Technical events are isolated from exam results. No student name, number,
 * answers or grades are written to presence events. */
(function(root){
  "use strict";
  const MODULE="exam_presence_v1",REFRESH=5000;
  const labels={
    ro:{title:"Participare în timp real",joined:"Au accesat QR-ul",started:"Au început examenul",finished:"Au finalizat",hint:"Accesări distincte pe dispozitiv pentru acest QR; numărătoare cumulativă. Studenții sunt deduplicați la începerea examenului.",loading:"Se încarcă…",updated:"Actualizat la",error:"Actualizare indisponibilă; reîncercăm automat."},
    hu:{title:"Élő részvétel",joined:"Megnyitotta a QR-t",started:"Megkezdte a vizsgát",finished:"Befejezte",hint:"A QR-t megnyitó külön eszközök összesített száma. A vizsgát megkezdő diákokat azonosító alapján számoljuk.",loading:"Betöltés…",updated:"Frissítve:",error:"A frissítés nem elérhető; automatikusan újrapróbáljuk."}
  };
  function randomId(){
    return root.crypto?.randomUUID?.()||("c-"+Math.random().toString(36).slice(2)+Date.now().toString(36));
  }
  function connectionId(token){
    const key="igiena_exam_presence_"+token;
    try{
      let id=root.localStorage.getItem(key);
      if(!id){id=randomId();root.localStorage.setItem(key,id);}
      return id;
    }catch(e){try{
      let id=root.sessionStorage.getItem(key);
      if(!id){id=randomId();root.sessionStorage.setItem(key,id);}
      return id;
    }catch(e2){return randomId()}}
  }
  async function identityKey(token,student,device){
    const identity=String(student?.matricol||student?.name||"").trim().normalize("NFKC").replace(/\s+/g," ").toLocaleUpperCase();
    if(!identity||!root.crypto?.subtle)return "device-"+device;
    try{
      const data=new TextEncoder().encode(token+"|"+identity);
      const digest=await root.crypto.subtle.digest("SHA-256",data);
      return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
    }catch(e){return "device-"+device}
  }
  function filter(session){
    return "results?module=eq."+MODULE+"&session_id=eq."+encodeURIComponent(session.id)+"&lab_id=eq."+encodeURIComponent(session.lab_id)+"&lab_code=eq."+encodeURIComponent(session.lab_code);
  }
  function student(request,session){
    const device=connectionId(session.id),sent=new Set(),pending=new Map();
    function mark(phase,person){
      if(!["joined","started","finished","disqualified"].includes(phase))return Promise.resolve(false);
      return (async()=>{
        const key=person?await identityKey(session.id,person,device):"";
        const markKey=phase+"|"+key;
        if(sent.has(markKey))return true;
        if(pending.has(markKey))return pending.get(markKey);
        const row={session_id:session.id,name:"__PRESENCE__"+device,grp:"",lab_id:session.lab_id,lab_code:session.lab_code,module:MODULE,module_title:"QR presence",score:0,total:0,pct:0,time_used:0,teacher:session.teacher||"",semester:session.semester||"",specialization:"",study_year:"",answers_text:JSON.stringify({phase,device,identity:key})};
        const task=(async()=>{
          for(let attempt=0;attempt<3;attempt++){
            try{
              const response=await request("results",{method:"POST",prefer:"return=minimal",keepalive:true,body:JSON.stringify(row)});
              if(response.ok){sent.add(markKey);return true;}
            }catch(e){}
            if(attempt<2)await new Promise(r=>setTimeout(r,500*Math.pow(2,attempt)));
          }
          return false;
        })();
        pending.set(markKey,task);
        try{return await task}finally{pending.delete(markKey)}
      })();
    }
    return {joined:()=>mark("joined"),started:s=>mark("started",s),finished:s=>mark("finished",s),disqualified:s=>mark("disqualified",s)};
  }
  function summarize(rows){
    const devices=new Set(),starts=new Set(),finishes=new Set();
    for(const row of rows||[]){
      let e;try{e=JSON.parse(row.answers_text||"{}")}catch(err){continue}
      if(!e.device||!["joined","started","finished","disqualified"].includes(e.phase))continue;
      devices.add(e.device);
      if(e.phase!=="joined"){
        const key=e.identity||"device-"+e.device;starts.add(key);
        if(e.phase==="finished")finishes.add(key);
      }
    }
    return {joined:devices.size,started:starts.size,finished:finishes.size};
  }
  async function read(request,session){
    const rows=[],page=500;
    for(let offset=0;;offset+=page){
      const response=await request(filter(session)+"&select=name,answers_text&order=created_at.asc,name.asc&limit="+page+"&offset="+offset,{cache:"no-store"});
      if(!response.ok)throw Error("HTTP "+response.status);
      const batch=await response.json();
      if(!Array.isArray(batch))throw Error("Invalid presence response");
      rows.push(...batch);
      if(batch.length<page)return summarize(rows);
    }
  }
  function monitor(request,session,container,lang="ro"){
    if(!container||!session?.id)return ()=>{};
    const c=labels[lang]||labels.ro;
    container.innerHTML='<section style="margin-top:14px;background:#fff;border:1px solid #dce5f1;border-radius:13px;padding:12px;color:#213451"><div style="font-size:13px;font-weight:800;margin-bottom:10px">● '+c.title+'</div><div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px">'+["joined","started","finished"].map(k=>'<div style="background:#f0f5ff;border:1px solid #e0e8f7;border-radius:10px;text-align:center;padding:9px 5px"><div data-presence="'+k+'" style="font-size:25px;font-weight:900;color:#3152a9;font-variant-numeric:tabular-nums">—</div><div style="font-size:11px;line-height:1.35;color:#465977">'+c[k]+'</div></div>').join("")+'</div><p style="font-size:11px;line-height:1.45;margin:9px 0 0;color:#62738c">'+c.hint+'</p><div data-presence-status role="status" aria-live="polite" style="font-size:11px;margin-top:5px;color:#52637d">'+c.loading+'</div></section>';
    let stopped=false,busy=false,timer;
    const stop=()=>{stopped=true;clearInterval(timer)};
    async function refresh(){
      if(stopped)return;
      if(!container.isConnected){stop();return;}
      if(busy)return;busy=true;
      try{
        const result=await read(request,session);
        if(stopped||!container.isConnected)return;
        for(const k of ["joined","started","finished"]){
          container.querySelector('[data-presence="'+k+'"]').textContent=String(result[k]);
        }
        container.querySelector("[data-presence-status]").textContent=c.updated+" "+new Date().toLocaleTimeString(lang==="hu"?"hu-HU":"ro-RO",{hour:"2-digit",minute:"2-digit",second:"2-digit"});
      }catch(e){
        if(!stopped&&container.isConnected)container.querySelector("[data-presence-status]").textContent=c.error;
      }finally{busy=false}
    }
    timer=setInterval(refresh,REFRESH);refresh();return stop;
  }
  root.ExamPresence={student,monitor,summarize,read};
})(window);
