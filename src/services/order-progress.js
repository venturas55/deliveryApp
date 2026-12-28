import {httpError} from "./http-error.js";

const step={new:0,accepted:1,preparing:1,ready:2,delivery_requested:2,courier_assigned:2,out_for_delivery:3,delivered:4};
export const etaOptions=[20,30,45,60];

// Steps shown to the customer. Cancelled orders have none.
export function orderProgress(order){
  if(step[order.status]===undefined)return null;
  const pickup=order.delivery_method==="pickup";
  const labels=pickup?["Recibido","En cocina","Listo para recoger","Recogido"]:["Recibido","En cocina","Listo","En camino","Entregado"];
  const current=order.status==="delivered"?labels.length-1:step[order.status];
  return labels.map((label,index)=>({label,done:index<current||order.status==="delivered",current:index===current}));
}

// Stored in UTC, like scheduled_for.
export function parseEstimate(minutes,now=Date.now()){
  if(minutes===undefined||minutes===null||minutes==="")return null;
  const value=Number(minutes);
  if(!Number.isInteger(value)||value<5||value>180)throw httpError(400,"El tiempo estimado debe estar entre 5 y 180 minutos");
  return new Date(now+value*60000).toISOString().slice(0,19).replace("T"," ");
}

export function parseCancelReason(body={}){
  const reason=[body.reason_text,body.reason].find(value=>typeof value==="string"&&value.trim())?.trim()||null;
  if(reason&&reason.length>200)throw httpError(400,"El motivo admite como máximo 200 caracteres");
  return reason;
}
