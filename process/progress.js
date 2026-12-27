// Progress tab. Reads progress.csv next to this page (sample rows for now; this repo is public).
(() => {
const root = document.getElementById('progressview'), main = root.closest('main');
let status = 'loading', table = [], asked = false;
const drawers = {};
const draw = (n) => { const el = root.querySelector('[data-draw="' + n + '"]'); if (el && !root.hidden) drawers[n](el); };
const dash = { colors: ['#6A1B9A', '#1565C0', '#8A5A00', '#2E7D32'], data: () => ({ status, data: table }), draw: (n, fn) => { if (fn) drawers[n] = fn; draw(n); } };
const all = () => Object.keys(drawers).forEach(draw);

const T={calories:2300,protein_g:170,carbs_g:250,fat_g:75};
let wk=null, mo=null;
const rows=()=>{const s=dash.data('daily');return s.status==='ok'?s.data.filter(r=>r.date).sort((a,b)=>a.date<b.date?-1:1):[]};
const num=v=>v===null||v===''||v===undefined?null:+v;
const day=s=>new Date(s+'T00:00:00Z');
const iso=d=>d.toISOString().slice(0,10);
const add=(s,n)=>{const d=day(s);d.setUTCDate(d.getUTCDate()+n);return iso(d)};
const monday=s=>add(s,-((day(s).getUTCDay()+6)%7));
const fmt=(s,o)=>day(s).toLocaleDateString('en-US',{timeZone:'UTC',...o});
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
const h=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e};
dash.draw('status',el=>{const r=rows();el.textContent=r.length?'Data through '+fmt(r.at(-1).date,{month:'long',day:'numeric',year:'numeric'}):'No days yet'});
dash.draw('chart',el=>{
  const r=rows(); if(!r.length){el.textContent='—';return}
  const w=el.clientWidth||320, x=d3.scaleUtc([day(r[0].date),day(r.length>1?r.at(-1).date:add(r[0].date,1))],[5,w-5]);
  const svg=d3.create('svg').attr('viewBox',`0 0 ${w} 420`).attr('height',420).attr('role','img').attr('aria-label','Weight, body fat, calories and protein by day with 7-day averages');
  [['Weight, lb','weight_lb',d3.format('.1f')],['Body fat, %','body_fat_pct',d3.format('.1f')],['Calories','calories',d3.format(',.0f')],['Protein, g','protein_g',d3.format('.0f')]].forEach(([name,k,f],i)=>{
    const top=i*100, p=r.map(q=>({d:q.date,v:num(q[k])})).filter(q=>q.v!==null), g=svg.append('g');
    g.append('text').attr('x',0).attr('y',top+14).text(name).style('font-weight',600);
    if(!p.length)return;
    const avg=p.map(q=>({d:q.d,v:mean(p.filter(z=>z.d<=q.d&&z.d>add(q.d,-7)).map(z=>z.v))}));
    g.append('text').attr('x',w).attr('y',top+14).attr('text-anchor','end').text(f(avg.at(-1).v)+' avg').style('fill','var(--color-fg)').style('font-weight',600);
    const [a,b]=d3.extent(p,q=>q.v), y=d3.scaleLinear([a,b===a?a+1:b],[top+86,top+26]);
    g.selectAll('circle').data(p).join('circle').attr('cx',q=>x(day(q.d))).attr('cy',q=>y(q.v)).attr('r',2.2).style('fill',dash.colors[i]).style('opacity',.35).append('title').text(q=>q.d+': '+f(q.v));
    g.append('path').attr('d',d3.line().x(q=>x(day(q.d))).y(q=>y(q.v))(avg)).style('fill','none').style('stroke',dash.colors[i]).style('stroke-width',3);
    g.append('line').attr('x1',0).attr('x2',w).attr('y1',top+94).attr('y2',top+94).style('stroke','var(--cds-chart-grid)');
  });
  const o={month:'short',day:'numeric'};
  svg.append('text').attr('x',0).attr('y',414).text(fmt(r[0].date,o));
  if(r.length>1)svg.append('text').attr('x',w).attr('y',414).attr('text-anchor','end').text(fmt(r.at(-1).date,o));
  el.replaceChildren(svg.node());
});
dash.draw('week',el=>{
  const r=rows(); if(!r.length){el.textContent='—';return}
  const first=monday(r[0].date), last=monday(r.at(-1).date); if(!wk||wk>last||wk<first)wk=last;
  const q=r.filter(z=>monday(z.date)===wk), o={month:'short',day:'numeric'}, out=[h('p','mut',fmt(wk,o)+' – '+fmt(add(wk,6),o)+', daily averages, '+q.length+' of 7 days in')];
  [['Calories','calories',''],['Protein','protein_g',' g'],['Carbs','carbs_g',' g'],['Fat','fat_g',' g']].forEach(([n,k,u])=>{
    const v=mean(q.map(z=>num(z[k])).filter(z=>z!==null)), line=h('div','r'), bar=h('div','bar'), fill=h('i');
    line.append(h('b',null,n),h('span',null,(v===null?'—':Math.round(v).toLocaleString()+u)+' of '+T[k].toLocaleString()+u));
    fill.style.width=Math.min(100,(v||0)/T[k]*100)+'%'; fill.style.background=v!==null&&Math.abs(v/T[k]-1)>.05?'var(--color-warn)':'var(--color-ok)';
    bar.append(fill); out.push(line,bar);
  });
  const planned=q.filter(z=>z.planned), line=h('div','r');
  line.append(h('b',null,planned.filter(z=>z.done).length+' of '+planned.length+' planned workouts'),h('span',null,q.filter(z=>num(z.protein_g)>=T.protein_g).length+' of '+q.length+' days hit protein'));
  out.push(line); el.replaceChildren(...out);
  const p=document.getElementById('wp'),n=document.getElementById('wn');
  if(p){p.disabled=wk<=first;p.onclick=()=>{wk=add(wk,-7);dash.draw('week')}}
  if(n){n.disabled=wk>=last;n.onclick=()=>{wk=add(wk,7);dash.draw('week')}}
});
dash.draw('month',el=>{
  const r=rows(); if(!r.length){el.textContent='—';return}
  const first=r[0].date.slice(0,7), last=r.at(-1).date.slice(0,7); if(!mo||mo>last||mo<first)mo=last;
  const by=new Map(r.map(z=>[z.date,z])), start=mo+'-01', g=h('div','cal');
  ['M','T','W','T','F','S','S'].forEach(d=>g.append(h('div','h',d)));
  for(let i=0;i<(day(start).getUTCDay()+6)%7;i++)g.append(h('div','e'));
  for(let d=start;d.slice(0,7)===mo;d=add(d,1)){
    const z=by.get(d), c=h('div',z&&num(z.protein_g)!==null?(num(z.protein_g)>=T.protein_g?'hit':'miss'):'');
    c.append(h('span',null,+d.slice(8)));
    if(z&&(z.planned||z.done))c.append(h('b',null,z.done?z.done:'✕'));
    g.append(c);
  }
  el.replaceChildren(h('p',null,fmt(start,{month:'long',year:'numeric'})),g);
  const step=n=>{const d=day(start);d.setUTCMonth(d.getUTCMonth()+n);mo=iso(d).slice(0,7);dash.draw('month')};
  const p=document.getElementById('mp'),n=document.getElementById('mn');
  if(p){p.disabled=mo<=first;p.onclick=()=>step(-1)}
  if(n){n.disabled=mo>=last;n.onclick=()=>step(1)}
});

async function fetchRows() {
  if (asked) return; asked = true;
  try {
    const r = await fetch('progress.csv', { cache: 'no-store' }); if (!r.ok) throw new Error(r.status);
    const [head, ...lines] = (await r.text()).trim().split(/\r?\n/).map((l) => l.split(','));
    table = lines.map((l) => Object.fromEntries(head.map((k, i) => [k, l[i] || '']))); status = 'ok'; all();
  } catch (e) { asked = false; root.querySelector('[data-draw="status"]').textContent = 'Couldn\u2019t load the numbers. Reload to try again.'; }
}
function show() {
  const on = location.hash === '#progress';
  root.hidden = !on; main.classList.toggle('show-progress', on);
  for (const a of main.querySelectorAll('.tabs a')) { if ((a.hash === '#progress') === on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  if (on) { fetchRows(); all(); }
}
addEventListener('hashchange', show);
addEventListener('resize', all);
show();
})();
