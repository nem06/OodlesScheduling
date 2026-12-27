'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const Oodles=require('../core');

const waitFor=async check=>{
  const deadline=Date.now()+4000;
  while(Date.now()<deadline){if(check())return;await new Promise(resolve=>setTimeout(resolve,10));}
  assert.fail('Timed out waiting for the clipboard action.');
};
async function openSchedule({dualRole=false}={}) {
  const html=await fs.readFile(path.join(__dirname,'../index.html'),'utf8');
  const scripts=await Promise.all(['core.js','app.js'].map(file=>fs.readFile(path.join(__dirname,'..',file),'utf8')));
  const window=new JSDOM(html,{url:'https://ui.example.test/',runScripts:'outside-only'}).window;
  window.AbortController=AbortController;
  window.OODLES_CONFIG={serverUrl:'https://api.example.test'};
  window.sessionStorage.setItem('oodles-access-token:https://api.example.test','synthetic-token');
  const days=Array.from({length:7},()=>({start:'',end:''}));
  days[0]={start:'11:00',end:'17:00'};days[4]={start:'17:00',end:'CLOSE'};
  const data={schemaVersion:1,savedAt:null,employees:[{id:'E001',name:'Example Employee',color:'#f0cfea',active:true,tags:dualRole?['Chef','Front of the House']:[]}],
    weeks:{'2026-12-07':{E001:days}},businessHours:Oodles.defaultBusinessHours(),settings:{week:'2026-12-07',month:'2026-12',half:'1'}};
  window.fetch=async address=>{
    assert.equal(address,'https://api.example.test/oodles/api/data');
    return {ok:true,status:200,json:async()=>({data,revision:'1',storageModel:'relational'})};
  };
  const encodings=[],drawings=[];
  window.HTMLCanvasElement.prototype.getContext=function(){
    const cells=[];drawings.push(cells);let background,pendingShape;
    return {scale(){},fillRect(){background=this.fillStyle;},strokeRect(){},measureText:text=>({width:String(text).length*8}),
      fillText(text,x,y){cells.push({text,x,y,background,color:this.fillStyle});},
      beginPath(){pendingShape=null;},roundRect(x,y,width,height,radius){pendingShape={x,y,width,height,radius};},
      fill(){if(pendingShape)cells.push({kind:'coverage-bar',...pendingShape,color:this.fillStyle});}};
  };
  window.HTMLCanvasElement.prototype.toBlob=function(callback,type){encodings.push({callback,type,width:this.width,height:this.height});};
  window.eval(scripts.join('\n'));
  await waitFor(()=>!window.document.getElementById('app-main').hidden);
  return {window,encodings,drawings,button:window.document.getElementById('copy-weekly-image'),toast:window.document.getElementById('toast')};
}

test('copy starts during the click, awaits PNG encoding, and uses the download layout',async()=>{
  const {window,encodings,drawings,button,toast}=await openSchedule();
  try {
    const writes=[];
    window.ClipboardItem=class {constructor(data){this.data=data;}getType(type){return this.data[type];}};
    Object.defineProperty(window.navigator,'clipboard',{value:{write:async items=>{
      writes.push(items);
      const image=await items[0].getType('image/png');assert.equal(image.type,'image/png');
    }}});
    button.click();
    assert.equal(writes.length,1,'The clipboard write must start before asynchronous encoding finishes.');
    assert.equal(button.disabled,true);
    button.click();assert.equal(writes.length,1,'A pending copy cannot start a second clipboard write.');
    assert.equal(encodings[0].type,'image/png');
    assert.ok(!toast.textContent.includes('Weekly schedule copied'));
    const copied=new window.Blob(['encoded PNG'],{type:'image/png'});
    encodings[0].callback(copied);
    await waitFor(()=>toast.textContent.includes('Weekly schedule copied'));
    assert.equal(button.disabled,false);
    assert.ok(drawings[0].some(cell=>cell.text==='Example Employee'));
    assert.ok(drawings[0].some(cell=>cell.text==='5 TO CLOSE'));
    assert.ok(drawings[0].some(cell=>cell.text==='15.5'));
    assert.ok(drawings[0].some(cell=>cell.text==='Example Employee' && cell.background==='#f0cfea'));
    assert.ok(drawings[0].some(cell=>cell.text==='Time coverage'));
    assert.equal(drawings[0].filter(cell=>cell.kind==='coverage-bar').length,2,'The copied image includes Monday and Friday coverage.');
    let downloaded,filename;
    window.URL.createObjectURL=blob=>{downloaded=blob;return 'blob:synthetic-image';};
    window.URL.revokeObjectURL=()=>{};
    window.HTMLAnchorElement.prototype.click=function(){filename=this.download;};
    window.document.getElementById('weekly-image').click();
    encodings[1].callback(copied);
    await waitFor(()=>Boolean(downloaded));
    assert.equal(filename,'Weekly schedule 2026-12-07.png');
    assert.equal(downloaded,copied);
    assert.deepEqual(drawings[1],drawings[0]);
  }finally{window.close();}
});

