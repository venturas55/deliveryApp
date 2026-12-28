import {query} from "../db.js";
import {httpError} from "./http-error.js";
import {timeLabel} from "./order-scheduling.js";

// Notices live in the order itself: orders.customer_seen_stage keeps the last one the customer has seen.
const messages={accepted:"El restaurante ha aceptado tu pedido.",ready:"Tu pedido está listo para recoger.",
  out_for_delivery:"Tu pedido va en camino.",cancelled:"El restaurante ha cancelado tu pedido."};

// Kitchen steps and the search for a courier are not worth interrupting the customer.
export function noticeStage({status,delivery_method}){
  if(status==="ready"&&delivery_method==="pickup")return "ready";
  if(["accepted","preparing","ready","delivery_requested","courier_assigned"].includes(status))return "accepted";
  return messages[status]?status:null;
}

export async function customerNotices(customerId){
  const orders=await query(`SELECT id,status,delivery_method,cancel_reason,customer_seen_stage,DATE_FORMAT(estimated_for,'%Y-%m-%dT%H:%i:%sZ') AS estimated_for
    FROM orders WHERE customer_id=? AND status NOT IN ('new','delivered') AND updated_at>=NOW()-INTERVAL 1 DAY ORDER BY id DESC LIMIT 20`,[customerId]);
  return orders.flatMap(order=>{
    const stage=noticeStage(order);
    if(!stage||stage===order.customer_seen_stage)return [];
    const estimated_for=stage==="accepted"?order.estimated_for:null;
    return [{order_id:String(order.id),stage,message:messages[stage],delivery_method:order.delivery_method,
      estimated_for,estimatedLabel:timeLabel(estimated_for),cancel_reason:stage==="cancelled"?order.cancel_reason:null}];
  });
}

// The stage comes from what was shown, so a change that arrives meanwhile is still announced.
export async function markNoticeSeen(customerId,orderId,stage){
  if(!/^\d{1,20}$/.test(String(orderId))||typeof stage!=="string"||!Object.hasOwn(messages,stage))throw httpError(400,"Aviso no válido");
  await query("UPDATE orders SET customer_seen_stage=?,updated_at=updated_at WHERE id=? AND customer_id=?",[stage,orderId,customerId]);
  return {ok:true};
}
