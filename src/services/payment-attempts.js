import {randomInt} from "node:crypto";
import {orderPayment} from "./customer-order-payment.js";

/*
 * `orders.redsys_order` guarda la referencia del intento de pago vigente, sea
 * cual sea la pasarela (`orders.payment_gateway`; NULL = Redsys). El historial
 * vive en `payment_attempts`: así una notificación tardía siempre se reconoce.
 */
export async function startPayment(connection,order,config,{appScheme,wallet}={}){
  const [current]=order.redsys_order&&order.payment_status==="pending"
    ? await connection.query("SELECT status,environment FROM payment_attempts WHERE order_id=? AND gateway=? AND reference=?",[order.id,config.gateway,order.redsys_order])
    : [];
  // Concurrent taps share the reference. A rejected attempt needs a new one, and
  // Cecabank refuses an operation number that it has already seen.
  const reuse=config.gateway==="redsys"&&current?.status==="pending"&&current.environment===config.environment;
  const reference=reuse?order.redsys_order:String(randomInt(100000,1000000))+String(randomInt(100000,1000000));
  const pending={...order,redsys_order:reference,payment_gateway:config.gateway};
  const payment=orderPayment(pending,appScheme,config,{wallet}); // Validate before changing the order.
  if(!reuse)
    await connection.query("INSERT INTO payment_attempts(order_id,gateway,environment,reference,amount_cents) VALUES(?,?,?,?,?)",
      [order.id,config.gateway,config.environment,reference,Number(order.total_cents)]);
  await connection.query("UPDATE orders SET payment_method='online',payment_status='pending',redsys_order=?,payment_gateway=? WHERE id=?",
    [reference,config.gateway,order.id]);
  return {order:pending,payment};
}
