/* Coach — Sportcast core (shared by the app and the scheduled GitHub alert job).
   Pure functions only: no app state, no DOM. Loaded in the app with <script src>, in Node via vm. */
/* ---------- WBGT estimate + Sportcast ----------
   Inputs per hour (NWS hourly): air temp, dew point / RH, wind, sky condition text, time + location (for sun angle).
   Method: clear-sky sun (Haurwitz) × cloud factor (Kasten–Czeplak) → black-globe temp from a simple
   globe heat balance (150 mm globe) → natural wet-bulb ≈ Stull psychrometric wet-bulb + radiation term →
   WBGT = 0.7·Tnwb + 0.2·Tg + 0.1·Ta. An estimate in sun at ~2 m, not a measured value. */
function solarElev(date,lat,lon){
  const d=new Date(date), r=Math.PI/180, doy=Math.floor((d-new Date(Date.UTC(d.getUTCFullYear(),0,0)))/864e5);
  const g=2*Math.PI/365*(doy-1+(d.getUTCHours()-12)/24);
  const decl=0.006918-0.399912*Math.cos(g)+0.070257*Math.sin(g)-0.006758*Math.cos(2*g)+0.000907*Math.sin(2*g)-0.002697*Math.cos(3*g)+0.00148*Math.sin(3*g);
  const eqt=229.18*(0.000075+0.001868*Math.cos(g)-0.032077*Math.sin(g)-0.014615*Math.cos(2*g)-0.040849*Math.sin(2*g));
  const tst=d.getUTCHours()*60+d.getUTCMinutes()+eqt+4*lon, ha=(tst/4-180)*r;
  const cz=Math.sin(lat*r)*Math.sin(decl)+Math.cos(lat*r)*Math.cos(decl)*Math.cos(ha);
  return Math.asin(Math.max(-1,Math.min(1,cz)))/r;
}
function skyCover(short){ const s=(short||'').toLowerCase();
  if(/thunder|rain|shower|drizzle|snow|sleet|fog|overcast|^cloudy/.test(s)) return 0.95; if(/mostly cloudy/.test(s)) return 0.8;
  if(/partly/.test(s)) return 0.5; if(/mostly sunny|mostly clear/.test(s)) return 0.25; return 0.05; }
const windMph=w=>{ const n=(String(w||'').match(/\d+/g)||[]).map(Number); return n.length?n.reduce((a,b)=>a+b,0)/n.length:5; };
function wbgtHour(h,lat,lon){
  const Ta=(h.temp-32)*5/9, Td=h.dew!=null?(h.dew-32)*5/9:Ta-8;
  const RH=h.rh!=null?h.rh:Math.min(100,100*Math.exp(17.625*Td/(243.04+Td))/Math.exp(17.625*Ta/(243.04+Ta)));
  const Tw=Ta*Math.atan(0.151977*Math.sqrt(RH+8.313659))+Math.atan(Ta+RH)-Math.atan(RH-1.676331)+0.00391838*RH**1.5*Math.atan(0.023101*RH)-4.686035;
  const el=lat!=null?solarElev(h.time,lat,lon):(h.day?45:-10), sz=Math.sin(Math.max(0,el)*Math.PI/180);
  const S=sz>0?1098*sz*Math.exp(-0.057/sz)*(1-0.75*skyCover(h.short)**3.4):0;   // W/m²
  const v=Math.max(0.5, windMph(h.windRaw||h.wind)*0.447*0.75);                    // m/s at ~2 m
  const dTg=0.285*S/(13.5*v**0.6+6), Tg=Ta+dTg, Tnwb=Tw+0.1*dTg;
  const wb=0.7*Tnwb+0.2*Tg+0.1*Ta;
  return {wbgt:Math.round((wb*9/5+32)*10)/10, sun:Math.round(S), globe:Math.round(Tg*9/5+32)};
}
const WBGT_CAT=[[80,'Low','#34c84a','Normal activity; hydrate as usual.'],[85,'Moderate','#f3cf1a','Take breaks and drink every 15–20 min; watch for heat stress.'],
  [88,'High','#ff8a1f','Shorten hard sessions, rest in shade often, hydrate aggressively.'],[90,'Very high','#ee3b36','Limit intense activity to short bouts; move hard workouts indoors or to early/late hours.'],
  [999,'Extreme','#a970ff','Cancel or move strenuous outdoor activity indoors.']];
