import {httpError} from "./http-error.js";
import {localDay,localMinutes,orderTimeSlots,timeLabel} from "./order-scheduling.js";

// opening_json: {days:{"0".."6":[["13:00","16:00"],…]}|null,closed:["2026-12-31",…],pausedUntil:ISO|null}
// Day 0 is Sunday. A shift ending at or before its start ends the next day. Without days there is no timetable.
export const dayNames=["domingo","lunes","martes","miércoles","jueves","viernes","sábado"];
const schemaDays=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
export const minutesOf=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
export const addDays=(day,count)=>new Date(Date.parse(day+"T00:00:00Z")+count*86400000).toISOString().slice(0,10);
const weekday=day=>new Date(day+"T00:00:00Z").getUTCDay();

export function readOpening(restaurant){
  let value={};
  try{value=JSON.parse(restaurant?.opening_json||"{}")||{}}catch{/* no timetable */}
  return {days:value.days||null,closed:value.closed||[],pausedUntil:value.pausedUntil||null};
}
const shiftsOn=(opening,day)=>opening.closed.includes(day)?[]:opening.days[weekday(day)]||[];

function inShift(opening,date){
  if(!opening.days)return true;
  const day=localDay(date),minute=localMinutes(date);
  return shiftsOn(opening,day).some(([from,to])=>minute>=minutesOf(from)&&(minutesOf(to)<=minutesOf(from)||minute<minutesOf(to)))
    ||shiftsOn(opening,addDays(day,-1)).some(([from,to])=>minutesOf(to)<=minutesOf(from)&&minute<minutesOf(to));
}
const isPaused=(opening,date)=>!!opening.pausedUntil&&date.getTime()<Date.parse(opening.pausedUntil);
export const acceptsOrdersAt=(opening,date)=>!isPaused(opening,date)&&inShift(opening,date);

function nextOpening(opening,now){
  const base=isPaused(opening,now)?new Date(opening.pausedUntil):now,today=localDay(now),first=localDay(base);
  const name=day=>day===today?"hoy":day===addDays(today,1)?"mañana":`el ${dayNames[weekday(day)]}`;
  if(inShift(opening,base))return `${name(first)} a las ${timeLabel(base)}`;
  for(let offset=0;offset<8;offset++){
    const day=addDays(first,offset);
    const shift=shiftsOn(opening,day).find(([from])=>offset||minutesOf(from)>localMinutes(base));
    if(shift)return `${name(day)} a las ${shift[0]}`;
  }
  return null;
}

export function openingStatus(restaurant,now=new Date()){
  const opening=readOpening(restaurant),paused=isPaused(opening,now),open=acceptsOrdersAt(opening,now);
  const next=open?null:nextOpening(opening,now);
  return {open,paused,next,message:open?null:`${paused?"Ahora no aceptamos pedidos.":"Cerrado ahora."}${next?` ${paused?"Volvemos":"Abrimos"} ${next}.`:""}`};
}
export function openTimeSlots(restaurant,now=new Date()){
  const opening=readOpening(restaurant);
  return orderTimeSlots(now).filter(slot=>acceptsOrdersAt(opening,new Date(slot.value)));
}
export function requireOpen(restaurant,scheduled,now=new Date()){
  const status=openingStatus(restaurant,now);
  if(!scheduled&&!status.open)
    throw httpError(422,status.message+(openTimeSlots(restaurant,now).length?" Puedes elegir una hora para hoy.":""));
}

export function weekHours(restaurant){
  const {days}=readOpening(restaurant);
  if(!days)return null;
  return [1,2,3,4,5,6,0].map(day=>({day,name:dayNames[day][0].toUpperCase()+dayNames[day].slice(1),shifts:days[day]||[],
    label:(days[day]||[]).map(([from,to])=>`${from}–${to}`).join(" y ")||"Cerrado"}));
}
export function openingSchema(restaurant){
  const {days}=readOpening(restaurant);
  if(!days)return null;
  return Object.entries(days).flatMap(([day,shifts])=>shifts.map(([opens,closes])=>({"@type":"OpeningHoursSpecification",dayOfWeek:schemaDays[day],opens,closes})));
}
