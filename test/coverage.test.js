'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const Oodles=require('../core');

async function openCoverage({dualRoles=false}={}) {
  const html=await fs.readFile(path.join(__dirname,'../index.html'),'utf8');
  const scripts=await Promise.all(['core.js','app.js'].map(file=>fs.readFile(path.join(__dirname,'..',file),'utf8')));
  const window=new JSDOM(html,{url:'https://ui.example.test/',runScripts:'outside-only'}).window;
  window.AbortController=AbortController;
  window.OODLES_CONFIG={serverUrl:'https://api.example.test'};
  window.sessionStorage.setItem('oodles-access-token:https://api.example.test','synthetic-token');
  const employees=[
    {id:'E001',name:'First Chef',tags:['Chef'],color:'#f0cfea',active:true},
    {id:'E002',name:'Second Chef',tags:['Chef'],color:'#d8efc8',active:true},
    {id:'E003',name:'Overlapping Chef',tags:['Chef'],color:'#ffdfbb',active:true},
    {id:'E004',name:'Front Employee',tags:['Front of the House'],color:'#c9e5f9',active:true},
    {id:'E005',name:'Trainee Chef',tags:['Chef','Trainee'],color:'#fff1ac',active:true},
    {id:'E006',name:'Without Tags',tags:[],color:'#dbd5f6',active:true}
  ];
  if (dualRoles) employees.push(
    {id:'E007',name:'Chef and Front',tags:['Chef','Front of the House','Shift lead'],color:'#f8cdd0',active:true},
    {id:'E008',name:'Combined Tag',tags:['Chef + Front of the House'],color:'#bfe8e0',active:true},
    {id:'E009',name:'Trainee Role',tags:['Trainee Chef'],color:'#f0cfea',active:true}
  );
  const week=Object.fromEntries(employees.map(employee=>[employee.id,Array.from({length:7},()=>({start:'',end:''}))]));
  week.E001[0]={start:'11:00',end:'17:00'};week.E002[0]={start:'17:00',end:'23:00'};
  week.E004[0]={start:'11:00',end:'CLOSE'};
  week.E001[4]={start:'17:00',end:'23:00'};week.E002[4]={start:'23:00',end:'CLOSE'};
  week.E003[4]={start:'00:00',end:'02:00'};
  week.E005[6]={start:'11:00',end:'CLOSE'};week.E006[2]={start:'11:00',end:'CLOSE'};
  if (dualRoles) {
    week.E007[0]={start:'12:00',end:'CLOSE'};
    week.E008[0]={start:'17:00',end:'CLOSE'};
    week.E009[0]={start:'19:00',end:'CLOSE'};
  }
  const data={schemaVersion:1,savedAt:null,employees,weeks:{'2026-12-21':week},
    businessHours:Oodles.defaultBusinessHours(),settings:{week:'2026-12-21',month:'2026-12',half:'2'}};
  const writes=[];
  window.fetch=async (address,options={})=>{
    assert.ok(address.startsWith('https://api.example.test/oodles/api/'));
    if (['PUT','PATCH'].includes(options.method)) {
      writes.push(JSON.parse(options.body));return {ok:true,status:200,json:async()=>({revision:String(writes.length+1),savedAt:new Date().toISOString()})};
    }
    return {ok:true,status:200,json:async()=>({data,revision:'1',storageModel:'relational'})};
  };
  window.eval(scripts.join('\n'));
  const deadline=Date.now()+4000;
  while(window.document.getElementById('app-main').hidden && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(window.document.getElementById('app-main').hidden,false);
  const day=date=>window.document.querySelector(`.coverage-day[data-date="${date}"]`);
  const role=(date,name)=>[...day(date).querySelectorAll('.coverage-role-track')].find(track=>track.dataset.role===name);
  const edit=(node,value)=>{node.value=value;node.dispatchEvent(new window.Event('change',{bubbles:true}));};
  const shift=(id,day,part)=>window.document.querySelector(`tr[data-employee-id="${id}"] select[data-day="${day}"][data-part="${part}"]`);
  return {window,day,role,edit,shift,writes,data};
}

test('horizontal role coverage reuses one line for back-to-back shifts and adds lines only for overlaps',async()=>{
  const {window,day,role,edit,shift}=await openCoverage();
  try {
    const monday='2026-12-21';
    let chef=role(monday,'Chef');
    assert.equal(chef.querySelectorAll('.coverage-lane').length,1);
    const segments=[...chef.querySelectorAll('.coverage-bar')];
    assert.deepEqual(segments.map(bar=>bar.dataset.employeeId),['E001','E002']);
    assert.equal(segments[0].parentElement,segments[1].parentElement,'11–17 and 17–23 must share one line.');
    const firstEnd=Number.parseFloat(segments[0].style.left)+Number.parseFloat(segments[0].style.width);
    assert.ok(Math.abs(firstEnd-Number.parseFloat(segments[1].style.left))<1e-8,'The horizontal segments must meet at the handoff.');
    assert.equal(role(monday,'Front of the House').querySelectorAll('.coverage-lane').length,1,'Different roles have their own lines.');
    assert.match(day(monday).textContent,/3 scheduled · peak 2/);
    edit(shift('E003',0,'start'),'16:00');
    assert.equal(role(monday,'Chef').querySelectorAll('.coverage-bar').length,2,'An incomplete shift is not coverage.');
    edit(shift('E003',0,'end'),'19:00');
    chef=role(monday,'Chef');
    assert.equal(chef.querySelectorAll('.coverage-lane').length,2);
    const first=chef.querySelector('[data-employee-id="E001"]'),second=chef.querySelector('[data-employee-id="E002"]'),overlap=chef.querySelector('[data-employee-id="E003"]');
    assert.equal(first.parentElement,second.parentElement);
    assert.notEqual(first.parentElement,overlap.parentElement);
    overlap.click();assert.match(window.document.getElementById('coverage-detail').textContent,/Overlapping Chef · Chef · 4 TO 7/);
    edit(shift('E003',0,'start'),'');
    assert.equal(role(monday,'Chef').querySelectorAll('.coverage-lane').length,1,'Clearing the overlap immediately removes the extra line.');
    edit(shift('E002',0,'start'),'18:00');
    assert.equal(role(monday,'Chef').querySelectorAll('.coverage-lane').length,1,'Separate shifts with a real gap can still reuse a line.');
    const separated=[...role(monday,'Chef').querySelectorAll('.coverage-bar')];
    assert.ok(Number.parseFloat(separated[0].style.left)+Number.parseFloat(separated[0].style.width)<Number.parseFloat(separated[1].style.left),'A real gap stays blank between segments.');
    edit(shift('E001',0,'end'),'19:00');
    edit(shift('E002',0,'start'),'17:00');
    edit(shift('E002',0,'end'),'CLOSE');
    const requestedRows=role(monday,'Chef').querySelectorAll('.coverage-lane');
    assert.equal(requestedRows.length,2,'11–19 and 17–CLOSE require two rows.');
    assert.equal(requestedRows[0].querySelector('.coverage-bar').dataset.employeeId,'E001');
    assert.equal(requestedRows[1].querySelector('.coverage-bar').dataset.employeeId,'E002','The later overlapping shift goes on the second row.');
    requestedRows[1].querySelector('.coverage-bar').click();
    assert.match(window.document.getElementById('coverage-detail').textContent,/Second Chef · Chef · 5 TO CLOSE/);
  } finally {window.close();}
});

test('horizontal lanes handle midnight, multiple tags, untagged employees and role filters without double counting staff',async()=>{
  const {window,day,role,edit,writes}=await openCoverage();
  try {
    const friday=role('2026-12-25','Chef');
    assert.equal(friday.querySelectorAll('.coverage-lane').length,2);
    const first=friday.querySelector('[data-employee-id="E001"]'),late=friday.querySelector('[data-employee-id="E002"]'),overnight=friday.querySelector('[data-employee-id="E003"]');
    assert.equal(first.parentElement,late.parentElement);
    assert.notEqual(late.parentElement,overnight.parentElement);
    assert.equal(late.dataset.start,'1380');assert.equal(late.dataset.end,'1590');
    assert.equal(overnight.dataset.start,'1440');assert.equal(overnight.dataset.end,'1560');
    assert.equal(role('2026-12-27','Chef').querySelectorAll('.coverage-bar').length,1);
    assert.equal(role('2026-12-27','Trainee').querySelectorAll('.coverage-bar').length,1);
    assert.match(day('2026-12-27').textContent,/1 scheduled · peak 1/);
    assert.equal(role('2026-12-23','No tags').querySelector('.coverage-bar').dataset.employeeId,'E006');
    const filter=window.document.getElementById('coverage-tag');
    edit(filter,'Chef');
    assert.equal(window.document.querySelectorAll('.coverage-role-label').length,1);
    assert.equal(role('2026-12-21','Chef').querySelectorAll('.coverage-lane').length,1);
    assert.equal(role('2026-12-21','Front of the House'),undefined);
    edit(filter,'');
    assert.equal(role('2026-12-21','Front of the House').querySelectorAll('.coverage-lane').length,1);
    assert.equal(writes.length,0,'Changing coverage filters must not save or edit schedules.');
  } finally {window.close();}
});

test('Chef + Front employees appear only in Front of the House in red, with original tags and accurate filtered counts',async()=>{
  const {window,day,role,edit,writes,data}=await openCoverage({dualRoles:true});
  try {
    const monday='2026-12-21';
    const labels=[...window.document.querySelectorAll('.coverage-role-label')].map(label=>label.textContent);
    assert.deepEqual(labels.slice(0,3),['Chef','Front of the House','Trainee Chef']);
    assert.equal(labels.includes('Shift lead'),false,'A combined-role employee appears only in the Front row.');
    for (const id of ['E007','E008']) {
      const bars=[...window.document.querySelectorAll(`#coverage-grid .coverage-bar[data-employee-id="${id}"]`)];
      assert.equal(bars.length,1);
      assert.equal(bars[0].closest('.coverage-role-track').dataset.role,'Front of the House');
      assert.equal(bars[0].classList.contains('coverage-front-only'),true);
      assert.equal(role(monday,'Chef').querySelector(`[data-employee-id="${id}"]`),null);
      const weeklyBars=[...window.document.querySelectorAll(`#weekly-foot .coverage-bar[data-employee-id="${id}"]`)];
      assert.equal(weeklyBars.length,1);assert.equal(weeklyBars[0].classList.contains('coverage-front-only'),true);
    }
    assert.equal(role(monday,'Front of the House').querySelector('[data-employee-id="E004"]').classList.contains('coverage-front-only'),false);
    assert.match(day(monday).textContent,/6 scheduled · peak 5/);
    role(monday,'Front of the House').querySelector('[data-employee-id="E007"]').click();
    assert.match(window.document.getElementById('coverage-detail').textContent,/Chef and Front · Chef \+ Front of the House \+ Shift lead/);
    const filter=window.document.getElementById('coverage-tag');
    edit(filter,'Chef');
    assert.deepEqual([...day(monday).querySelectorAll('.coverage-bar')].map(bar=>bar.dataset.employeeId),['E001','E002']);
    assert.match(day(monday).textContent,/2 scheduled · peak 1/);
    edit(filter,'Front of the House');
    assert.equal(day(monday).querySelectorAll('.coverage-bar').length,3);
    assert.equal(day(monday).querySelectorAll('.coverage-front-only').length,2);
    assert.match(day(monday).textContent,/3 scheduled · peak 3/);
    assert.deepEqual(data.employees.find(employee=>employee.id==='E007').tags,['Chef','Front of the House','Shift lead']);
    assert.deepEqual(data.employees.find(employee=>employee.id==='E008').tags,['Chef + Front of the House']);
    assert.equal(writes.length,0,'Coverage placement must not change saved employee tags or schedules.');
  } finally {window.close();}
});