const wbgtCat=f=>WBGT_CAT.find(c=>f<c[0]);
function windChill(t,mph){ return t<=50&&mph>3 ? 35.74+0.6215*t-35.75*mph**0.16+0.4275*t*mph**0.16 : t; }
/* Sportcast — every factor is scored separately so you can see what moved the rating.
   heat: °F of WBGT tolerance added · cold: wind chill (°F) where it starts hurting · wind: mph limit
   rain: rain-chance sensitivity · snow/fog: penalty for wintry or foggy wording · ride: extra self-made wind (cycling) · humid: dew-point sensitivity */
const SPORTS=[
  {k:'Running',icon:'🏃',heat:0,cold:15,wind:28,rain:0.6,snow:25,fog:5,humid:1.5,gps:'Run'},
  {k:'Cycling',icon:'🚴',heat:1,cold:30,wind:18,rain:1.1,snow:45,fog:20,humid:1.0,gps:'Bike',ride:15},
  {k:'Walking / hiking',icon:'🥾',heat:3,cold:10,wind:30,rain:0.8,snow:20,fog:5,humid:0.6,gps:'Walk'},
  {k:'Field sports',icon:'⚽',heat:0,cold:25,wind:25,rain:0.8,snow:40,fog:10,humid:1.5},
  {k:'Tennis / pickleball',icon:'🎾',heat:1,cold:45,wind:15,rain:1.3,snow:60,fog:10,humid:1.2},
  {k:'Golf',icon:'⛳',heat:3,cold:42,wind:20,rain:1.0,snow:60,fog:15,humid:0.5},
  {k:'Basketball (outdoor)',icon:'🏀',heat:0,cold:35,wind:20,rain:1.2,snow:60,fog:5,humid:1.4},
  // outdoor pool / open water: water does the cooling, but cold air and wind on wet skin chill fast
  {k:'Swimming (outdoor)',icon:'🏊',heat:6,cold:58,mild:72,chillK:3,wind:18,rain:0.3,snow:80,fog:10,humid:0.3,dark:25}
];
function sportScore(sp,h,wb,ps={heat:0,cold:0}){
  const mph=windMph(h.wind), f=[], add=(name,val,p,note)=>f.push({name,val,p:Math.max(0,Math.round(p)),note});
  // heat stress (WBGT flag)
  const hf=wb.wbgt-sp.heat-ps.heat, hc=hf<80?0:hf<85?1:hf<88?2:hf<90?3:4;
  const hp=hf<78?0:hf<80?(hf-78)*2:hf<85?4+(hf-80)*3:hf<88?19+(hf-85)*7:hf<90?40+(hf-88)*12:Math.min(95,64+(hf-90)*8);
  add('Heat',`WBGT ${Math.round(wb.wbgt)}°${ps.heat?` (≈${Math.round(wb.wbgt-ps.heat)}° for you)`:''}`,hp,hc?wbgtCat(wb.wbgt)[1].toLowerCase()+' heat risk':'');
  // humidity — muggy air slows sweat cooling even below heat-flag levels
  add('Humidity',h.dew!=null?`dew pt ${h.dew}°`:'—',h.dew!=null&&h.temp>60&&h.dew>=62+ps.heat?(h.dew-62-ps.heat)*sp.humid:0,h.dew>=70?'oppressive':h.dew>=65?'muggy':'');
  // cold / wind chill (cycling adds its own riding wind)
  const wc=windChill(h.temp,mph+(sp.ride||0));
  const cold=sp.cold+ps.cold, mild=(sp.mild??45)+ps.cold;
  let cp=wc<mild?(mild-Math.max(wc,cold))*(sp.chillK??0.8):0; if(wc<cold) cp+=wc<cold-30?80:Math.min(60,(cold-wc)*3);
  add('Cold',`${wc<h.temp-2?(sp.ride?'riding chill':'wind chill'):'temp'} ${Math.round(wc)}°`,cp,wc<cold?'too cold':wc<mild?'chilly':'');
  // rain chance
  add('Rain',`${h.pop}% chance`,h.pop>=30?(h.pop-20)*0.6*sp.rain+(/rain|shower|drizzle/i.test(h.short)&&h.pop>=50?8:0):0,h.pop>=60?'likely':h.pop>=30?'possible':'');
  // wind
  add('Wind',`${Math.round(mph)} mph`,mph>sp.wind?(mph-sp.wind)*4:mph>sp.wind-5?(mph-(sp.wind-5))*1.5:0,mph>sp.wind?'too windy':mph>sp.wind-5?'breezy':'');
  // snow / ice and fog from the NWS wording
  const wintry=/snow|sleet|freezing|ice|wintry/i.test(h.short), foggy=/fog|mist/i.test(h.short);
  add('Snow / ice',wintry?'in forecast':'none',wintry?sp.snow:0,wintry?'slick surfaces':'');
  add('Visibility',foggy?'fog':'good',foggy?sp.fog:0,foggy?'low visibility':'');
  add('Daylight',h.day?'daytime':'dark',h.day?0:(sp.dark??12),h.day?'':'after dark');
  const storm=/thunder|t-storm/i.test(h.short);
  add('Lightning',storm?'storms possible':'none',storm?999:0,storm?'get indoors':'');
  let sc=100-f.reduce((a,x)=>a+(x.p>=999?0:x.p),0); if(storm) sc=Math.min(sc,8);
  sc=Math.max(0,Math.min(100,Math.round(sc)));
  const top=[...f].filter(x=>x.p>0).sort((a,b)=>b.p-a.p);
  const lab=sc>=80?['Great','var(--green)']:sc>=60?['Good','var(--green-soft)']:sc>=40?['Fair','var(--yellow)']:sc>=20?['Poor','var(--orange)']:['Avoid','var(--red)'];
  return {sc, lab:lab[0], col:lab[1], f, why:top.length?`${top[0].name.toLowerCase()}: ${top[0].val}`:'ideal conditions'};
}

