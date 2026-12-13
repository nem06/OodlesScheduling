'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { JSDOM } = require('jsdom');
const { createRequire } = require('node:module');
const backendPath = process.env.OODLES_SERVER_REPO || path.resolve(__dirname,'../../stock-node-server');
const backendRequire = createRequire(path.join(backendPath,'package.json'));
const { testDatabase, fixture } = backendRequire('./oodles/test/helpers');
const { createStore } = backendRequire('./oodles/store');

const waitFor = async (check, description) => {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out: ${description}`);
};
test('the real login and UI save queued edits, new employees, next weeks, re-login, and conflicts', async () => {
  const { db, pool: localPool } = await testDatabase();
  const store = createStore(localPool);
  await db.exec('CREATE TABLE LoginDetails (username text, password text, accesstoken text)');
  await db.query('INSERT INTO LoginDetails VALUES ($1,$2,$3)', ['test-owner', 'test-password', 'test-token']);
  await store.save({ data: fixture(), revision: '0', writeId: randomUUID() }, 'test-owner');
  const uiOrigin = 'https://ui.example.test';
  process.env.OODLES_UI_ORIGINS = uiOrigin;
  const { app, pool } = backendRequire('./index');
  // Exercise the actual existing server routes against disposable PostgreSQL.
  pool.query = localPool.query; pool.connect = localPool.connect;
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const apiBase = `http://127.0.0.1:${server.address().port}`;
  const legacyLogin = await fetch(`${apiBase}/api/login`, {method:'POST',headers:{'Content-Type':'application/json',Origin:'https://existing-stock-ui.example.test'},
    body:JSON.stringify({username:'test-owner',password:'test-password'})});
  assert.equal(legacyLogin.status,200);
  assert.equal(legacyLogin.headers.get('Access-Control-Allow-Origin'),'*');
  assert.equal((await legacyLogin.json()).accesstoken,'test-token');
  const url = `${uiOrigin}/scheduler/`;
  const html = await fs.readFile(path.join(__dirname,'../index.html'),'utf8');
  const scripts = await Promise.all(['core.js', 'app.js'].map(file => fs.readFile(path.join(__dirname, '..', file), 'utf8')));
  let window, releaseWrite, holdWrite = false;
  const writes = [];
  function startDOM(token, autofilled = false) {
    const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
    const win = dom.window;
    win.AbortController = AbortController;
    win.confirm = () => true;
    win.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    win.HTMLDialogElement.prototype.close = function () { this.open = false; };
    if (token) win.sessionStorage.setItem(`oodles-access-token:${apiBase}`, token);
    win.OODLES_CONFIG = {serverUrl:apiBase};
    if (autofilled) {
      win.document.getElementById('login-username').value = 'test-owner';
      win.document.getElementById('login-password').value = 'test-password';
    }
    win.fetch = async (resource, options = {}) => {
      if (['PUT','PATCH'].includes(options.method)) {
        writes.push(JSON.parse(options.body));
        if (holdWrite) { holdWrite = false; await new Promise(resolve => { releaseWrite = resolve; }); }
      }
      assert.ok(String(resource).startsWith(apiBase + '/oodles/api/'));
      return fetch(String(resource), {...options,headers:{...options.headers,Origin:uiOrigin}});
    };
    win.eval(scripts.join('\n'));
    return win;
  }
  const byId = id => window.document.getElementById(id);
  const click = id => byId(id).click();
  const edit = (node, value) => { assert.ok(node); node.value = value; node.dispatchEvent(new window.Event('change', { bubbles: true })); };
  const shift = (id, day, part) => window.document.querySelector(`tr[data-employee-id="${id}"] select[data-day="${day}"][data-part="${part}"]`);
  async function login() {
    const form = byId('login-form');
    byId('login-username').value = 'test-owner'; byId('login-password').value = 'test-password';
    assert.equal(form.method, 'post', 'A native submission must never put credentials in the URL.');
    assert.equal(form.elements.namedItem('username').autocomplete, 'username');
    assert.equal(form.elements.namedItem('password').autocomplete, 'current-password');
    const remove = form.remove.bind(form);
    form.remove = () => {
      assert.equal(form.elements.namedItem('password').value, 'test-password', 'Keep the submitted password until the form is removed.');
      remove();
    };
    // Autofill can populate field values without firing input/change events.
    form.requestSubmit();
    await waitFor(() => !byId('app-main').hidden, 'sign in');
    assert.equal(form.isConnected, false, 'A completed asynchronous login must remove its form.');
    assert.equal(byId('login-form'), null);
    assert.equal(window.location.hash, '#schedule');
    assert.equal(window.location.search, '');
    assert.ok(!Object.values(window.localStorage).concat(Object.values(window.sessionStorage)).some(value => value.includes('test-password')));
  }
  async function saved() { await waitFor(() => /saved/i.test(byId('save-state').textContent) && !/not saved/i.test(byId('save-state').textContent), 'background save'); }
  try {
    window = startDOM(undefined, true);
    assert.equal(byId('login-panel').hidden, false);
    const failedForm = byId('login-form');
    byId('login-password').value = 'incorrect-password';
    failedForm.requestSubmit();
    await waitFor(() => /Invalid/.test(byId('login-error').textContent), 'incorrect password');
    assert.equal(byId('login-form'), failedForm, 'An unsuccessful login keeps the form available for correction.');
    assert.equal(byId('login-password').value, 'incorrect-password');
    assert.equal(window.location.hash, '');
    assert.equal(byId('header-actions').hidden, true);
    await login();
    assert.equal(byId('entry-body').children.length, 2);
    assert.equal(byId('payroll-foot').querySelector('[data-grand-total]').textContent, '22');
    holdWrite = true;
    edit(shift('E001', 0, 'start'), '12:00');
    await waitFor(() => releaseWrite, 'first save in flight');
    edit(shift('E001', 0, 'start'), '13:00');
    releaseWrite();
    await saved();
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0].shifts,[{employeeId:'E001',date:'2026-12-07',start:'12:00',end:'17:00'}]);
    assert.deepEqual(writes[1].shifts,[{employeeId:'E001',date:'2026-12-07',start:'13:00',end:'17:00'}]);
    assert.equal(writes[0].data,undefined,'A normal shift edit must not upload schedule history.');
    assert.equal((await store.read()).data.weeks['2026-12-07'].E001[0].start, '13:00');
    assert.equal(byId('weekly-body').firstElementChild.children[1].textContent, '1 TO 5');
    assert.equal(byId('weekly-foot').querySelector('[data-grand-total]').textContent, '20');
    holdWrite = true;
    releaseWrite = null;
    edit(shift('E001',0,'start'),'12:00');
    await waitFor(()=>releaseWrite,'a shift save in flight before adding an employee');
    click('employees-button'); click('add-employee');
    const name = byId('employee-list').lastElementChild.querySelector('input');
    name.value = 'Added Employee'; name.dispatchEvent(new window.Event('input', { bubbles: true }));
    byId('employee-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    edit(shift('E001',0,'start'),'13:00');
    releaseWrite();
    await saved();
    assert.equal(writes.length,4);
    assert.equal(writes[2].shifts[0].start,'12:00');
    assert.equal(writes[3].data.employees.length,3);
    assert.equal(writes[3].data.weeks['2026-12-07'].E001[0].start,'13:00');
    assert.equal(byId('entry-body').children.length, 3);
    assert.equal(byId('weekly-body').children.length, 3);
    assert.equal(byId('payroll-body').children.length, 3);
    click('next-week');
    assert.equal(byId('week-input').value, '2026-12-14');
    assert.match(byId('weekly-head').textContent, /14-Dec/);
    edit(shift('E003', 0, 'start'), '11:00');
    assert.match(byId('entry-errors').textContent, /Select both/);
    edit(shift('E003', 0, 'end'), '17:00');
    await saved();
    assert.equal(byId('weekly-foot').querySelector('[data-grand-total]').textContent, '6');
    assert.equal(byId('payroll-foot').querySelector('[data-grand-total]').textContent, '26');
    window.close();
    window = startDOM('test-token');
    await waitFor(() => !byId('app-main').hidden, 'reload saved shifts');
    assert.equal(byId('login-form'), null, 'An authenticated reload does not leave password fields in the page.');
    assert.equal(byId('week-input').value, '2026-12-14');
    assert.equal(shift('E003', 0, 'end').value, '17:00');
    assert.equal(byId('entry-body').children.length, 3);
    await db.query('UPDATE LoginDetails SET accesstoken = $1', ['replacement-test-token']);
    edit(shift('E003', 0, 'end'), '18:00');
    await waitFor(() => !byId('login-panel').hidden, 'expired session sign in');
    assert.equal(byId('login-username').value, '', 'Recreated forms must not retain an earlier autofilled username.');
    assert.equal(byId('login-password').value, '', 'Recreated forms must not retain an earlier password.');
    assert.equal(window.location.hash, '');
    assert.equal((await store.read()).data.weeks['2026-12-14'].E003[0].end, '17:00');
    await login(); await saved();
    assert.equal((await store.read()).data.weeks['2026-12-14'].E003[0].end, '18:00');
    const external = await store.read();
    external.data.employees[0].name = 'Saved in another window';
    await store.save({ data: external.data, revision: external.revision, writeId: randomUUID() }, 'test-owner');
    edit(shift('E003', 0, 'end'), '19:00');
    await waitFor(() => !byId('save-error').hidden && byId('retry-save').disabled, 'stale revision warning');
    assert.match(byId('save-error-message').textContent, /newer data/);
    const current = (await store.read()).data;
    assert.equal(current.employees[0].name, 'Saved in another window');
    assert.equal(current.weeks['2026-12-14'].E003[0].end, '18:00');
    window.close();
    window = startDOM('replacement-test-token');
    await waitFor(()=>!byId('app-main').hidden,'reload before managing employees and hours');
    click('employees-button');
    assert.equal(byId('employee-dialog').open,true);
    for (const id of ['E002','E003']) {
      const checkbox=byId('employee-list').querySelector(`input[type="checkbox"][data-employee-id="${id}"]`);
      checkbox.checked=false;checkbox.dispatchEvent(new window.Event('change',{bubbles:true}));
    }
    byId('employee-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await saved();
    assert.equal(byId('entry-body').children.length,2);
    assert.equal(byId('payroll-body').children.length,2);
    assert.equal(byId('payroll-foot').querySelector('[data-grand-total]').textContent,'27');
    assert.equal(shift('E003',1,'start').disabled,true);
    assert.equal(shift('E003',0,'start').disabled,false,'Existing shifts remain editable.');
    click('next-week');await saved();
    assert.equal(byId('entry-body').children.length,1);
    click('copy-week');await saved();
    assert.equal(byId('entry-body').children.length,1,'Copying a week must not create shifts for disabled employees.');
    assert.equal((await store.read()).data.weeks['2026-12-21']?.E003,undefined);
    click('previous-week');await saved();
    click('employees-button');
    const reenable=byId('employee-list').querySelector('input[type="checkbox"][data-employee-id="E003"]');
    reenable.checked=true;reenable.dispatchEvent(new window.Event('change',{bubbles:true}));
    byId('employee-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await saved();
    assert.equal((await store.read()).data.employees.find(employee=>employee.id==='E003').active,true);
    click('hours-button');
    assert.equal(byId('hours-dialog').open,true);
    assert.equal(byId('hours-list').children.length,7);
    assert.equal(byId('hours-effective').value,'2026-12-14');
    const hours=(day,part)=>byId('hours-list').querySelector(`select[data-day="${day}"][data-part="${part}"]`);
    edit(hours(0,'open'),'12:00');edit(hours(0,'close'),'21:00');edit(hours(4,'close'),'03:00');
    assert.equal(byId('hours-list').children[4].querySelector('.next-day').hidden,false);
    byId('hours-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await saved();
    assert.match(byId('entry-errors').textContent,/within opening hours/);
    assert.equal(shift('E003',0,'start').value,'11:00','Existing out-of-hours shifts are preserved for correction.');
    edit(shift('E003',0,'start'),'12:00');edit(shift('E003',0,'end'),'CLOSE');
    await saved();
    assert.equal(byId('weekly-foot').querySelector('[data-grand-total]').textContent,'9');
    assert.equal(byId('payroll-foot').querySelector('[data-grand-total]').textContent,'29');
    click('previous-week');await saved();
    assert.equal(byId('weekly-foot').querySelector('[data-grand-total]').textContent,'20','Earlier weeks retain their opening hours.');
    click('hours-button');assert.equal(hours(0,'open').value,'11:00');click('cancel-hours');
    click('next-week');await saved();
    window.close();window=startDOM('replacement-test-token');
    await waitFor(()=>!byId('app-main').hidden,'reload managed hours and employee status');
    assert.equal(shift('E003',0,'start').options[1].value,'12:00');
    assert.equal(byId('payroll-foot').querySelector('[data-grand-total]').textContent,'29');
    click('employees-button');
    assert.equal(byId('employee-list').querySelector('input[type="checkbox"][data-employee-id="E002"]').checked,false);
    click('cancel-employees');click('hours-button');assert.equal(hours(0,'close').value,'21:00');click('cancel-hours');
    const legacyBackup=(await store.read()).data;
    delete legacyBackup.businessHours;legacyBackup.employees.forEach(employee=>delete employee.active);
    const backupText=JSON.stringify(legacyBackup);
    Object.defineProperty(byId('import-file'),'files',{configurable:true,value:[{name:'legacy.json',size:backupText.length,text:async()=>backupText}]});
    byId('import-file').dispatchEvent(new window.Event('change',{bubbles:true}));
    await waitFor(()=>/Scheduling data imported and saved/.test(byId('toast').textContent),'import an older backup without resetting employee status or hours');
    assert.equal(shift('E003',0,'start').options[1].value,'12:00');
    assert.equal((await store.read()).data.employees.find(employee=>employee.id==='E002').active,false);
    assert.equal(byId('payroll-foot').querySelector('[data-grand-total]').textContent,'29');
    const beforeReorder=await store.read();
    const originalShifts=(await localPool.query('SELECT * FROM oodles.shifts ORDER BY employee_id,shift_date')).rows;
    const draftOrder=()=>[...byId('employee-list').children].map(row=>row.dataset.employeeId);
    const move=(id,offset)=>byId('employee-list').querySelector(`.employee-edit[data-employee-id="${id}"] button[data-move="${offset}"]`).click();
    click('employees-button');
    assert.equal(byId('employee-list').firstElementChild.querySelector('button[data-move="-1"]').disabled,true);
    assert.equal(byId('employee-list').lastElementChild.querySelector('button[data-move="1"]').disabled,true);
    move('E003',-1);move('E003',-1);
    assert.deepEqual(draftOrder(),['E003','E001','E002']);
    assert.equal(byId('employee-dialog').open,true,'Reorder buttons must not submit the employee form.');
    click('cancel-employees');
    assert.deepEqual((await store.read()).data.employees,beforeReorder.data.employees);
    click('employees-button');
    assert.deepEqual(draftOrder(),['E001','E002','E003']);
    move('E003',-1);move('E003',-1);
    byId('employee-form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await saved();
    const reordered=await store.read();
    assert.deepEqual(reordered.data.employees,['E003','E001','E002'].map(id=>beforeReorder.data.employees.find(employee=>employee.id===id)));
    assert.deepEqual((await localPool.query('SELECT * FROM oodles.shifts ORDER BY employee_id,shift_date')).rows,originalShifts);
    assert.deepEqual([...byId('entry-body').children].map(row=>row.dataset.employeeId),['E003','E001']);
    const firstName=reordered.data.employees[0].name;
    assert.equal(byId('weekly-body').firstElementChild.firstElementChild.textContent,firstName);
    assert.equal(byId('payroll-body').firstElementChild.firstElementChild.textContent,firstName);
    assert.equal(byId('payroll-foot').querySelector('[data-grand-total]').textContent,'29');
    const exportResponse=await fetch(`${apiBase}/oodles/api/payroll.xlsx`,{method:'POST',
      headers:{Authorization:'replacement-test-token',Origin:uiOrigin,'Content-Type':'application/json'},
      body:JSON.stringify({month:'2026-12',half:'1',revision:reordered.revision})});
    assert.equal(exportResponse.status,200);
    const archive=await backendRequire('jszip').loadAsync(await exportResponse.arrayBuffer());
    const sheet=await archive.file('xl/worksheets/sheet1.xml').async('string');
    assert.ok(sheet.includes(firstName));
    assert.ok(sheet.indexOf(firstName)<sheet.indexOf(reordered.data.employees[1].name),'Excel must follow the saved employee order.');
    window.close();window=startDOM('replacement-test-token');
    await waitFor(()=>!byId('app-main').hidden,'reload saved employee order');
    assert.equal(byId('entry-body').firstElementChild.dataset.employeeId,'E003');
    click('employees-button');assert.deepEqual(draftOrder(),['E003','E001','E002']);click('cancel-employees');
  } finally {
    window?.close();
    await new Promise(resolve => server.close(resolve));
    await db.close();
    await pool.end();
  }
});

test('automatic connection ignores old browser overrides and keeps tokens scoped to the configured API', async () => {
  const html = await fs.readFile(path.join(__dirname,'../index.html'),'utf8');
  const scripts = (await Promise.all(['core.js','app.js'].map(file=>fs.readFile(path.join(__dirname,'..',file),'utf8')))).join('\n');
  const rejected = new JSDOM(html,{url:'https://ui.example.test/',runScripts:'outside-only'}).window;
  rejected.OODLES_CONFIG = {serverUrl:'http://remote.example.test'};
  rejected.fetch = () => { assert.fail('An insecure remote server must not receive a request.'); };
  rejected.eval(scripts);
  assert.match(rejected.document.getElementById('login-error').textContent,/temporarily unavailable/);
  assert.equal(rejected.document.getElementById('login-button').disabled,true);
  rejected.close();

  const scoped = new JSDOM(html,{url:'https://ui.example.test/',runScripts:'outside-only'}).window;
  scoped.AbortController = AbortController;
  scoped.OODLES_CONFIG = {serverUrl:'https://new-api.example.test'};
  scoped.localStorage.setItem('oodles-server-url','https://old-api.example.test');
  scoped.sessionStorage.setItem('oodles-access-token:https://old-api.example.test','old-secret-token');
  const calls = [];
  scoped.fetch = async (url,options={})=>{calls.push({url,options});return {ok:false,status:401,json:async()=>({error:'Invalid credentials'})};};
  scoped.eval(scripts);
  await waitFor(()=>!scoped.document.getElementById('login-panel').hidden,'new server sign in');
  assert.equal(calls.length,0);
  scoped.document.getElementById('login-username').value='test-owner';
  scoped.document.getElementById('login-password').value='test-password';
  scoped.document.getElementById('login-form').dispatchEvent(new scoped.Event('submit',{bubbles:true,cancelable:true}));
  await waitFor(()=>scoped.document.getElementById('login-error').textContent==='Invalid credentials','sign in through the configured API');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://new-api.example.test/oodles/api/login');
  assert.equal(calls[0].options.headers?.Authorization,undefined);
  assert.equal(scoped.sessionStorage.getItem('oodles-access-token:https://old-api.example.test'),'old-secret-token');
  scoped.close();
  assert.equal((await fs.readFile(path.join(__dirname,'../core.js'),'utf8')),
    (await fs.readFile(path.join(backendPath,'oodles/core.js'),'utf8')),'UI and API scheduling rules must agree');
});
