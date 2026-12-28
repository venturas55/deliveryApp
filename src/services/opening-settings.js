import {transaction} from "../db.js";
import {httpError} from "./http-error.js";
import {localDay,localMinutes} from "./order-scheduling.js";
import {addDays,dayNames,minutesOf,readOpening} from "./opening-hours.js";

function parseDays(body){
  const days={};
  for(let day=0;day<7;day++){
    const shifts=[];
    for(const number of [1,2]){
      const from=String(body[`d${day}_from${number}`]||""),to=String(body[`d${day}_to${number}`]||"");
      if(!from&&!to)continue;
      if(![from,to].every(time=>/^([01]\d|2[0-3]):[0-5]\d$/.test(time))||from===to)
        throw httpError(400,`Revisa las horas del ${dayNames[day]}: cada turno necesita apertura y cierre`);
      const previous=shifts.at(-1);
      if(previous&&(minutesOf(previous[1])<=minutesOf(previous[0])||minutesOf(from)<minutesOf(previous[1])))
        throw httpError(400,`Los turnos del ${dayNames[day]} se solapan`);
      shifts.push([from,to]);
    }
    days[day]=shifts;
  }
  if(!Object.values(days).some(shifts=>shifts.length))throw httpError(400,"Añade al menos un turno o desactiva el horario");
  return days;
}
const change=(restaurantId,edit)=>transaction(async connection=>{
  const [row]=await connection.query("SELECT opening_json FROM restaurants WHERE id=? FOR UPDATE",[restaurantId]);
  if(!row)throw httpError(404,"Restaurante no encontrado");
  await connection.query("UPDATE restaurants SET opening_json=? WHERE id=?",[JSON.stringify(edit(readOpening(row))),restaurantId]);
});

export function saveHours(restaurantId,body={}){
  const days=body.enabled==="1"?parseDays(body):null;
  return change(restaurantId,opening=>({...opening,days}));
}
export function addClosedDay(restaurantId,day,now=new Date()){
  const today=localDay(now);
  if(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day)||Number.isNaN(Date.parse(day))||addDays(day,0)!==day||day<today||day>addDays(today,730))
    throw httpError(400,"Elige una fecha a partir de hoy");
  return change(restaurantId,opening=>({...opening,closed:[...new Set([...opening.closed.filter(item=>item>=addDays(today,-1)),day])].sort()}));
}
export const removeClosedDay=(restaurantId,day)=>change(restaurantId,opening=>({...opening,closed:opening.closed.filter(item=>item!==day)}));

export function pauseOrders(restaurantId,time,now=new Date()){
  if(!["30","60","today","off"].includes(String(time)))throw httpError(400,"Duración de la pausa no válida");
  let pausedUntil=null;
  if(time==="today"){
    const minute=60000;
    let end=Math.ceil(now.getTime()/minute)*minute+(1440-localMinutes(now))*minute;
    // Days with a clock change last 23 or 25 hours.
    while(localDay(new Date(end))===localDay(now))end+=30*minute;
    while(localDay(new Date(end-minute))!==localDay(now))end-=minute;
    pausedUntil=new Date(end).toISOString();
  }else if(time!=="off")pausedUntil=new Date(now.getTime()+Number(time)*60000).toISOString();
  return change(restaurantId,opening=>({...opening,pausedUntil}));
}
