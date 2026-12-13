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
      function closingMinutes(iso) { return [4,5].includes(dayIndex(iso)) ? 1590 : 1410; }
      function clockMinutes(time) {
        if (!/^\d{2}:\d{2}$/.test(time)) return NaN;
        const [hour, minute] = time.split(':').map(Number);
        return hour < 24 && minute < 60 ? hour * 60 + minute : NaN;
      }
      function operatingMinutes(time) {
        const minutes = clockMinutes(time);
        return minutes < 660 ? minutes + 1440 : minutes;
      }
      function shiftStats(shift, date) {
        if (!shift || (!shift.start && !shift.end)) return {minutes:0, empty:true, error:''};
        if (!shift.start || !shift.end) return {minutes:0, empty:false, error:'Select both Start and End'};
        const start = operatingMinutes(shift.start);
        const end = shift.end === 'CLOSE' ? closingMinutes(date) : operatingMinutes(shift.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= closingMinutes(date) || end > closingMinutes(date) || end <= start) {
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
      function shiftLabel(shift, date) {
        const stats = shiftStats(shift,date);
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
        const rows = state.employees.map(employee => {
          const shifts = dates.map((date,index) => {
            const shift = shiftAt(state,date,employee.id);
            const stats = shiftStats(shift,date);
            daily[index].minutes += stats.minutes;
            daily[index].error ||= Boolean(stats.error);
            return {date,shift,...stats,label:shiftLabel(shift,date)};
          });
          return {employee,shifts,minutes:shifts.reduce((sum,shift)=>sum+shift.minutes,0),error:shifts.some(shift=>shift.error)};
        });
        return {rows,daily,minutes:daily.reduce((sum,day)=>sum+day.minutes,0),error:daily.some(day=>day.error)};
      }
      function timeChoices(date, end) {
        const close = closingMinutes(date);
        const result = [];
        for (let minute=end?690:660; minute<=close-(end?0:30); minute+=30) {
          result.push(`${String(Math.floor(minute/60)%24).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`);
        }
        if (end) result.push('CLOSE');
        return result;
      }
      function textColor(color) {
        const values = [1,3,5].map(index=>parseInt(color.slice(index,index+2),16));
        return values[0]*.299+values[1]*.587+values[2]*.114 < 130 ? '#ffffff' : '#111111';
      }
      return {DAY_NAMES,addDays,mondayOf,dayIndex,closingMinutes,shiftStats,shiftAt,shiftLabel,hoursLabel,shortDate,periodDates,summarise,timeChoices,textColor};
    })();
if (typeof module !== 'undefined' && module.exports) module.exports = Oodles;
