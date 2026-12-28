import {etaOptions} from "./order-progress.js";
import {scheduleLabel,timeLabel} from "./order-scheduling.js";
import {deliveryView,parseDetails} from "./delivery-tracking.js";
export const labels={new:"Recibido",accepted:"Aceptado",preparing:"En preparación",ready:"Listo para recoger",delivery_requested:"Buscando repartidor",courier_assigned:"Repartidor asignado",out_for_delivery:"En reparto",delivered:"Entregado",cancelled:"Cancelado"};
const kitchen={new:["accepted","Aceptar pedido"],accepted:["preparing","Preparar pedido"],preparing:["ready","Marcar listo"]};
const simulation={delivery_requested:["courier_assigned","Simular asignación"],courier_assigned:["out_for_delivery","Simular recogida"],out_for_delivery:["delivered","Simular entrega"]};
export const eventLabels={"order.created":"Pedido recibido","status.changed":"Cambio de estado","delivery.quoted":"Precio de reparto consultado","payment.refunded":"Pago devuelto","delivery.requested":"Reparto solicitado","delivery.updated":"Actualización del reparto"};
// The step that needs no further choice, offered in the list and in the order.
function quickStep(order,next,pickup,ownDelivery){
  if(next)return {quickStatus:next[0],quickLabel:next[1]};
  if(pickup&&order.status==="ready")return {quickStatus:"delivered",quickLabel:"Entregado al cliente",quickConfirm:"¿Confirmas que el cliente ha recogido el pedido?"};
  if(ownDelivery&&order.status==="courier_assigned")return {quickStatus:"out_for_delivery",quickLabel:"Marcar recogido"};
  if(ownDelivery&&order.status==="out_for_delivery")return {quickStatus:"delivered",quickLabel:"Marcar entregado",quickConfirm:"¿Confirmas que el pedido se ha entregado?"};
  return {};
}
// Events come newest first.
function cancelledByUber(order){
  if(order.status!=="ready"||order.provider_order_id)return false;
  const last=order.events?.find(event=>["delivery.released","delivery.courier_removed"].includes(event.event_type));
  return last?.event_type==="delivery.released"&&parseDetails(last.payload_json).by==="uber";
}
export function presentOrder(order){
  // The kitchen must not start an online order until the bank confirms the payment.
  const awaitingPayment=order.status==="new"&&order.payment_method==="online"&&order.payment_status!=="paid";
  const canCollectOnDelivery=order.payment_method==="online"&&["pending","failed"].includes(order.payment_status)&&!["delivered","cancelled"].includes(order.status);
  const ownDelivery=order.provider==="own",uberWaiting=order.provider==="uber"&&!!order.provider_order_id&&["delivery_requested","courier_assigned"].includes(order.status);
  const delivery={...deliveryView(order),...(order.returnPending!==undefined?{returnPending:order.returnPending}:{})},next=awaitingPayment?null:kitchen[order.status],step=order.provider==="mock"||process.env.DELIVERY_SIMULATION==="true"&&order.provider==="uber"?simulation[order.status]:null;
  const pickup=order.delivery_method==="pickup"; return {...order,scheduleLabel:scheduleLabel(order.scheduled_for),delivery,statusLabel:order.provider_status==="returned"?"Devuelto al restaurante":delivery.returnPending?"Devolución en curso":labels[order.status]||order.status,awaitingPayment,canCollectOnDelivery,canCancelDelivery:uberWaiting,cancelledByUber:cancelledByUber(order),...quickStep(order,next,pickup,ownDelivery),etaOptions,estimatedLabel:timeLabel(order.estimated_for),canRefund:order.payment_method==="online"&&order.payment_status==="paid",askEta:next?.[0]==="accepted"&&!order.scheduled_for,canEstimate:["accepted","preparing","ready"].includes(order.status),canAssignCourier:!pickup&&(order.status==="ready"&&!order.provider_order_id||ownDelivery&&["courier_assigned","out_for_delivery"].includes(order.status)),canUnassignCourier:ownDelivery&&order.status==="courier_assigned",canPickUpOwnDelivery:ownDelivery&&order.status==="courier_assigned",nextStatus:next?.[0],nextLabel:next?.[1],simulationStatus:step?.[0],simulationLabel:step?.[1],canCancel:["new","accepted","preparing","ready"].includes(order.status),canQuote:!pickup&&order.status==="ready",canStartOwnDelivery:!pickup&&order.status==="ready"&&!order.provider_order_id,canCompletePickup:pickup&&order.status==="ready",canCompleteOwnDelivery:ownDelivery&&order.status==="out_for_delivery",finished:["delivered","cancelled"].includes(order.status)&&!delivery.returnPending};
}
Object.assign(eventLabels,{"order.estimated":"Hora estimada cambiada","delivery.courier_assigned":"Repartidor asignado","delivery.courier_removed":"Repartidor retirado del pedido","delivery.courier_delivered":"Entregado por el repartidor","delivery.released":"Reparto de Uber cancelado","payment.received":"Pago con tarjeta recibido","payment.unwanted":"Cobro recibido de un pedido cancelado o ya pagado","payment.rejected":"Pago rechazado: pedido cancelado o ya pagado","payment.refund_failed":"Devolución no completada","payment.collect_on_delivery":"Cobro cambiado a la entrega","delivery.synced":"Estado recuperado de Uber","delivery.ignored":"Notificación ignorada","email.confirmation_failed":"No se pudo enviar el correo de confirmación al cliente"});
