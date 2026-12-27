const Oodles = (() => {
      const DAY_NAMES = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
      const dateValue = iso => new Date(`${iso}T12:00:00Z`);
      function addDays(iso, count) {
        const date = dateValue(iso);
        date.setUTCDate(date.getUTCDate() + count);
        return date.toISOString().slice(0,10);
      }
      function mondayOf(iso) {
        const offset = (dateValue(iso).getUTCDay() + 6) % 7;
        return addDays(iso, -offset);
      }
      function dayIndex(iso) { return (dateValue(iso).getUTCDay() + 6) % 7; }
      function defaultBusinessHours() {
        return [{effectiveFrom:'1900-01-01',days:DAY_NAMES.map((_,day)=>({open:'11:00',close:[4,5].includes(day)?'02:30':'23:30'}))}];
      }
      function hoursFor(iso, rules) {
        let selected = defaultBusinessHours()[0];
        for (const rule of rules || []) if (rule.effectiveFrom <= iso && rule.effectiveFrom >= selected.effectiveFrom) selected = rule;
        return selected.days[dayIndex(iso)];
      }
      function openingMinutes(iso, rules) { return clockMinutes(hoursFor(iso,rules).open); }
      function closingMinutes(iso, rules) {
        const close = clockMinutes(hoursFor(iso,rules).close);
        return close <= openingMinutes(iso,rules) ? close + 1440 : close;
      }
      function clockMinutes(time) {
        if (!/^\d{2}:\d{2}$/.test(time)) return NaN;
        const [hour, minute] = time.split(':').map(Number);
        return hour < 24 && minute < 60 ? hour * 60 + minute : NaN;
      }
      function operatingMinutes(time, date, rules) {
        const minutes = clockMinutes(time);
        return minutes < openingMinutes(date,rules) ? minutes + 1440 : minutes;
      }
      function shiftStats(shift, date, rules) {
        if (!shift || (!shift.start && !shift.end)) return {minutes:0, empty:true, error:''};
        if (!shift.start || !shift.end) return {minutes:0, empty:false, error:'Select both Start and End'};
        const start = operatingMinutes(shift.start,date,rules);
        const end = shift.end === 'CLOSE' ? closingMinutes(date,rules) : operatingMinutes(shift.end,date,rules);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= closingMinutes(date,rules) || end > closingMinutes(date,rules) || end <= start) {
          return {minutes:0, empty:false, error:'End must follow Start within opening hours'};
        }
        return {minutes:end - start, empty:false, error:''};
      }
      function shiftAt(state, date, employeeId) {
        return state.weeks[mondayOf(date)]?.[employeeId]?.[dayIndex(date)] || {start:'',end:''};
      }
      function formatClock(time) {
        if (time === 'CLOSE') return 'CLOSE';
        const minutes = clockMinutes(time);
        if (!Number.isFinite(minutes)) return '';
        const hour = Math.floor(minutes / 60) % 12 || 12;
        return `${hour}${minutes % 60 ? ':' + String(minutes % 60).padStart(2,'0') : ''}`;
      }
      function shiftLabel(shift, date, rules) {
        const stats = shiftStats(shift,date,rules);
        if (stats.empty) return '';
        if (stats.error) return 'CHECK';
        return `${formatClock(shift.start)} TO ${formatClock(shift.end)}`;
      }
      function hoursLabel(minutes) {
        return new Intl.NumberFormat('en-CA',{maximumFractionDigits:2}).format(minutes / 60);
      }
      function shortDate(iso) {
        return new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',timeZone:'UTC'}).format(dateValue(iso)).replace(' ','-');
      }
      function periodDates(month, half) {
        const [year, number] = month.split('-').map(Number);
        const first = half === '1' ? 1 : 16;
        const last = half === '1' ? 15 : new Date(Date.UTC(year,number,0)).getUTCDate();
        return Array.from({length:last-first+1},(_,index)=>`${month}-${String(first+index).padStart(2,'0')}`);
      }
      function summarise(state, dates) {
        const daily = dates.map(()=>({minutes:0,error:false}));
        const rows = visibleEmployees(state,dates).map(employee => {
          const shifts = dates.map((date,index) => {
            const shift = shiftAt(state,date,employee.id);
            const stats = shiftStats(shift,date,state.businessHours);
            daily[index].minutes += stats.minutes;
            daily[index].error ||= Boolean(stats.error);
            return {date,shift,...stats,label:shiftLabel(shift,date,state.businessHours)};
          });
          return {employee,shifts,minutes:shifts.reduce((sum,shift)=>sum+shift.minutes,0),error:shifts.some(shift=>shift.error)};
        });
        return {rows,daily,minutes:daily.reduce((sum,day)=>sum+day.minutes,0),error:daily.some(day=>day.error)};
      }
      function visibleEmployees(state, dates) {
        return state.employees.filter(employee=>employee.active !== false || dates.some(date=>{
          const shift=shiftAt(state,date,employee.id); return shift.start || shift.end;
        }));
      }
      function timeChoices(date, end, rules) {
        const close = closingMinutes(date,rules), open = openingMinutes(date,rules);
        const result = [];
        for (let minute=open+(end?30:0); minute<close; minute+=30) {
          result.push(`${String(Math.floor(minute/60)%24).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`);
        }
        if (end) result.push(`${String(Math.floor(close/60)%24).padStart(2,'0')}:${String(close%60).padStart(2,'0')}`,'CLOSE');
        return result;
      }
      function coverageFor(state, date, tag = '') {
        const open = openingMinutes(date,state.businessHours), close = closingMinutes(date,state.businessHours);
        const shifts = [];
        let invalid = 0;
        for (const employee of state.employees) {
          if (tag && !(employee.tags || []).some(value=>value.toLowerCase() === tag.toLowerCase())) continue;
          const shift = shiftAt(state,date,employee.id), stats = shiftStats(shift,date,state.businessHours);
          if (stats.error) { invalid++; continue; }
          if (stats.empty) continue;
          const start = operatingMinutes(shift.start,date,state.businessHours);
          shifts.push({employee,shift,start,end:start+stats.minutes,label:shiftLabel(shift,date,state.businessHours)});
        }
        const boundaries = [...new Set([open,close,...shifts.flatMap(shift=>[shift.start,shift.end])])].sort((a,b)=>a-b);
        const segments = boundaries.slice(0,-1).map((start,index)=>({start,end:boundaries[index+1],
          count:shifts.filter(shift=>shift.start <= start && shift.end > start).length}));
        return {date,open,close,shifts,segments,invalid,peak:Math.max(0,...segments.map(segment=>segment.count)),
          uncoveredMinutes:segments.filter(segment=>!segment.count).reduce((sum,segment)=>sum+segment.end-segment.start,0)};
      }
      function textColor(color) {
        const values = [1,3,5].map(index=>parseInt(color.slice(index,index+2),16));
        return values[0]*.299+values[1]*.587+values[2]*.114 < 130 ? '#ffffff' : '#111111';
      }
      return {DAY_NAMES,addDays,mondayOf,dayIndex,defaultBusinessHours,hoursFor,openingMinutes,closingMinutes,shiftStats,shiftAt,shiftLabel,formatClock,hoursLabel,shortDate,periodDates,summarise,visibleEmployees,timeChoices,coverageFor,textColor};
    })();
if (typeof module !== 'undefined' && module.exports) module.exports = Oodles;
