// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {createContext,runInContext} from 'node:vm';
import {parse} from 'acorn';
import {JSDOM} from 'jsdom';
import { deskSource, deskHtml } from './helpers/desk-source.js';
import { legacyScheduleDefs, LEGACY_SCHEDULE_KEYS } from '../scripts/schedule-archive/legacy-schedule-defs.mjs';
const html=deskHtml();
// The Desk's JS incl. its js/desk-*.js modules, in load order (tests/helpers/desk-source.js).
const source=deskSource();
const ast=parse(source,{ecmaVersion:'latest'});
function fn(name){const n=ast.body.find(n=>n.type==='FunctionDeclaration'&&n.id.name===name);return source.slice(n.start,n.end);}
function load(names,globals={}){
 const s=createContext({R:'review',OFF:'off',EX:'exam',PO:'post',NC:'noclass',cYear:'SY26-27',cP:'B',MN:['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],...globals});
 const win=s.window;s.window=s;
 for(const path of ['js/ced2026-crosswalk.js','js/ced2026-labels.js'])runInContext(readFileSync(path,'utf8'),s);
 if(win)s.window=win;
 runInContext([...new Set(['d','groupTopics','groupLabel',...names])].map(fn).join('\n'),s);
 return s;
}
function generated(){
 const s=load(['dateFromArr','buildOffSet','enumWeekdays','injectPcPosterEvents','generateSchedule']);
 for(const name of ['SY2627_PACING_B','SY2627_PACING_E','VIDEO_MINUTES','RESOURCES','SCHEDULE_DEFS']){
  const n=ast.body.filter(n=>n.type==='VariableDeclaration').flatMap(n=>n.declarations).find(n=>n.id.name===name).init;
  runInContext('var '+name+'='+source.slice(n.start,n.end),s);
 }
 runInContext('var def=SCHEDULE_DEFS["SY26-27"];var S=generateSchedule(def)',s);
 return s;
}
const actual=generated(),S=actual.S;
// The SUMMER26 / SY25-26 calendars left the Desk on 2026-11-24 (teacher: developer reference only).
// They are read from scripts/schedule-archive/, built with the Desk's own d() and day sentinels.
const legacyDefs=legacyScheduleDefs({d:actual.d,R:actual.R,OFF:actual.OFF,EX:actual.EX,PO:actual.PO,NC:actual.NC});
const iso=r=>r[0]+'-'+String(r[1]+1).padStart(2,'0')+'-'+String(r[2]).padStart(2,'0');
// Sim output (never typed from memory). 2026-09-18: B Break Day (AP Classroom down) shifted B one meeting later,
// so the first Work Day moved Oct 13 -> Oct 16 and the Oct 19 one disappeared (10 Work Days now).
// 2026-10-07: the Unit 1 Poster takes two meeting days (POSTER_DAYS in injectPcPosterEvents); B's Dec 11 Work Day
// disappeared and Nov 13 now precedes 1.10 (9 Work Days now).
// 2026-10-10: only Unit 1 keeps a poster (POSTER_UNITS, POSTER_BONUS_SPEC.md section 4); B gains Dec 11 and Feb 23,
// loses Feb 12 (now its U4 PC Day 1), and the last Work Day moves Mar 19 -> Mar 12 (10 Work Days now).
// 2026-11-06: B's three Unit 2 claim-poster days (posterDays Tue 11/10, Thu 11/12, Fri 11/13, U2_CLAIM_POSTER_SPEC.md B1)
// place nothing and shrink B's lead by three: Nov 13 is poster day 3, and Dec 11 + Dec 18 are lessons again (7 Work Days now).
// 2026-11-13: B's fourth poster day, Mon 11/16 (teacher: "Monday for B, students will finish the poster") shrinks the lead
// by one more: Jan 8 is a lesson again (6 Work Days now).
// 2026-11-17: B's fifth poster day, Tue 11/17 (teacher: "we're not doing the lesson today, just finishing up the poster
// instead. 2.10 starts on Thursday") shrinks it once more: Jan 22 is a lesson again (5 Work Days now).
const fixture=[['2026-10-16','2.1'],['2027-02-05','7.7'],['2027-02-23','2.4'],['2027-03-01','2.6'],['2027-03-12','review']];
const breakDay={t:'B-Break',n:'Break Day',u:0,kind:'break',due:'',as:''};
const work=S.find(r=>r[3]?.kind==='work')[3];
describe('B Work Day generator',()=>{
 it('reproduces all five dates and the next queued lesson, including Review 1',()=>{
  expect(S.flatMap((r,i)=>r[3]?.kind==='work'?[[iso(r),S.slice(i+1).find(n=>typeof n[3]==='object')[3].t]]:[])).toEqual(fixture);
  expect(S.find(r=>iso(r)==='2027-03-16')[3].n).toBe(actual.def.pacing.B.at(-1).n);
  expect(work).toEqual({t:'B-Work',n:'Work Day',u:0,kind:'work',due:'',as:''});
 });
 it('counts no pacing item on work days, never displaces events, and respects the weekly limit',()=>{
  // The lead is measured against the E column of a run WITHOUT E's own section-only adjustments (breaks,
  // poster days, the video-count cap), exactly as generateSchedule's without('E') builds it: B's Work Days are
  // generated from that reference (nothing E-only ever moves B), so E's catch-up pairs can briefly narrow the real gap.
  const periodsNoE={};for(const pid in actual.def.periods){periodsNoE[pid]={...actual.def.periods[pid]};if(pid==='E'){delete periodsNoE[pid].breakDays;delete periodsNoE[pid].posterDays;delete periodsNoE[pid].maxVideosPerDay;delete periodsNoE[pid].maxVideosFrom;}}
  const refE=actual.generateSchedule({...actual.def,periods:periodsNoE});
  let b=0,e=0;const weeks=new Set();
  const placed=[];
  for(const [i,r] of S.entries()){
   const cell=r[3];
   if(cell?.kind==='work'){
    expect(b-e).toBeGreaterThanOrEqual(2);
    expect(actual.def.pacing.B[b].kind).toBeUndefined();
    expect(iso(r)>='2026-10-16').toBe(true);
    const monday=new Date(r[0],r[1],r[2]);monday.setDate(monday.getDate()-monday.getDay()+1);
    expect(weeks.has(+monday)).toBe(false);weeks.add(+monday);
   }else if(cell?.kind==='break'){expect(cell).toEqual(breakDay);}
   else if(cell?.sectionOnly){expect(cell.kind).toBe('poster');}   // a posterDays tile is not a pacing item
   else if(typeof cell==='object'){placed.push(cell.t);b++;}
   const ec=refE[i][4];if(typeof ec==='object')e+=(ec.group||[ec]).length;
  }
  expect(placed).toEqual(actual.def.pacing.B.map(c=>c.t));
  expect(b).toBe(actual.def.pacing.B.length);
 });
 it.each(['orientation','poster','pc','baseline'])('does not insert work before %s even with a large lead',kind=>{
  const pacing={B:[{t:'1.1',u:1},{t:'1.2',u:1},{t:'event',kind,u:1}],E:[]};
  const def={...actual.def,range:{start:[2026,8,14],end:[2026,8,18]},daysOff:[],pacing};
  expect(actual.generateSchedule(def).filter(r=>r[3]?.kind==='work')).toHaveLength(0);
 });
 it('the archived legacy definitions and their calendars have no Work Days; the Desk ships only SY26-27',()=>{
  expect(Object.keys(actual.SCHEDULE_DEFS)).toEqual(['SY26-27']);
  for(const key of LEGACY_SCHEDULE_KEYS){
   const def=legacyDefs[key];expect(def.periods.B.workDayFrom).toBeUndefined();
   if(def._legacyS){expect(def._legacyS.some(r=>r[3]?.kind==='work')).toBe(false);continue;}
   const legacy=actual.generateSchedule(def);
   expect(legacy.some(r=>r[3]?.kind==='work')).toBe(false);
   expect(legacy.filter(r=>typeof r[3]==='object').map(r=>r[3].t)).toEqual(def.pacing.B.map(c=>c.t));
  }
 });
 it('emits corrected unit ends, review ends and additive JSON workDays with no lesson entry',()=>{
  // E 03-15: the 3-video pair cap un-pairs 2.4+2.5 (2026-11-06). B 12-01: the three Unit 2 poster days move B's U2 PC (2026-11-06).
  // E 12-09 / 02-01 / 03-08 / 03-24: E's three Unit 2 poster days (Mon 11/16, Wed 11/18, Fri 11/20) after the Fri 11/13 E free day (teacher 2026-11-14),
  // then the Wed 11/25 E break day (half day assembly & pep rally) shifts every E item after it one meeting later.
  // B 12-03: B's fourth Unit 2 poster day (Mon 11/16, teacher 2026-11-13); the Jan 8 Work Day absorbs it, so B's U3 PC holds.
  // B 12-04 + 01-21: B's fifth poster day (Tue 11/17, teacher 2026-11-17) moves B's U2 PC and its U3 PC one meeting later;
  // the Jan 22 Work Day (after the U3 PC) absorbs it.
  const ends={B:['2026-10-15','2026-12-04','2027-01-21','2027-02-22','2027-03-09'],E:['2026-10-19','2026-12-09','2027-02-01','2027-03-08','2027-03-24']};
  for(const path of ['data/lesson-schedule.json','roster-server/data/lesson-schedule.json']){
   const json=JSON.parse(readFileSync(path,'utf8'));
   expect(json.schemaVersion).toBe(2);expect(json.calendar.workDays).toEqual({B:fixture.map(r=>r[0]),E:[]});
   expect(json.calendar.breakDays).toEqual({B:['2026-09-18'],E:['2026-10-21','2026-11-13','2026-11-25']});expect(json.lessons['B-Break']).toBeUndefined();
   expect(json.progressChecks[1].mcqPartA).toEqual({B:'2026-09-21',E:'2026-09-21'});
   expect(json.lessons['B-Work']).toBeUndefined();expect(json.dayGroups.B).toEqual([]);
   expect(json.dayGroups.E).toEqual(S.filter(r=>r[4]?.group).map(r=>r[4].group.map(m=>m.t)));
   for(const [p,col] of [['B',3],['E',4]]){
    expect(S.filter(r=>r[col]?.kind==='pc'&&r[col].admin===2).map(iso)).toEqual(ends[p]);
    expect(Object.values(json.progressChecks).map(pc=>pc.adminDay2[p])).toEqual(ends[p]);
    expect(S.filter(r=>r[col]?.t==='review').map(iso).at(-1)).toBe(p==='B'?'2027-03-16':'2027-04-02');
   }
  }
 });
});
const consumerNames=['localLessonState','donowCellState','donowLessonCovers','_isLessonComplete','calNextUpTopic','_orderedPeriodTopics','_workDayNextLesson','_showWorkDayPanel','_showBreakDayPanel','showResourcePanel','_computePace','rProg','cls','htm','cellAria','sTip','_resourcePanelEsc','updateLegend','renderDoNow'];
function page(){
 const dom=new JSDOM('<div id="pb"></div><div id="pl"></div><div id="legend-bar"></div><div id="resource-header"></div><div id="resource-body"></div><div id="resource-overlay" style="display:none"></div><div id="tip"></div><div id="donow-card"><div class="donow-body"><div id="donow-msg"></div></div></div>',{url:'https://desk.example/'});
 const s=load(consumerNames,{S,window:dom.window,document:dom.window.document,_lastResourcePanel:null,_todayLessonInf:work,_donowData:null,
  SCHEDULE_DEFS:actual.SCHEDULE_DEFS,tdy:()=>new Date(2026,9,13),getStudentEmail:()=>'',getStudentMarks:()=>({}),getRegistryEntry:()=>({urls:{worksheet:'sheet',blooket:'cards'}}),tip:dom.window.document.getElementById('tip'),DN:['Sun','Mon','Tue','Wed','Thu','Fri','Sat']});
 return {dom,s};
}
describe('real Work Day Desk consumers',()=>{
 it('renders the tile, aria, tooltip and SY26-27-only legend',()=>{
  const {dom,s}=page();try{
   expect(s.cls(work)).toBe('cell-work');expect(s.htm(work,'Oct 13')).toContain('Work Day');
   const copy='Work Day — catch up on follow-alongs, flashcards, quiz retakes, and exit tickets (bonus)';
   expect(s.cellAria(work,'Oct 13')).toContain(copy);s.sTip({},new Date(2026,9,13),work,'Oct 13');expect(s.tip.textContent).toContain(copy);
   expect(html).toMatch(/\.cell-work\s*\{[^}]*dotted/);
   for(const key of ['SY26-27',...LEGACY_SCHEDULE_KEYS]){s.updateLegend(actual.SCHEDULE_DEFS[key]||legacyDefs[key]);expect(dom.window.document.getElementById('legend-bar').textContent.includes('Work Day')).toBe(key==='SY26-27');}
  }finally{dom.window.close();}
 });
 it('skips the gate, never greys even with stray local/server marks, and excludes pace/progress',()=>{
  const {dom,s}=page();try{
   const marks={'B-Work|worksheet':{ts:1}};s._donowData={lessons:[{lesson:'B-Work',lessonState:'done'}]};
   expect(s._isLessonComplete('B-Work',marks)).toBe(true);expect(s.localLessonState('B-Work',marks)).toBe('');expect(s.donowCellState('B-Work')).toBe('');
   expect(s.calNextUpTopic(['B-Work','1.1'],marks)).toBe('1.1');
   const topics=s._orderedPeriodTopics();const noWork=S.filter(r=>r[3]?.kind!=='work');
   const pace=s._computePace(topics,{},S,+new Date(2027,3,1),'B');expect(pace.total).toBe(66);expect(pace.expected).toBe(66);
   expect(pace).toEqual(s._computePace(topics,{},noWork,+new Date(2027,3,1),'B'));
   s.rProg();const before=dom.window.document.getElementById('pb').innerHTML;s.S=noWork;s.rProg();expect(dom.window.document.getElementById('pb').innerHTML).toBe(before);
  }finally{dom.window.close();}
 });
 it('opens catch-up resources and routes Finish to the earliest incomplete lesson',()=>{
  const {dom,s}=page();try{
   s.getStudentMarks=()=>({'1.1|worksheet':{ts:1},'1.1|blooket':{ts:1}});
   s.showResourcePanel(work,'Oct 13');const d=dom.window.document;
   expect(d.getElementById('resource-overlay').style.display).toBe('block');expect(d.getElementById('resource-body').textContent).toContain('Exit tickets are bonus (+5)');
   const next=s._workDayNextLesson();expect(next.inf.t).toBe('1.2');expect(d.querySelector('#resource-body button').textContent).toBe('Finish: '+s.cedLabel('1.2').text);
   let opened;s.showResourcePanel=(inf)=>{opened=inf.t;};d.querySelector('#resource-body button').click();expect(opened).toBe('1.2');
  }finally{dom.window.close();}
 });
 it('renders Work Day Do Now copy from the earliest-gap walk without a due chip',async()=>{
  const {dom,s}=page();try{
   dom.window.rosterClient={current:()=>({}),token:()=> 'fixture'};dom.window.ROSTER_SERVICE_URL='https://roster.example';
   s.fetch=async()=>({json:async()=>({ok:true,nextTask:{lesson:'1.5',unit:1}})});
   await s.renderDoNow();const msg=dom.window.document.getElementById('donow-msg').textContent;
   expect(msg).toContain('Work Day — nothing new today.');expect(msg).toContain('Finish: '+s.cedLabel('1.1').text);expect(msg).toContain('Exit tickets are bonus (+5)');expect(dom.window.document.querySelector('#donow-today-topics')).toBeNull();
  }finally{dom.window.close();}
 });
});

describe('B Break Day (section-only, 2026-09-18)',()=>{
 it('places nothing, consumes nothing, and moves the MCQ to the next meeting',()=>{
  const rows=S.filter(r=>iso(r)>='2026-09-17'&&iso(r)<='2026-09-22').map(r=>[iso(r),r[3]?.t??r[3]]);
  expect(rows).toEqual([['2026-09-17','1.6'],['2026-09-18','B-Break'],['2026-09-21','U1-PCA'],['2026-09-22','1.7']]);
  expect(S.find(r=>iso(r)==='2026-09-18')[4].t).toBe('1.6'); // E unaffected that day
 });
 it('leaves the OTHER section byte-identical to a run with no break at all',()=>{
  // A section keeps its breaks AND its own pacing adjustments (E's 3-video pair cap, 2026-11-06) only when it is
  // the kept section: the other section's column comes from a run without them, as generateSchedule's without() does.
  const only=keep=>{const periods={};for(const pid in actual.def.periods){periods[pid]={...actual.def.periods[pid]};if(pid!==keep){delete periods[pid].breakDays;delete periods[pid].posterDays;delete periods[pid].maxVideosPerDay;delete periods[pid].maxVideosFrom;}}return actual.generateSchedule({...actual.def,periods});};
  const noBreak=only(null),onlyB=only('B'),onlyE=only('E');
  expect(noBreak.some(r=>r[3]?.kind==='break'||r[4]?.kind==='break')).toBe(false);
  expect(onlyB.map(r=>[iso(r),r[4]])).toEqual(noBreak.map(r=>[iso(r),r[4]]));   // B break: E every cell, every day
  expect(onlyE.map(r=>[iso(r),r[3]])).toEqual(noBreak.map(r=>[iso(r),r[3]]));   // E break: B every cell, every day
  // With BOTH breaks (the live definition), each column equals its own single-break run.
  expect(S.map(r=>[iso(r),r[3]])).toEqual(onlyB.map(r=>[iso(r),r[3]]));
  expect(S.map(r=>[iso(r),r[4]])).toEqual(onlyE.map(r=>[iso(r),r[4]]));
  const topics=(rows,col)=>rows.filter(r=>typeof r[col]==='object'&&r[col].kind!=='work'&&r[col].kind!=='break'&&!r[col].sectionOnly).flatMap(r=>(r[col].group||[r[col]]).map(m=>m.t));
  expect(topics(S,3)).toEqual(topics(noBreak,3));                                // B: same pacing, later dates
  expect(topics(S,4)).toEqual(topics(noBreak,4));                                // E: same pacing, later dates
  expect(S.find(r=>iso(r)==='2026-09-21')[3].t).toBe(noBreak.find(r=>iso(r)==='2026-09-18')[3].t);
  expect(S.find(r=>iso(r)==='2026-10-21')[4]).toMatchObject({t:'E-Break',kind:'break'});   // SAT Day
 });
 it('renders as a Break Day tile that is not a lesson and opens a plain panel',()=>{
  const {dom,s}=page();try{
   expect(s.cls(breakDay)).toBe('cell-break');expect(s.htm(breakDay,'Sep 18')).toContain('Break Day');
   expect(s.cellAria(breakDay,'Sep 18')).toContain('Break Day');s.sTip({},new Date(2026,8,18),breakDay,'Sep 18');expect(s.tip.textContent).toContain('Break Day');
   expect(s.localLessonState('B-Break',{})).toBe('');expect(s._isLessonComplete('B-Break',{})).toBe(true);expect(s.donowCellState('B-Break')).toBe('');
   s.showResourcePanel(breakDay,'Sep 18');
   expect(dom.window.document.getElementById('resource-header').textContent).toContain('Break Day');
   expect(dom.window.document.getElementById('resource-overlay').style.display).toBe('block');
   s.updateLegend(actual.SCHEDULE_DEFS['SY26-27']);expect(dom.window.document.getElementById('legend-bar').textContent).toContain('Break Day');
  }finally{dom.window.close();}
 });
});

describe('B Unit 2 poster days (section-only posterDays, U2_CLAIM_POSTER_SPEC.md B1)',()=>{
 const withPeriods=(B,E)=>actual.generateSchedule({...actual.def,periods:{B,E}});
 const {posterDays:livePosterDays,...bNoPoster}=actual.def.periods.B;
 const noPoster=withPeriods(bNoPoster,actual.def.periods.E);   // the live definition without B's posterDays
 // Each cell carries its own period's count: B has five poster days, E three.
 const posterCell=(t,n,admin,days)=>({t,n,u:2,kind:'poster',admin,days,sectionOnly:true,due:'',as:''});
 it('the live definition gives B five Unit 2 poster days (Tue 11/10, Thu 11/12, Fri 11/13, Mon 11/16, Tue 11/17) and E three (Mon 11/16, Wed 11/18, Fri 11/20)',()=>{
  expect(livePosterDays).toEqual({2:[[2026,10,10],[2026,10,12],[2026,10,13],[2026,10,16],[2026,10,17]]});   // Mon 11/16: teacher 2026-11-13; Tue 11/17: teacher 2026-11-17
  expect(actual.def.periods.E.posterDays).toEqual({2:[[2026,10,16],[2026,10,18],[2026,10,20]]});   // teacher 2026-11-14 (Fri 11/13: E free day)
 });
 it('places B five poster cells and E three, in JSON key order',()=>{
  const cells=S.filter(r=>r[3]?.sectionOnly).map(r=>[iso(r),r[3]]);
  expect(cells).toEqual([
   ['2026-11-10',posterCell('U2-Poster','Unit 2 Poster',1,5)],
   ['2026-11-12',posterCell('U2-Poster2','Unit 2 Poster (Day 2)',2,5)],
   ['2026-11-13',posterCell('U2-Poster3','Unit 2 Poster (Day 3)',3,5)],
   ['2026-11-16',posterCell('U2-Poster4','Unit 2 Poster (Day 4)',4,5)],
   ['2026-11-17',posterCell('U2-Poster5','Unit 2 Poster (Day 5)',5,5)]]);
  for(const [,cell] of cells)expect(Object.keys(cell)).toEqual(['t','n','u','kind','admin','days','sectionOnly','due','as']);
  expect(S.filter(r=>r[4]?.sectionOnly).map(r=>[iso(r),r[4]])).toEqual([
   ['2026-11-16',posterCell('U2-Poster','Unit 2 Poster',1,3)],
   ['2026-11-18',posterCell('U2-Poster2','Unit 2 Poster (Day 2)',2,3)],
   ['2026-11-20',posterCell('U2-Poster3','Unit 2 Poster (Day 3)',3,3)]]);
  expect(S.find(r=>iso(r)==='2026-11-13')[3].kind).toBe('poster');   // poster day 3, not a Work Day
 });
 it('consumes no pacing item: the lesson due on 11/10 is the next lesson after the poster days',()=>{
  const bCell=(rows,date)=>rows.find(r=>iso(r)===date)[3];
  expect(bCell(noPoster,'2026-11-10').t).toBe('4.10');
  expect(bCell(S,'2026-11-19').t).toBe('4.10');   // 2.10 starts Thu 11/19 (teacher 2026-11-17)
  const beforePoster=rows=>rows.filter(r=>iso(r)<'2026-11-10').map(r=>[iso(r),r[3]]);
  expect(beforePoster(S)).toEqual(beforePoster(noPoster));
  // Five B Work Days (Nov 13, Dec 11, Dec 18, Jan 8, Jan 22) absorb the five poster days; from Jan 25 on B is back on its old dates.
  const fromJan25=rows=>rows.filter(r=>iso(r)>='2027-01-25').map(r=>[iso(r),r[3]]);
  expect(fromJan25(S)).toEqual(fromJan25(noPoster));
  expect(S.filter(r=>iso(r)>='2026-11-10'&&iso(r)<'2027-01-25'&&r[3]?.kind==='work')).toEqual([]);
  expect(noPoster.filter(r=>r[3]?.kind==='work').map(iso)).toEqual(['2026-10-16','2026-11-13','2026-12-11','2026-12-18','2027-01-08','2027-01-22','2027-02-05','2027-02-23','2027-03-01','2027-03-12']);
 });
 it('leaves the E column deep-equal with and without B posterDays',()=>{
  expect(S.map(r=>[iso(r),r[4]])).toEqual(noPoster.map(r=>[iso(r),r[4]]));
 });
 it('without() and the reference run strip posterDays: E poster days never move B',()=>{
  const ePoster={...actual.def.periods.E,posterDays:{2:[[2026,10,9],[2026,10,16]]}};   // two E meeting days (Mon 11/09, Mon 11/16; Fri 11/13 is an E free day)
  // Both sections have section-only days (B breakDays, E breakDays + posterDays): B comes from without('E').
  const both=withPeriods(bNoPoster,ePoster);
  expect(both.map(r=>[iso(r),r[3]])).toEqual(noPoster.map(r=>[iso(r),r[3]]));
  expect(both.filter(r=>r[4]?.sectionOnly).map(r=>[iso(r),r[4].t])).toEqual([['2026-11-09','U2-Poster'],['2026-11-16','U2-Poster2']]);
  // Only E has section-only days: B comes from the reference run.
  const {breakDays:_breaks,...bPlain}=bNoPoster;
  const eOnly=withPeriods(bPlain,ePoster),eBreaksOnly=withPeriods(bPlain,actual.def.periods.E);
  expect(eOnly.map(r=>[iso(r),r[3]])).toEqual(eBreaksOnly.map(r=>[iso(r),r[3]]));
 });
});
