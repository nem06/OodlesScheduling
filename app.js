'use strict';
let serverBase = '';
let accessToken = '';
let appStarted = false;
let resumeAfterLogin;
const tokenKey = () => `oodles-access-token:${serverBase}`;
// Keep only an empty template so an expired session can recreate the login form.
const loginFormTemplate = document.getElementById('login-form').cloneNode(true);
loginFormTemplate.reset();
const employeeTagSuggestions = ['Chef','Front of the House','Trainee Chef','Trainee Front of the House','Trainee'];
function normaliseServer(value) {
  const url = new URL(value);
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('Use your server’s HTTPS address. HTTP is supported for localhost previews.');
  if (url.username || url.password || url.search || url.hash) throw new Error('Enter the server address without a username, password, query, or fragment.');
  return url.href.replace(/\/+$/,'');
}
function useServer(value) {
  serverBase = normaliseServer(value);
  accessToken = sessionStorage.getItem(tokenKey()) || '';
}
function showLogin(message = '') {
  if (!document.getElementById('login-form')) {
    document.getElementById('login-panel').append(loginFormTemplate.cloneNode(true));
  }
  if (location.hash === '#schedule') history.replaceState(history.state,'',location.pathname + location.search);
  document.getElementById('header-actions').hidden = true;
  document.getElementById('login-panel').hidden = false;
  document.getElementById('login-error').textContent = message;
  document.getElementById('startup-message').hidden = true;
  document.getElementById('app-main').hidden = true;
  document.getElementById('employees-button').disabled = true;
  document.getElementById('hours-button').disabled = true;
  document.getElementById('save-button').disabled = true;
  document.getElementById('sign-out').hidden = true;
  document.getElementById('save-state').textContent = appStarted ? 'Sign in to save changes' : 'Sign in to load shifts';
}
function completeLogin() {
  // Password managers need a completed submission, not a cleared form still in the DOM.
  document.getElementById('login-form')?.remove();
  document.getElementById('login-panel').hidden = true;
  if (location.hash !== '#schedule') history.replaceState(history.state,'',location.pathname + location.search + '#schedule');
}
async function apiFetch(endpoint, options = {}) {
  const { anonymous = false, ...requestOptions } = options;
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(),20000);
  try {
    const response = await fetch(`${serverBase}/oodles/api/${endpoint}`,{
      ...requestOptions, signal:controller.signal,
      headers:{...requestOptions.headers,...(anonymous ? {} : {Authorization:accessToken})}
    });
    if (!anonymous && [401,403].includes(response.status)) showLogin('Please sign in to access the saved schedule.');
    return response;
  } finally { clearTimeout(timer); }
}
async function openApp() {
  try { await startApp(); appStarted = true; }
  catch (error) { showLogin(error instanceof TypeError || error.name === 'AbortError'
    ? 'Could not open your schedules. Please try again.' : error.message || 'Could not open your schedules. Please try again.'); }
}
document.addEventListener('submit',async event=>{
  if (event.target.id !== 'login-form') return;
  event.preventDefault();
  const button = document.getElementById('login-button');
  const password = document.getElementById('login-password');
  button.disabled = true;
  document.getElementById('login-error').textContent = '';
  try {
    const response = await apiFetch('login',{
      anonymous:true, method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:document.getElementById('login-username').value,password:password.value})
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Sign-in failed.');
    const token = result.accesstoken || result.AccessToken || result.accessToken;
    if (typeof token !== 'string' || !token) throw new Error('Could not sign in. Please try again.');
    accessToken = token;
    sessionStorage.setItem(tokenKey(),token);
    if (appStarted) await resumeAfterLogin(); else await openApp();
  } catch (error) { showLogin(error instanceof TypeError || error.name === 'AbortError'
    ? 'Could not sign in. Please try again.' : error.message || 'Could not sign in. Please try again.'); }
  finally { button.disabled = false; }
});

    async function startApp() {
    const initialResponse = await apiFetch('data',{cache:'no-store'});
    const initial = await initialResponse.json();
    if (!initialResponse.ok) throw new Error(initial.error || 'Could not open the saved schedule.');
    let state = initial.data;
    let serverRevision = initial.revision;
    const supportsShiftSaves = initial.storageModel === 'relational';
    const supportsManagement = Array.isArray(state.businessHours);
    let changeVersion = 0;
    let savedVersion = 0;
    let fullSaveVersion = 0;
    const changedShifts = new Map();
    let pendingSave = null;
    let savePromise = null;
    let saveTimer;
    let retryTimer;
    let saveConflict = false;
    let dirty = false;
    let employeeDraft = [];
    let hoursDraft = [];
    let toastTimer;
    const byId = id => document.getElementById(id);
    function element(tag, text, className) {
      const node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      if (className) node.className = className;
      return node;
    }
    function cell(row, tag, text, className) {
      const node = element(tag,text,className);
      row.append(node);
      return node;
    }
    function coloredCell(row, text, employee, className) {
      const node = cell(row,'td',text,className);
      node.style.backgroundColor = employee.color;
      node.style.color = Oodles.textColor(employee.color);
      return node;
    }
    function notify(message) {
      byId('toast').textContent = message;
      byId('toast').hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(()=>{byId('toast').hidden=true;},5000);
    }
    function markDirty(shift) {
      dirty = true;
      changeVersion++;
      if (shift) changedShifts.set(`${shift.employeeId}/${shift.date}`,{version:changeVersion,shift});
      else fullSaveVersion = changeVersion;
      byId('save-state').textContent = saveConflict ? 'Changes not saved' : 'Saving…';
      byId('save-state').classList.add('dirty');
      document.title = 'Oodles scheduling (saving)';
      clearTimeout(saveTimer);
      if (!saveConflict) saveTimer = setTimeout(saveApp,350);
    }
    function markSaved(message) {
      dirty = false;
      byId('save-state').textContent = message;
      byId('save-state').classList.remove('dirty');
      byId('save-error').hidden = true;
      document.title = 'Oodles scheduling';
    }
    function showSaveError(message, conflict) {
      byId('save-state').textContent = 'Changes not saved';
      byId('save-state').classList.add('dirty');
      byId('save-error').hidden = false;
      byId('save-error-message').textContent = message;
      byId('retry-save').disabled = conflict;
      saveConflict = conflict;
    }
    async function saveApp() {
      clearTimeout(saveTimer);
      clearTimeout(retryTimer);
      if (saveConflict) return false;
      if (savePromise) {
        const success = await savePromise;
        return success && dirty ? saveApp() : success;
      }
      if (!dirty) return true;
      if (!pendingSave) {
        const partial = supportsShiftSaves && fullSaveVersion <= savedVersion;
        pendingSave = {
          version:changeVersion,
          writeId:crypto.randomUUID(),
          revision:serverRevision,
          partial,
          payload:partial
            ? {shifts:[...changedShifts.values()].map(item=>({...item.shift}))}
            : {data:JSON.parse(JSON.stringify(state))}
        };
      }
      const attempt = pendingSave;
      byId('save-button').disabled = true;
      savePromise = (async()=>{
        try {
          const body = JSON.stringify({writeId:attempt.writeId,revision:attempt.revision,...attempt.payload});
          const response = await apiFetch(attempt.partial?'shifts':'data',{
            method:attempt.partial?'PATCH':'PUT',
            headers:{'Content-Type':'application/json'},
            body,
            keepalive:new Blob([body]).size < 60000
          });
          const result = await response.json();
          if (!response.ok) {
            if ([401,403].includes(response.status)) { showSaveError('Sign in again to save your pending changes.',false); return false; }
            const permanent = [400,409,413].includes(response.status);
            showSaveError(result.error || 'Could not save the schedule.',permanent);
            if (!permanent) retryTimer = setTimeout(saveApp,3000);
            return false;
          }
          serverRevision = result.revision;
          state.savedAt = result.savedAt;
          pendingSave = null;
          savedVersion = attempt.version;
          for (const [key,item] of changedShifts) if (item.version <= attempt.version) changedShifts.delete(key);
          if (changeVersion === attempt.version) markSaved('Saved automatically');
          return true;
        } catch (error) {
          showSaveError('Could not save your changes. Keep this window open. Saving will retry automatically.',false);
          retryTimer = setTimeout(saveApp,3000);
          return false;
        } finally {
          savePromise = null;
          byId('save-button').disabled = false;
        }
      })();
      const success = await savePromise;
      return success && dirty ? saveApp() : success;
    }
    function weeklyDates() { return Array.from({length:7},(_,day)=>Oodles.addDays(state.settings.week,day)); }
    function renderHeaders(target, dates) {
      const top = element('tr');
      const second = element('tr',undefined,'day-row');
      const employee = cell(top,'th','Employee','employee-head');
      employee.rowSpan = 2;
      for (const date of dates) {
        cell(top,'th',Oodles.shortDate(date));
        cell(second,'th',Oodles.DAY_NAMES[Oodles.dayIndex(date)]);
      }
      const total = cell(top,'th','TOTAL','total-head');
      total.rowSpan = 2;
      byId(target).replaceChildren(top,second);
    }
    function renderFooter(target, summary) {
      const row = element('tr');
      cell(row,'th','TOTAL');
      for (const day of summary.daily) cell(row,'td',day.error?'CHECK':Oodles.hoursLabel(day.minutes),day.error?'bad':'');
      const total = cell(row,'td',summary.error?'CHECK':Oodles.hoursLabel(summary.minutes),summary.error?'bad':'');
      total.dataset.grandTotal = 'true';
      byId(target).replaceChildren(row);
    }
    function renderWeekly() {
      const dates = weeklyDates();
      const summary = Oodles.summarise(state,dates);
      renderHeaders('weekly-head',dates);
      const rows = summary.rows.map(record=>{
        const row = element('tr');
        coloredCell(row,record.employee.name,record.employee,'name-cell');
        for (const shift of record.shifts) coloredCell(row,shift.label,record.employee,shift.error?'bad':'');
        cell(row,'td',record.error?'CHECK':Oodles.hoursLabel(record.minutes),`total-cell${record.error?' bad':''}`);
        return row;
      });
      byId('weekly-body').replaceChildren(...rows);
      renderFooter('weekly-foot',summary);
      renderWeeklyCoverage();
    }
    function renderPayroll() {
      const dates = Oodles.periodDates(state.settings.month,state.settings.half);
      const summary = Oodles.summarise(state,dates);
      byId('payroll-month').value = state.settings.month;
      byId('payroll-half').value = state.settings.half;
      byId('payroll-period').textContent = `${Oodles.shortDate(dates[0])} – ${Oodles.shortDate(dates.at(-1))} ${dates[0].slice(0,4)}`;
      renderHeaders('payroll-head',dates);
      const rows = summary.rows.map(record=>{
        const row = element('tr');
        coloredCell(row,record.employee.name,record.employee,'name-cell');
        for (const shift of record.shifts) {
          const content = coloredCell(row,undefined,record.employee,shift.error?'bad':'');
          content.append(element('div',shift.label||'—',`payroll-shift${shift.empty?' empty':''}`));
          content.append(element('div',shift.error?'Check times':`${Oodles.hoursLabel(shift.minutes)} h`,'payroll-hours'));
        }
        cell(row,'td',record.error?'CHECK':Oodles.hoursLabel(record.minutes),`total-cell${record.error?' bad':''}`);
        return row;
      });
      byId('payroll-body').replaceChildren(...rows);
      byId('payroll-table').style.minWidth = `${260+dates.length*103}px`;
      renderFooter('payroll-foot',summary);
    }
    function updateEntrySummary() {
      const summary = Oodles.summarise(state,weeklyDates());
      const errors = [];
      for (const record of summary.rows) {
        const row = [...byId('entry-body').children].find(row=>row.dataset.employeeId===record.employee.id);
        row.lastElementChild.textContent = record.error?'CHECK':Oodles.hoursLabel(record.minutes);
        row.lastElementChild.classList.toggle('bad',record.error);
        record.shifts.forEach((shift,day)=>{
          row.querySelectorAll(`select[data-day="${day}"]`).forEach(select=>{
            select.classList.toggle('invalid',Boolean(shift.error));
            select.setAttribute('aria-invalid',String(Boolean(shift.error)));
            select.title = shift.error || '';
          });
          if (shift.error) errors.push(`${record.employee.name}, ${Oodles.DAY_NAMES[day]} — ${shift.error}.`);
        });
      }
      byId('entry-errors').textContent = errors.join(' ');
    }
    function coverageClock(minute) {
      return Oodles.formatClock(`${String(Math.floor(minute/60)%24).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`);
    }
    function coverageWeekModel(tag = '') {
      const employeesById = new Map(state.employees.map(employee=>[employee.id,employee]));
      const frontOnlyIds = new Set(state.employees.filter(employee=>{
        const tags=(employee.tags || []).flatMap(tag=>tag.split('+').map(value=>value.toLowerCase().replace(/\s+/g,'')));
        return tags.includes('chef') && (tags.includes('frontofthehouse') || tags.includes('frontofhouse'));
      }).map(employee=>employee.id));
      // Assign combined Chef + Front coverage once while retaining the saved employee tags.
      const coverageState = {...state,employees:state.employees.map(employee=>frontOnlyIds.has(employee.id)
        ? {...employee,tags:['Front of the House']} : employee)};
      const tagNames = new Map(employeeTagSuggestions.map(tag=>[tag.toLowerCase(),tag]));
      for (const employee of coverageState.employees) for (const tag of employee.tags || []) {
        if (!tagNames.has(tag.toLowerCase())) tagNames.set(tag.toLowerCase(),tag);
      }
      const days = weeklyDates().map(date=>Oodles.coverageFor(coverageState,date,tag));
      const first = Math.min(...days.map(day=>day.open)), last = Math.max(...days.map(day=>day.close));
      const position = minute => (minute-first)/(last-first)*100;
      // Earliest starts first: a handoff at the previous end reuses that line.
      function packLanes(records) {
        const lanes = [];
        const sorted = [...records].sort((a,b)=>a.start-b.start || b.end-a.end || a.employee.id.localeCompare(b.employee.id));
        for (const record of sorted) {
          const lane = lanes.find(line=>line.at(-1).end <= record.start);
          if (lane) lane.push(record); else lanes.push([record]);
        }
        return lanes;
      }
      const roleTags = new Map();
      let untagged = false;
      for (const employee of Oodles.visibleEmployees(coverageState,weeklyDates())) {
        if (!employee.tags?.length) untagged = true;
        for (const tag of employee.tags || []) roleTags.set(tag.toLowerCase(),tagNames.get(tag.toLowerCase()));
      }
      const roles = (tag ? [tag] : [...tagNames.values()].filter(value=>roleTags.has(value.toLowerCase())))
        .map(tag=>({label:tag,matches:employee=>(employee.tags || []).some(value=>value.toLowerCase()===tag.toLowerCase())}));
      if (!tag && untagged) roles.push({label:'No tags',matches:employee=>!employee.tags?.length});
      if (!roles.length) roles.push({label:tag || 'No tags',matches:()=>false});
      for (const role of roles) {
        role.days = days.map(day=>{
          const records = day.shifts.filter(record=>role.matches(record.employee));
          return {lanes:packLanes(records)};
        });
        role.height = Math.max(1,...role.days.map(day=>day.lanes.length))*18+12;
      }
      return {days,roles,first,last,position,employeesById,frontOnlyIds,tags:[...tagNames.values()]};
    }
    function coverageRuler(day,model) {
      const ruler=element('div',undefined,'coverage-ruler');
      const middle=Math.round((day.open+day.close)/120)*60;
      const ticks=[day.open,...(middle>day.open && middle<day.close ? [middle] : []),day.close];
      for (const minute of ticks) {
        const tick=element('span',`${coverageClock(minute)}${minute>=1440?' +1':''}`,'coverage-tick');
        tick.style.left=`${model.position(minute)}%`;
        tick.dataset.edge=minute===model.first?'start':minute===model.last?'end':'middle';
        if (minute===day.close) tick.title='CLOSE';
        ruler.append(tick);
      }
      return ruler;
    }
    function coverageLaneElements(recordsByLane,index,model,detailTarget) {
      const lanes=element('div',undefined,'coverage-lanes');
      for (const records of recordsByLane) {
        const lane=element('div',undefined,'coverage-lane');
        for (const record of records) {
          const employee=model.employeesById.get(record.employee.id), date=model.days[index].date;
          const bar=element('button',undefined,model.frontOnlyIds.has(employee.id)?'coverage-bar coverage-front-only':'coverage-bar'); bar.type='button';
          const detail=`${Oodles.DAY_NAMES[index]} ${Oodles.shortDate(date)} · ${employee.name} · ${(employee.tags || []).join(' + ') || 'No tags'} · ${record.label}`;
          bar.dataset.employeeId=employee.id; bar.dataset.start=record.start; bar.dataset.end=record.end; bar.dataset.date=date;
          bar.title=detail; bar.setAttribute('aria-label',detail);
          bar.style.left=`${model.position(record.start)}%`; bar.style.width=`${model.position(record.end)-model.position(record.start)}%`;
          const describe=()=>{byId(detailTarget).textContent=detail;byId(detailTarget).hidden=false;};
          bar.addEventListener('focus',describe); bar.addEventListener('click',describe);
          lane.append(bar);
        }
        lanes.append(lane);
      }
      return lanes;
    }
    function renderCoverage() {
      byId('coverage-panel').hidden = state.employees.length === 0;
      const allModel=coverageWeekModel();
      const select=byId('coverage-tag'), previous=select.value;
      const all=element('option','All employees'); all.value='';
      select.replaceChildren(all,...allModel.tags.map(tag=>{
        const option=element('option',tag);option.value=tag;return option;
      }));
      select.value=allModel.tags.includes(previous)?previous:'';
      const model=select.value?coverageWeekModel(select.value):allModel;
      const {days,roles}=model;
      const labels = element('div',undefined,'coverage-roles');
      labels.append(element('div','Role','coverage-day-heading'),element('div',undefined,'coverage-ruler'));
      for (const role of roles) {
        const label = element('div',undefined,'coverage-role-label'); label.title=role.label;
        label.append(element('span',role.label)); label.style.height=`${role.height}px`; labels.append(label);
      }
      let invalid = 0;
      const columns = days.map((day,index)=>{
        invalid += day.invalid;
        const column = element('div',undefined,'coverage-day'); column.dataset.date = day.date;
        const heading = element('div',undefined,'coverage-day-heading');
        heading.append(element('strong',`${Oodles.DAY_NAMES[index]} ${Oodles.shortDate(day.date)}`),
          element('span',`${day.shifts.length} scheduled · peak ${day.peak}`,'coverage-count'));
        column.append(heading,coverageRuler(day,model));
        for (const role of roles) {
          const track = element('div',undefined,'coverage-role-track');
          track.dataset.role=role.label; track.style.height=`${role.height}px`;
          track.append(coverageLaneElements(role.days[index].lanes,index,model,'coverage-detail')); column.append(track);
        }
        return column;
      });
      byId('coverage-grid').replaceChildren(labels,...columns);
      byId('coverage-detail').textContent = '';
      byId('coverage-detail').hidden = true;
      byId('coverage-warning').hidden = !invalid;
      byId('coverage-warning').textContent = `${invalid} incomplete or invalid shift${invalid===1?' is':'s are'} not drawn. Correct CHECK entries above to include them in coverage.`;
    }
    function renderWeeklyCoverage() {
      byId('weekly-coverage-detail').textContent=''; byId('weekly-coverage-detail').hidden=true;
      if (!state.employees.length) return;
      const model=coverageWeekModel();
      const gap=element('tr',undefined,'weekly-coverage-gap'); gap.setAttribute('aria-hidden','true');
      cell(gap,'td','').colSpan=9;
      const axis=element('tr',undefined,'weekly-coverage-row weekly-coverage-axis');
      cell(axis,'th','Time coverage','weekly-coverage-label');
      for (const day of model.days) {
        const td=cell(axis,'td'); td.dataset.date=day.date; td.append(coverageRuler(day,model));
      }
      cell(axis,'td','').setAttribute('aria-hidden','true');
      const rows=model.roles.map(role=>{
        const row=element('tr',undefined,'weekly-coverage-row'); row.dataset.role=role.label;
        const label=cell(row,'th',role.label,'weekly-coverage-label'); label.scope='row';
        for (const [index,day] of model.days.entries()) {
          const td=cell(row,'td'); td.dataset.date=day.date;
          const track=element('div',undefined,'weekly-coverage-track'); track.style.height=`${role.height}px`;
          track.dataset.role=role.label; track.dataset.date=day.date;
          track.append(coverageLaneElements(role.days[index].lanes,index,model,'weekly-coverage-detail'));
          td.append(track);
        }
        cell(row,'td','').setAttribute('aria-hidden','true');
        return row;
      });
      byId('weekly-foot').append(gap,axis,...rows);
    }
    function changeShift(employeeId, day, part, value, row) {
      const week = state.weeks[state.settings.week] ||= {};
      const shifts = week[employeeId] ||= Array.from({length:7},()=>({start:'',end:''}));
      shifts[day][part] = value;
      if (part==='start' && !value) {
        shifts[day].end = '';
        row.querySelector(`select[data-day="${day}"][data-part="end"]`).value = '';
      }
      markDirty({employeeId,date:Oodles.addDays(state.settings.week,day),...shifts[day]});
      if (state.employees.find(employee=>employee.id===employeeId)?.active === false) {
        row.querySelectorAll(`select[data-day="${day}"]`).forEach(select=>{select.disabled = !shifts[day].start && !shifts[day].end;});
      }
      updateEntrySummary();
      renderWeekly();
      renderPayroll();
      renderCoverage();
      if (state.employees.find(employee=>employee.id===employeeId)?.active === false && !shifts.some(shift=>shift.start || shift.end)) renderEntry();
    }
    function renderEntry() {
      const dates = weeklyDates();
      byId('week-input').value = state.settings.week;
      byId('week-label').textContent = `${Oodles.shortDate(dates[0])} – ${Oodles.shortDate(dates[6])} ${state.settings.week.slice(0,4)}`;
      const headers = element('tr');
      const fields = element('tr',undefined,'field-row');
      const names = cell(headers,'th','Employee','employee-head');
      names.rowSpan = 2;
      dates.forEach((date,day)=>{
        const heading = cell(headers,'th',`${Oodles.DAY_NAMES[day]} ${Oodles.shortDate(date)}`);
        heading.colSpan = 2;
        cell(fields,'th','Start'); cell(fields,'th','End');
      });
      const total = cell(headers,'th','Hours','total-head'); total.rowSpan=2;
      byId('entry-head').replaceChildren(headers,fields);
      const rows = Oodles.visibleEmployees(state,dates).map(employee=>{
        const row = element('tr'); row.dataset.employeeId = employee.id;
        const nameCell = coloredCell(row,employee.name,employee,'name-cell');
        if (employee.tags?.length) nameCell.append(element('span',employee.tags.join(' · '),'employee-tags-label'));
        if (employee.active === false) nameCell.append(element('span','Disabled','disabled-badge'));
        dates.forEach((date,day)=>{
          const shift = Oodles.shiftAt(state,date,employee.id);
          for (const part of ['start','end']) {
            const td = cell(row,'td');
            const select = element('select');
            select.dataset.day = day; select.dataset.part = part;
            select.setAttribute('aria-label',`${employee.name}, ${Oodles.DAY_NAMES[day]}, ${part}`);
            const blank = element('option','—'); blank.value=''; select.append(blank);
            const options = Oodles.timeChoices(date,part==='end',state.businessHours);
            if (shift[part] && !options.includes(shift[part])) options.push(shift[part]);
            for (const value of options) { const option=element('option',value); option.value=value; select.append(option); }
            select.value = shift[part] || '';
            select.disabled = employee.active === false && !shift.start && !shift.end;
            select.addEventListener('change',()=>changeShift(employee.id,day,part,select.value,row));
            td.append(select);
          }
        });
        cell(row,'td','0','total-cell');
        return row;
      });
      byId('entry-body').replaceChildren(...rows);
      updateEntrySummary();
    }
    function renderAll() { renderEntry(); renderCoverage(); renderWeekly(); renderPayroll(); byId('setup-note').hidden = state.employees.length > 0; }
    function selectWeek(week) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) return;
      state.settings.week = Oodles.mondayOf(week);
      markDirty(); renderAll();
    }
    function copyPreviousWeek() {
      const previous = state.weeks[Oodles.addDays(state.settings.week,-7)] || {};
      const hasShifts = week=>Object.values(week).some(days=>days.some(shift=>shift.start||shift.end));
      if (!hasShifts(previous)) { notify('The previous week has no shifts to copy.'); return; }
      if (hasShifts(state.weeks[state.settings.week]||{}) && !window.confirm('Replace this week’s shifts with the previous week?')) return;
      const current = state.weeks[state.settings.week] || {};
      const enabled = new Set(state.employees.filter(employee=>employee.active !== false).map(employee=>employee.id));
      state.weeks[state.settings.week] = JSON.parse(JSON.stringify({
        ...Object.fromEntries(Object.entries(current).filter(([id])=>!enabled.has(id))),
        ...Object.fromEntries(Object.entries(previous).filter(([id])=>enabled.has(id)))
      }));
      markDirty(); renderAll(); notify('Previous week copied. Edit the shifts above.');
    }
    function renderEmployees() {
      byId('employee-list').replaceChildren(...employeeDraft.map((employee,index)=>{
        const row = element('div',undefined,'employee-edit');
        row.dataset.employeeId=employee.id; row.tabIndex=-1;
        const name = element('input',undefined,'employee-name'); name.value=employee.name; name.required=true; name.maxLength=120;
        name.setAttribute('aria-label',`Employee ${index+1} name`);
        name.addEventListener('input',()=>{employee.name=name.value;});
        const color = element('input'); color.type='color'; color.value=employee.color;
        color.setAttribute('aria-label',`Employee ${index+1} row color`);
        color.addEventListener('input',()=>{employee.color=color.value;});
        const enabled = element('label',undefined,'employee-enabled');
        const checkbox = element('input'); checkbox.type='checkbox'; checkbox.checked=employee.active !== false;
        checkbox.dataset.employeeId=employee.id;
        checkbox.setAttribute('aria-label',`Employee ${index+1} enabled`);
        checkbox.disabled = !supportsManagement;
        checkbox.addEventListener('change',()=>{employee.active=checkbox.checked;});
        enabled.append(checkbox,document.createTextNode('Enabled'));
        const order=element('div',undefined,'employee-order');
        for (const [offset,label,symbol] of [[-1,'up','↑'],[1,'down','↓']]) {
          const button=element('button',symbol); button.type='button'; button.dataset.move=offset;
          button.title=`Move ${label}`;
          button.setAttribute('aria-label',`Move ${employee.name || `employee ${index+1}`} ${label}`);
          button.disabled=index+offset<0 || index+offset>=employeeDraft.length;
          button.addEventListener('click',()=>moveEmployee(index,offset));
          order.append(button);
        }
        const tags = element('div',undefined,'employee-tags-editor');
        tags.append(element('span','Tags','employee-tags-caption'));
        const chips = element('div',undefined,'employee-tag-chips');
        const choices = element('select'); choices.setAttribute('aria-label',`Add a tag for employee ${index+1}`);
        const placeholder = element('option','Add tag…'); placeholder.value=''; choices.append(placeholder);
        const known = new Map(employeeTagSuggestions.map(tag=>[tag.toLowerCase(),tag]));
        employeeDraft.forEach(person=>(person.tags || []).forEach(tag=>{if (!known.has(tag.toLowerCase())) known.set(tag.toLowerCase(),tag);}));
        for (const tag of known.values()) { const option = element('option',tag); option.value=tag; choices.append(option); }
        const custom = element('input'); custom.type='text'; custom.maxLength=40; custom.placeholder='Custom tag';
        custom.setAttribute('aria-label',`Custom tag for employee ${index+1}`);
        const add = element('button','Add'); add.type='button';
        add.setAttribute('aria-label',`Add custom tag for employee ${index+1}`);
        function renderChips() {
          chips.replaceChildren(...(employee.tags || []).map(tag=>{
            const chip = element('button',`${tag} ×`,'employee-tag-chip'); chip.type='button';
            chip.setAttribute('aria-label',`Remove ${tag} tag from employee ${index+1}`);
            chip.addEventListener('click',()=>{employee.tags=employee.tags.filter(value=>value!==tag);renderChips();});
            return chip;
          }));
        }
        function addTag(value) {
          const tag = value.trim();
          if (!tag) return;
          const current = employee.tags || [];
          if (current.some(existing=>existing.toLowerCase()===tag.toLowerCase())) return;
          if (current.length>=8 || tag.length>40 || /[\u0000-\u001f]/.test(tag)) {
            byId('employee-error').textContent='Use up to 8 tags per employee, with 1–40 characters each.'; return;
          }
          employee.tags=[...current,tag]; byId('employee-error').textContent=''; custom.value=''; renderChips();
        }
        choices.addEventListener('change',()=>{addTag(choices.value);choices.value='';});
        add.addEventListener('click',()=>addTag(custom.value));
        custom.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();addTag(custom.value);}});
        renderChips(); tags.append(chips,choices,custom,add);
        row.append(name,color,enabled,order,tags); return row;
      }));
    }
    function moveEmployee(index,offset) {
      const destination=index+offset;
      if (destination<0 || destination>=employeeDraft.length) return;
      const [employee]=employeeDraft.splice(index,1);
      employeeDraft.splice(destination,0,employee);
      renderEmployees();
      const row=byId('employee-list').querySelector(`[data-employee-id="${employee.id}"]`);
      const button=row.querySelector(`button[data-move="${offset}"]`);
      (button.disabled ? row : button).focus();
    }
    function openEmployees() {
      employeeDraft = JSON.parse(JSON.stringify(state.employees));
      byId('employee-error').textContent = '';
      renderEmployees(); byId('employee-dialog').showModal();
    }
    function addEmployee() {
      let number = Math.max(0,...employeeDraft.map(employee=>Number(employee.id.replace(/^E/,''))||0))+1;
      while (employeeDraft.some(employee=>employee.id===`E${String(number).padStart(3,'0')}`)) number++;
      employeeDraft.push({id:`E${String(number).padStart(3,'0')}`,name:'',color:'#ffffff',active:true,tags:[]});
      renderEmployees();
      byId('employee-list').lastElementChild.querySelector('input').focus();
    }
    function applyEmployees(event) {
      event.preventDefault();
      const names = employeeDraft.map(employee=>employee.name.trim().toLowerCase());
      if (names.some(name=>!name) || new Set(names).size!==names.length) {
        byId('employee-error').textContent = 'Give every employee a different, nonempty name.'; return;
      }
      state.employees = employeeDraft.map(employee=>({...employee,name:employee.name.trim(),tags:employee.tags || []}));
      byId('employee-dialog').close(); markDirty(); renderAll();
    }
    function renderHoursDraft() {
      byId('hours-list').replaceChildren(...hoursDraft.map((hours,day)=>{
        const row = element('tr'); cell(row,'th',Oodles.DAY_NAMES[day]);
        const nextDay = element('span','Next day','next-day');
        const updateNextDay = ()=>{nextDay.hidden=hours.close > hours.open;};
        for (const part of ['open','close']) {
          const td = cell(row,'td');
          const select = element('select'); select.dataset.day=day; select.dataset.part=part;
          select.setAttribute('aria-label',`${Oodles.DAY_NAMES[day]} ${part==='open'?'opening':'CLOSE'} time`);
          const choices = Array.from({length:96},(_,index)=>`${String(Math.floor(index/4)).padStart(2,'0')}:${String(index%4*15).padStart(2,'0')}`);
          if (!choices.includes(hours[part])) choices.push(hours[part]);
          for (const value of choices.sort()) {const option=element('option',value);option.value=value;select.append(option);}
          select.value=hours[part];
          select.addEventListener('change',()=>{hours[part]=select.value;updateNextDay();});
          td.append(select);
          if (part==='close') td.append(nextDay);
        }
        updateNextDay(); return row;
      }));
    }
    function loadHoursDraft() {
      const monday=Oodles.mondayOf(byId('hours-effective').value || state.settings.week);
      byId('hours-effective').value=monday;
      hoursDraft=Array.from({length:7},(_,day)=>({...Oodles.hoursFor(Oodles.addDays(monday,day),state.businessHours)}));
      renderHoursDraft();
    }
    function openHours() {
      byId('hours-effective').value=state.settings.week;
      byId('hours-error').textContent='';
      loadHoursDraft(); byId('hours-dialog').showModal();
    }
    function applyHours(event) {
      event.preventDefault();
      const effectiveFrom=byId('hours-effective').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) || effectiveFrom<'1900-01-01' || Oodles.dayIndex(effectiveFrom)!==0 ||
          hoursDraft.some(day=>![day.open,day.close].every(time=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)))) {
        byId('hours-error').textContent='Choose a Monday and a valid opening and CLOSE time for every day.';return;
      }
      state.businessHours=[...(state.businessHours || Oodles.defaultBusinessHours()).filter(rule=>rule.effectiveFrom!==effectiveFrom),
        {effectiveFrom,days:hoursDraft.map(day=>({...day}))}].sort((a,b)=>a.effectiveFrom.localeCompare(b.effectiveFrom));
      byId('hours-dialog').close();markDirty();renderAll();
      notify(`Opening hours updated from ${Oodles.shortDate(effectiveFrom)}.`);
    }
    function downloadBlob(blob, filename) {
      const url = URL.createObjectURL(blob);
      const link = element('a'); link.href=url; link.download=filename;
      document.body.append(link); link.click(); link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    }
    async function downloadPayrollXlsx() {
      const button = byId('payroll-xlsx');
      button.disabled = true;
      try {
        if (!await saveApp()) {
          notify('Save your changes successfully before exporting payroll.');
          return;
        }
        const dates = Oodles.periodDates(state.settings.month,state.settings.half);
        const summary = Oodles.summarise(state,dates);
        if (summary.error) {
          notify('Correct the shifts marked CHECK before exporting payroll.');
          return;
        }
        const response = await apiFetch('payroll.xlsx',{
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({month:state.settings.month,half:state.settings.half,revision:serverRevision})
        });
        if (!response.ok) {
          const result = await response.json();
          if (response.status === 409) showSaveError(result.error,true);
          throw new Error(result.error || 'Could not export payroll.');
        }
        downloadBlob(await response.blob(),`Payroll ${dates[0]} to ${dates.at(-1)}.xlsx`);
      } catch (error) {
        notify(error.message);
      } finally { button.disabled = false; }
    }
    function renderWeeklyCanvas() {
      const dates = weeklyDates();
      const summary = Oodles.summarise(state,dates);
      const coverage=state.employees.length?coverageWeekModel():null;
      const widths = [285,...Array(7).fill(145),92];
      const headerHeight=30, rowHeight=39, footerHeight=39, coverageAxisHeight=32, coverageGap=16;
      const width=widths.reduce((sum,value)=>sum+value,0);
      const height=headerHeight*2+summary.rows.length*rowHeight+footerHeight+
        (coverage?coverageGap+coverageAxisHeight+coverage.roles.reduce((sum,role)=>sum+role.height,0):0);
      const canvas=document.createElement('canvas'); canvas.width=width*2; canvas.height=height*2;
      const ctx=canvas.getContext('2d');
      if (!ctx) throw new Error('Could not create the weekly image. Please try again.');
      ctx.scale(2,2); ctx.fillStyle='#ffffff'; ctx.fillRect(0,0,width,height);
      function draw(x,y,w,h,text,fill,bold=false,textColor='#111111') {
        ctx.fillStyle=fill; ctx.fillRect(x,y,w,h);
        ctx.strokeStyle='#222222'; ctx.lineWidth=1; ctx.strokeRect(x+.5,y+.5,w-1,h-1);
        ctx.fillStyle=textColor; ctx.textAlign='center'; ctx.textBaseline='middle';
        let size=16; ctx.font=`${bold?'bold ':''}${size}px Arial`;
        while(ctx.measureText(text).width>w-12 && size>11) { size--; ctx.font=`${bold?'bold ':''}${size}px Arial`; }
        ctx.fillText(text,x+w/2,y+h/2);
      }
      draw(0,0,widths[0],headerHeight*2,'Employee','#aacce8',true);
      let x=widths[0];
      dates.forEach((date,index)=>{
        draw(x,0,widths[index+1],headerHeight,Oodles.shortDate(date),'#aacce8',true);
        draw(x,headerHeight,widths[index+1],headerHeight,Oodles.DAY_NAMES[index],'#f0cfea',true); x+=widths[index+1];
      });
      draw(x,0,widths[8],headerHeight*2,'TOTAL','#dcf2d0',true);
      summary.rows.forEach((record,index)=>{
        const y=headerHeight*2+index*rowHeight; let x=0;
        draw(x,y,widths[0],rowHeight,record.employee.name,record.employee.color,true,Oodles.textColor(record.employee.color)); x+=widths[0];
        record.shifts.forEach((shift,day)=>{draw(x,y,widths[day+1],rowHeight,shift.label,shift.error?'#ffe9e9':record.employee.color,false,Oodles.textColor(record.employee.color)); x+=widths[day+1];});
        draw(x,y,widths[8],rowHeight,record.error?'CHECK':Oodles.hoursLabel(record.minutes),'#dcf2d0',true);
      });
      const y=headerHeight*2+summary.rows.length*rowHeight; x=0;
      draw(x,y,widths[0],footerHeight,'TOTAL','#bfe6f2',true); x+=widths[0];
      summary.daily.forEach((day,index)=>{draw(x,y,widths[index+1],footerHeight,day.error?'CHECK':Oodles.hoursLabel(day.minutes),'#bfe6f2',true);x+=widths[index+1];});
      draw(x,y,widths[8],footerHeight,summary.error?'CHECK':Oodles.hoursLabel(summary.minutes),'#bfe6f2',true);
      if (coverage) {
        let coverageY=y+footerHeight+coverageGap;
        draw(0,coverageY,widths[0],coverageAxisHeight,'Time coverage','#ffffff',true);
        let dayX=widths[0];
        coverage.days.forEach((day,index)=>{
          const w=widths[index+1];
          draw(dayX,coverageY,w,coverageAxisHeight,'','#ffffff');
          const middle=Math.round((day.open+day.close)/120)*60;
          const ticks=[day.open,...(middle>day.open && middle<day.close?[middle]:[]),day.close];
          ctx.font='10px Arial';ctx.fillStyle='#5a6b79';ctx.textBaseline='middle';
          for (const minute of ticks) {
            ctx.textAlign=minute===coverage.first?'left':minute===coverage.last?'right':'center';
            ctx.fillText(`${coverageClock(minute)}${minute>=1440?' +1':''}`,
              dayX+6+(w-12)*coverage.position(minute)/100,coverageY+coverageAxisHeight/2);
          }
          dayX+=w;
        });
        draw(dayX,coverageY,widths[8],coverageAxisHeight,'','#ffffff');
        coverageY+=coverageAxisHeight;
        for (const role of coverage.roles) {
          draw(0,coverageY,widths[0],role.height,role.label,'#ffffff');dayX=widths[0];
          coverage.days.forEach((day,index)=>{
            const w=widths[index+1];
            draw(dayX,coverageY,w,role.height,'','#ffffff');
            role.days[index].lanes.forEach((records,laneIndex)=>{
              for (const record of records) {
                const barX=dayX+6+(w-12)*coverage.position(record.start)/100+1;
                const barWidth=Math.max(1,(w-12)*(coverage.position(record.end)-coverage.position(record.start))/100-2);
                ctx.fillStyle=coverage.frontOnlyIds.has(record.employee.id)?'#dc2626':'#475569';
                ctx.beginPath();ctx.roundRect(barX,coverageY+12+laneIndex*18,barWidth,6,Math.min(3,barWidth/2));ctx.fill();
              }
            });
            dayX+=w;
          });
          draw(dayX,coverageY,widths[8],role.height,'','#ffffff');coverageY+=role.height;
        }
      }
      return canvas;
    }
    function weeklyImageBlob() {
      return new Promise((resolve,reject)=>{
        renderWeeklyCanvas().toBlob(blob=>{
          if (blob) resolve(blob);
          else reject(new Error('Could not create the weekly image. Please try again.'));
        },'image/png');
      });
    }
    async function downloadWeeklyImage() {
      const monday=state.settings.week;
      try { downloadBlob(await weeklyImageBlob(),`Weekly schedule ${monday}.png`); }
      catch { notify('Could not create the weekly image. Please try again.'); }
    }
    async function copyWeeklyImage() {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        notify('Image copying is not available here. Use Download weekly image instead.');
        return;
      }
      const button=byId('copy-weekly-image');
      button.disabled=true;
      try {
        const image=weeklyImageBlob();
        // A refused clipboard request may finish before it consumes the image promise.
        image.catch(()=>{});
        // Start the write during the click; Safari accepts deferred PNG encoding this way.
        await navigator.clipboard.write([new ClipboardItem({'image/png':image})]);
        notify('Weekly schedule copied. You can paste it now.');
      } catch {
        notify('Could not copy the image. Allow clipboard access and try again, or use Download weekly image.');
      } finally { button.disabled=false; }
    }
    byId('previous-week').addEventListener('click',()=>selectWeek(Oodles.addDays(state.settings.week,-7)));
    byId('next-week').addEventListener('click',()=>selectWeek(Oodles.addDays(state.settings.week,7)));
    byId('week-input').addEventListener('change',event=>{if(event.target.value)selectWeek(event.target.value);else event.target.value=state.settings.week;});
    byId('copy-week').addEventListener('click',copyPreviousWeek);
    byId('payroll-month').addEventListener('change',event=>{if(event.target.value){state.settings.month=event.target.value;markDirty();renderPayroll();}else event.target.value=state.settings.month;});
    byId('payroll-half').addEventListener('change',event=>{state.settings.half=event.target.value;markDirty();renderPayroll();});
    byId('employees-button').addEventListener('click',openEmployees);
    byId('hours-button').addEventListener('click',openHours);
    byId('coverage-tag').addEventListener('change',renderCoverage);
    byId('hours-effective').addEventListener('change',loadHoursDraft);
    byId('hours-form').addEventListener('submit',applyHours);
    byId('cancel-hours').addEventListener('click',()=>byId('hours-dialog').close());
    byId('add-employee').addEventListener('click',addEmployee);
    byId('cancel-employees').addEventListener('click',()=>byId('employee-dialog').close());
    byId('employee-form').addEventListener('submit',applyEmployees);
    byId('save-button').addEventListener('click',saveApp);
    byId('payroll-xlsx').addEventListener('click',downloadPayrollXlsx);
    byId('weekly-image').addEventListener('click',downloadWeeklyImage);
    byId('copy-weekly-image').addEventListener('click',copyWeeklyImage);
    byId('print-week').addEventListener('click',()=>window.print());
    window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
    byId('retry-save').addEventListener('click',saveApp);
    byId('backup-unsaved').addEventListener('click',()=>downloadBlob(new Blob([JSON.stringify(state,null,2)],{type:'application/json'}),'Oodles unsaved changes.json'));
    byId('reload-data').addEventListener('click',()=>{
      if (dirty && !confirm('Reload the saved data? Back up your unsaved changes first.')) return;
      dirty = false;
      location.reload();
    });
    document.addEventListener('visibilitychange',()=>{if(document.hidden && dirty)saveApp();});
    byId('employees-button').disabled = false;
    byId('hours-button').disabled = !supportsManagement;
    byId('save-button').disabled = false;
    byId('startup-message').hidden = true;
    byId('app-main').hidden = false;
    byId('login-panel').hidden = true;
    byId('sign-out').hidden = false;
    resumeAfterLogin = async () => {
      completeLogin();
      byId('app-main').hidden = false;
      byId('employees-button').disabled = false;
      byId('hours-button').disabled = !supportsManagement;
      byId('save-button').disabled = false;
      byId('sign-out').hidden = false;
      byId('header-actions').hidden = false;
      if (dirty) await saveApp();
    };
    byId('sign-out').addEventListener('click',async()=>{
      if (!await saveApp()) { notify('Keep this window open until your pending changes have saved.'); return; }
      sessionStorage.removeItem(tokenKey());
      accessToken = '';
      byId('header-actions').hidden = true;
      location.reload();
    });
    byId('download-backup').addEventListener('click',()=>downloadBlob(new Blob([JSON.stringify(state,null,2)],{type:'application/json'}),`Oodles backup ${state.settings.week}.json`));
    for (const id of ['import-data','import-initial']) byId(id).addEventListener('click',()=>byId('import-file').click());
    byId('import-file').addEventListener('change',async event=>{
      const file = event.target.files[0];
      event.target.value = '';
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) { notify('Choose a backup smaller than 25 MB.'); return; }
      try {
        if (!await saveApp()) { notify('Save your pending changes before importing a backup.'); return; }
        let text = await file.text();
        if (/\.html?$/i.test(file.name)) {
          const parsed = new DOMParser().parseFromString(text,'text/html');
          text = parsed.getElementById('app-data')?.textContent || '';
        }
        const response = await apiFetch('validate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:JSON.parse(text)})});
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'This backup could not be opened.');
        if (!confirm(`Import ${result.data.employees.length} employees and their schedules?${state.employees.length ? ' This replaces the saved scheduling data.' : ''}`)) return;
        const imported=result.data;
        imported.businessHours ||= JSON.parse(JSON.stringify(state.businessHours || Oodles.defaultBusinessHours()));
        imported.employees=imported.employees.map(employee=>({...employee,
          active:employee.active ?? state.employees.find(existing=>existing.id===employee.id)?.active ?? true,
          tags:employee.tags ?? state.employees.find(existing=>existing.id===employee.id)?.tags ?? []}));
        state = imported;
        markDirty(); renderAll();
        if (await saveApp()) notify('Scheduling data imported and saved.');
      } catch (error) { notify(error instanceof SyntaxError ? 'Choose an Oodles JSON backup or a saved scheduling HTML file.' : error.message); }
    });
    markSaved('All changes saved');
    renderAll();
    byId('header-actions').hidden = false;
    completeLogin();
    }


async function boot() {
  try {
    useServer(window.OODLES_CONFIG?.serverUrl);
    if (accessToken) await openApp(); else showLogin();
  } catch {
    showLogin('Oodles is temporarily unavailable. Please try again later.');
    document.getElementById('login-button').disabled = true;
  }
}
boot();
