import {query,transaction} from "../db.js";
import {readRedsysReference,refundRedsysPayment,verifyRedsysNotification} from "../services/redsys.js";
import {refundCecabankPayment,verifyCecabankNotification} from "../services/cecabank.js";
import {gatewayNames,getPaymentConfig} from "../services/payment-config.js";
import {logEvent} from "../services/order-events.js";
import {httpError} from "../services/http-error.js";
import {sendOrderConfirmation} from "../services/order-confirmation.js";

async function findPayment(gateway,reference){
  const [attempt]=await query(`SELECT a.order_id,o.restaurant_id FROM payment_attempts a JOIN orders o ON o.id=a.order_id
    WHERE a.gateway=? AND a.reference=?`,[gateway,reference]);
  if(attempt)return attempt;
  if(gateway!=="redsys")return null;
  // Orders sent to Redsys before payment_attempts existed.
  const [order]=await query("SELECT id AS order_id,restaurant_id,total_cents FROM orders WHERE redsys_order=? AND payment_gateway IS NULL",[reference]);
  if(!order)return null;
  await query("INSERT IGNORE INTO payment_attempts(order_id,gateway,reference,amount_cents) VALUES(?,'redsys',?,?)",[order.order_id,reference,order.total_cents]);
  return order;
}

async function paymentConfig(gateway,reference){
  const payment=await findPayment(gateway,String(reference));
  if(!payment)throw httpError(404,`Referencia ${gateway} no encontrada: ${String(reference).slice(0,50)}`);
  const config=await getPaymentConfig(payment.restaurant_id,gateway);
  if(!config)throw httpError(503,`Pasarela ${gateway} sin configurar`);
  return {orderId:payment.order_id,config};
}

/*
 * Aplica una notificación ya verificada. Un cobro que no corresponde (pedido
 * cancelado o ya pagado) nunca se pierde: Cecabank permite rechazarlo en la
 * respuesta y en Redsys queda como pagado para devolverlo a continuación.
 */
async function applyNotification({gateway,orderId,reference,amountCents,currency,authorized,authorizationCode,gatewayReference}){
  const result=await transaction(async connection=>{
    const [order]=await connection.query("SELECT * FROM orders WHERE id=? FOR UPDATE",[orderId]);
    const [attempt]=await connection.query("SELECT * FROM payment_attempts WHERE gateway=? AND reference=? FOR UPDATE",[gateway,reference]);
    if(Number(attempt.amount_cents)!==Number(amountCents))throw httpError(400,`Importe incorrecto para el pedido ${order.id}`);
    if(String(currency)!=="978")throw httpError(400,`Moneda incorrecta para el pedido ${order.id}`);
    const current=order.redsys_order===reference;

    if(["paid","refund_pending","refunded"].includes(attempt.status))
      return {orderId:order.id,paid:true,alreadyPaid:true};
    if(!authorized){
      await connection.query("UPDATE payment_attempts SET status='failed' WHERE id=?",[attempt.id]);
      if(current)await connection.query("UPDATE orders SET payment_status='failed' WHERE id=? AND payment_method='online' AND payment_status='pending'",[order.id]);
      return {orderId:order.id,paid:false};
    }

    const settled=["paid","refund_pending","refunded"].includes(order.payment_status);
    const unwanted=order.status==="cancelled"||settled;
    if(unwanted&&gateway==="cecabank"){
      await connection.query("UPDATE payment_attempts SET status='failed' WHERE id=?",[attempt.id]);
      await logEvent(connection,order.id,"payment.rejected",{gateway,reference});
      return {orderId:order.id,paid:false,rejected:true};
    }
    await connection.query("UPDATE payment_attempts SET status='paid',authorization_code=?,gateway_reference=? WHERE id=?",
      [authorizationCode||null,gatewayReference||null,attempt.id]);
    if(!settled)
      await connection.query(`UPDATE orders SET payment_method='online',payment_status='paid',redsys_order=?,payment_gateway=?,
        redsys_authorization_code=?,paid_at=NOW() WHERE id=?`,[reference,gateway,authorizationCode||null,order.id]);
    await logEvent(connection,order.id,unwanted?"payment.unwanted":"payment.received",{gateway,reference,amountCents:Number(amountCents)});
    return {orderId:order.id,restaurantId:order.restaurant_id,paid:true,unwanted};
  });
  if(result.paid&&!result.alreadyPaid&&!result.unwanted)sendOrderConfirmation(result.orderId);
  return result;
}