/* Build the Sportcast for a list of NWS hourly periods. ps = personal heat/cold shifts. */
function computeSportcast(hourly,lat,lon,ps){
  ps=ps||{heat:0,cold:0,parts:[]};
  const hrs=hourly.map(h=>({h, wb:wbgtHour(h,lat,lon)}));
  return { hrs, ps, sports:SPORTS.map(sp=>{ const sc=hrs.map(x=>sportScore(sp,x.h,x.wb,ps));
    // best window: highest-scoring run of consecutive hours (≥ best−10) in the next 24 h
    const top=Math.max(...sc.map(s=>s.sc)); let bi=0,bl=0;
    for(let i=0;i<sc.length;i++){ if(sc[i].sc<top-10) continue; let j=i; while(j+1<sc.length&&sc[j+1].sc>=top-10) j++; if(j-i+1>bl){ bl=j-i+1; bi=i; } i=j; }
    return {sp, now:sc[0], scores:sc, best:{from:hrs[bi].h.time, to:hrs[bi+bl-1].h.time, sc:sc[bi]}}; }) };
}
/* Turn a Sportcast into alert messages. dkeyFn(time)->'YYYY-MM-DD' and hrFn(time)->'3pm' in the user's time zone. */
function alertsFrom(c,cfg,today,dkeyFn,hrFn){
  if(!c) return []; const out=[];
  const idx=c.hrs.map((x,i)=>i).filter(i=>dkeyFn(c.hrs[i].h.time)===today), win=idx.length>=3?idx:c.hrs.map((x,i)=>i).slice(0,12);
  const when=dkeyFn(c.hrs[win[0]].h.time)===today?'today':'tomorrow';
  if(cfg.best){
    const lines=c.sports.filter(s=>cfg.sports.includes(s.sp.k)).map(s=>{
      let bi=-1,bl=0; for(let i=0;i<win.length;i++){ if(s.scores[win[i]].sc<cfg.minScore) continue; let j=i; while(j+1<win.length&&s.scores[win[j+1]].sc>=cfg.minScore) j++; if(j-i+1>bl){ bl=j-i+1; bi=i; } i=j; }
      if(bi<0) return null; const a=win[bi], b=win[bi+bl-1], top=Math.max(...win.slice(bi,bi+bl).map(k=>s.scores[k].sc));
      return `${s.sp.icon} ${s.sp.k.replace(/ \(outdoor\)/,'')}: ${hrFn(c.hrs[a].h.time)}${b!==a?'–'+hrFn(c.hrs[b].h.time):''} (${top})`; }).filter(Boolean);
    if(lines.length) out.push({key:'best', title:`🏅 Sportcast ${when}: good windows`, body:lines.join('\n')});
  }
  const hrs=win.map(i=>c.hrs[i]);
  if(cfg.heat){ const mx=hrs.reduce((a,x)=>x.wb.wbgt>a.wb.wbgt?x:a,hrs[0]); const f=mx.wb.wbgt-c.ps.heat;
    if(f>=85) out.push({key:'heat', title:`🥵 Heat risk ${when}: WBGT ${Math.round(mx.wb.wbgt)}°`, body:`${wbgtCat(f)[1]} heat stress around ${hrFn(mx.h.time)}${c.ps.heat?' for you':''}. ${wbgtCat(f)[3]}`}); }
  if(cfg.storm){ const st=hrs.find(x=>/thunder|t-storm/i.test(x.h.short));
    if(st) out.push({key:'storm', title:`⚡ Storms possible ${when}`, body:`Thunderstorms in the forecast from about ${hrFn(st.h.time)}. Plan indoor training — no outdoor activity when you hear thunder.`}); }
  if(cfg.cold){ const day=hrs.filter(x=>x.h.day); const mn=(day.length?day:hrs).reduce((a,x)=>{ const w=windChill(x.h.temp,windMph(x.h.wind)); return w<a.w?{w,x}:a; },{w:999});
    if(mn.w<=20+c.ps.cold) out.push({key:'cold', title:`🥶 Cold ${when}: wind chill ${Math.round(mn.w)}°`, body:`Coldest around ${hrFn(mn.x.h.time)}. Layer up, cover hands and ears, and warm up indoors first.`}); }
  if(cfg.rain){ const wet=hrs.filter(x=>x.h.pop>=60);
    if(wet.length) out.push({key:'rain', title:`🌧️ Rain likely ${when}`, body:`${wet[0].h.pop}%+ chance from ${hrFn(wet[0].h.time)}${wet.length>1?' to '+hrFn(wet[wet.length-1].h.time):''}. Good day for the gym or treadmill.`}); }
  return out;
}
/* NWS hourly period → the compact hour object Sportcast uses */
function nwsHour(x){ return {time:x.startTime,temp:x.temperature,short:x.shortForecast,day:x.isDaytime,
  pop:x.probabilityOfPrecipitation?.value??0, wind:`${x.windDirection||''} ${x.windSpeed||''}`.trim(), rh:x.relativeHumidity?.value??null,
  dew:x.dewpoint?.value!=null?Math.round(x.dewpoint.value*9/5+32):null}; }