test('weekly coverage and its exported image align bars to their days and include combined-role red bars',async()=>{
  const {window,encodings,drawings}=await openSchedule({dualRole:true});
  try {
    const row=window.document.querySelector('#weekly-foot .weekly-coverage-row[data-role="Front of the House"]');
    assert.ok(row);assert.equal(row.children.length,9);
    assert.equal(window.document.querySelector('#weekly-foot .weekly-coverage-row[data-role="Chef"]'),null);
    assert.deepEqual([...row.children].slice(1,8).map(cell=>cell.dataset.date),
      Array.from({length:7},(_,day)=>Oodles.addDays('2026-12-07',day)));
    assert.equal(row.children[1].querySelectorAll('.coverage-front-only').length,1);
    assert.equal(row.children[5].querySelectorAll('.coverage-front-only').length,1);
    assert.equal(row.children[2].querySelectorAll('.coverage-bar').length,0);
    row.children[1].querySelector('.coverage-bar').click();
    assert.match(window.document.getElementById('weekly-coverage-detail').textContent,/Example Employee · Chef \+ Front of the House · 11 TO 5/);
    let downloaded;
    window.URL.createObjectURL=blob=>{downloaded=blob;return 'blob:weekly-with-coverage';};
    window.URL.revokeObjectURL=()=>{};window.HTMLAnchorElement.prototype.click=function(){};
    window.document.getElementById('weekly-image').click();
    const bars=drawings[0].filter(cell=>cell.kind==='coverage-bar');
    assert.equal(bars.length,2);assert.ok(bars.every(bar=>bar.color==='#dc2626' && bar.radius>0));
    const title=drawings[0].find(cell=>cell.text==='Time coverage');
    for(const [index,bar] of bars.entries()) {
      const start=285+(index===0?0:4)*145;
      assert.ok(bar.x>=start && bar.x+bar.width<=start+145,'The exported bar stays beneath its own day column.');
      assert.ok(bar.y>title.y,'Coverage bars are below the shift totals and coverage ruler.');
      assert.ok(bar.y+bar.height<=encodings[0].height/2,'The complete coverage chart fits in the image.');
    }
    assert.ok(drawings[0].some(cell=>cell.text==='Front of the House' && cell.y>title.y));
    encodings[0].callback(new window.Blob(['PNG with coverage'],{type:'image/png'}));
    await waitFor(()=>Boolean(downloaded));
  }finally{window.close();}
});

test('blocked clipboard access and unavailable image support leave copy usable',async()=>{
  const {window,encodings,button,toast}=await openSchedule();
  try {
    button.click();
    assert.match(toast.textContent,/Download weekly image/);
    assert.equal(encodings.length,0);
    assert.equal(button.disabled,false);
    window.ClipboardItem=class {constructor(data){this.data=data;}};
    const clipboard={write:async()=>{throw new window.DOMException('Blocked','NotAllowedError');}};
    Object.defineProperty(window.navigator,'clipboard',{value:clipboard});
    button.click();
    await waitFor(()=>toast.textContent.includes('Could not copy the image'));
    assert.equal(button.disabled,false);
    // Encoding may fail after permission is refused; it must not cause an unhandled rejection.
    encodings[0].callback(null);
    clipboard.write=async items=>{await items[0].data['image/png'];};
    button.click();
    encodings[1].callback(null);
    await waitFor(()=>!button.disabled);
    assert.match(toast.textContent,/Could not copy the image/);
    button.click();
    encodings[2].callback(new window.Blob(['retry PNG'],{type:'image/png'}));
    await waitFor(()=>toast.textContent.includes('Weekly schedule copied'));
    assert.equal(button.disabled,false);
  }finally{window.close();}
});