export async function processRedsysNotification(body){
  const {Ds_SignatureVersion:signatureVersion,Ds_MerchantParameters:merchantParameters,Ds_Signature:signature}=body||{};
  const {orderId,config}=await paymentConfig("redsys",readRedsysReference(merchantParameters));
  const {valid,parameters:p}=verifyRedsysNotification({signatureVersion,merchantParameters,signature,config});
  if(!valid)throw httpError(400,"Firma de notificación Redsys no válida");
  const response=String(p.Ds_Response??p.DS_RESPONSE??"");
  const result=await applyNotification({
    gateway:"redsys",orderId,
    reference:String(p.Ds_Order??p.DS_ORDER),
    amountCents:p.Ds_Amount??p.DS_AMOUNT,
    currency:p.Ds_Currency??p.DS_CURRENCY,
    authorized:/^\d{1,4}$/.test(response)&&Number(response)<=99,
    authorizationCode:p.Ds_AuthorisationCode??p.Ds_AuthorizationCode,
  });
  if(result.unwanted)await refundUnwantedPayments(result.orderId,result.restaurantId).catch(error=>
    console.error("Devolución automática pendiente:",{orderId:String(result.orderId),error:error.message}));
  return result;
}

export async function processCecabankNotification(body){
  const {orderId,config}=await paymentConfig("cecabank",body?.Num_operacion);
  if(!verifyCecabankNotification(body,config))throw httpError(400,"Firma de notificación Cecabank no válida");
  // Cecabank only notifies authorised operations.
  return applyNotification({
    gateway:"cecabank",orderId,reference:body.Num_operacion,amountCents:body.Importe,currency:body.TipoMoneda,
    authorized:true,authorizationCode:body.Num_aut,gatewayReference:body.Referencia,
  });
}

// The attempt is already marked refund_pending. No transaction stays open during the HTTP call.
async function refundAttempt(attempt,order){
  const name=gatewayNames[attempt.gateway],current=attempt.reference===order.redsys_order;
  let failure;
  try{
    const config=await getPaymentConfig(order.restaurant_id,attempt.gateway);
    if(!config)throw httpError(409,`Configura ${name} en Pagos para poder devolver este cobro`);
    if(attempt.environment&&attempt.environment!==config.environment)
      throw httpError(409,`Este cobro se hizo en el entorno ${attempt.environment==="test"?"de pruebas":"real"} de ${name} y ahora está activo el otro`);
    const refund={order:attempt.reference,amountCents:Number(attempt.amount_cents),config};
    const result=attempt.gateway==="cecabank"
      ? await refundCecabankPayment({...refund,gatewayReference:attempt.gateway_reference})
      : await refundRedsysPayment(refund);
    if(!result.success)failure=httpError(409,`${name} rechazó la devolución (código ${result.responseCode}). Revísala en el panel del banco.`);
  }catch(error){
    failure=error.status?error:httpError(409,`No hay confirmación de ${name} sobre la devolución. Comprueba en el panel del banco si se ha hecho antes de repetirla.`);
    if(!error.status)console.error("Devolución sin confirmar:",{orderId:String(order.id),error:error.message});
  }
  await transaction(async connection=>{
    await connection.query("UPDATE payment_attempts SET status=? WHERE id=? AND status='refund_pending'",[failure?"paid":"refunded",attempt.id]);
    if(current&&failure)
      await connection.query("UPDATE orders SET payment_status='paid' WHERE id=? AND payment_status='refund_pending'",[order.id]);
    else if(current)
      await connection.query("UPDATE orders SET payment_status='refunded',refund_amount_cents=?,refunded_at=NOW() WHERE id=? AND payment_status='refund_pending'",[attempt.amount_cents,order.id]);
    await logEvent(connection,order.id,failure?"payment.refund_failed":"payment.refunded",
      failure?{reason:failure.message}:{amountCents:Number(attempt.amount_cents)});
  });
  if(failure)throw failure;
}

