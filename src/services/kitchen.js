import {timeLabel} from "./order-scheduling.js";

const columns=[["accepted","Por preparar",["accepted"]],["preparing","En preparación",["preparing"]],["ready","Listos",["ready","delivery_requested","courier_assigned"]]];
const minute=60000;

// Orders already presented, as the kitchen needs them: the first one is the first one due.
export function kitchenBoard(orders,now=Date.now()){
  const cards=orders.map(order=>{
    const created=new Date(order.created_at).getTime(),due=order.estimated_for||order.scheduled_for;
    const minutes=due?Math.round((new Date(due).getTime()-now)/minute):null;
    return {...order,sortKey:due?new Date(due).getTime():created,dueLabel:timeLabel(due),
      minutes,waited:Math.max(0,Math.floor((now-created)/minute)),late:minutes!==null&&minutes<0,
      waitLabel:minutes===null?`Hace ${Math.max(0,Math.floor((now-created)/minute))} min`:minutes<0?`${-minutes} min tarde`:minutes<90?`Faltan ${minutes} min`:""};
  }).sort((a,b)=>a.sortKey-b.sortKey||Number(a.id)-Number(b.id));
  const incoming=cards.filter(order=>order.status==="new"&&!order.awaitingPayment);
  return {incoming,columns:columns.map(([key,title,states])=>{
    const list=cards.filter(order=>states.includes(order.status));
    return {key,title,orders:list,count:list.length};
  })};
}