async function claimRefund(connection,attempt,order){
  await connection.query("UPDATE payment_attempts SET status='refund_pending' WHERE id=?",[attempt.id]);
  if(attempt.reference===order.redsys_order)
    await connection.query("UPDATE orders SET payment_status='refund_pending' WHERE id=? AND payment_status='paid'",[order.id]);
}

async function lockOrder(connection,orderId,restaurantId){
  const [order]=await connection.query("SELECT * FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE",[orderId,restaurantId]);
  if(!order)throw httpError(404,"Pedido no encontrado");
  return order;
}

// Devuelve el cobro vigente antes de cancelar un pedido. Si no hay cobro, no hace nada.
export async function refundOrderPayment(orderId,restaurantId){
  const gateway=(await query("SELECT redsys_order,payment_gateway FROM orders WHERE id=? AND restaurant_id=?",[orderId,restaurantId]))[0];
  if(gateway?.redsys_order)await findPayment(gateway.payment_gateway||"redsys",gateway.redsys_order);
  const claimed=await transaction(async connection=>{
    const order=await lockOrder(connection,orderId,restaurantId);
    if(!["new","accepted","preparing","ready"].includes(order.status))
      throw httpError(409,"El pedido ya ha cambiado o no permite esta transición");
    if(order.payment_method!=="online")return null;
    if(order.payment_status==="refund_pending")throw httpError(409,"La devolución de este pedido ya está en curso");
    if(order.payment_status!=="paid")return null;
    const [attempt]=await connection.query("SELECT * FROM payment_attempts WHERE order_id=? AND gateway=? AND reference=? AND status='paid' FOR UPDATE",
      [order.id,order.payment_gateway||"redsys",order.redsys_order]);
    if(!attempt)throw httpError(409,"No se encuentra la referencia del cobro. Haz la devolución en el panel del banco.");
    await claimRefund(connection,attempt,order);
    return {attempt,order};
  });
  if(claimed)await refundAttempt(claimed.attempt,claimed.order);
}

// Uber cancelled with the food already collected. Tried only once: if the bank does not confirm it, the order offers "Devolver ahora".
export async function refundCancelledDelivery(orderId,restaurantId){
  try{
    const [order]=await query("SELECT redsys_order,payment_gateway FROM orders WHERE id=? AND restaurant_id=? AND payment_method='online'",[orderId,restaurantId]);
    if(order?.redsys_order)await findPayment(order.payment_gateway||"redsys",order.redsys_order);
    await refundUnwantedPayments(orderId,restaurantId);
  }catch(error){
    console.error("Devolución automática pendiente:",{orderId:String(orderId),error:error.message});
  }
}

const unwantedSql=`SELECT a.* FROM payment_attempts a JOIN orders o ON o.id=a.order_id
  WHERE o.id=? AND o.restaurant_id=? AND a.status='paid' AND (o.status='cancelled' OR NOT (a.reference<=>o.redsys_order))`;
export const unwantedPayments=(orderId,restaurantId)=>query(unwantedSql,[orderId,restaurantId]);

// Devuelve cobros de pedidos cancelados o repetidos; también se usa para reintentar desde el panel.
export async function refundUnwantedPayments(orderId,restaurantId){
  const claimed=await transaction(async connection=>{
    const order=await lockOrder(connection,orderId,restaurantId);
    const attempts=await connection.query(unwantedSql+" FOR UPDATE",[orderId,restaurantId]);
    for(const attempt of attempts)await claimRefund(connection,attempt,order);
    return {order,attempts};
  });
  let failure;
  for(const attempt of claimed.attempts)
    try{await refundAttempt(attempt,claimed.order)}catch(error){failure=error}
  if(failure)throw failure;
}
