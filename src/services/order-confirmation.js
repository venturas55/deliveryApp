import {query} from "../db.js";
import {sendEmail} from "./email.js";
import {logEvent} from "./order-events.js";
import {scheduleLabel} from "./order-scheduling.js";
import {publicOrigin} from "./seo.js";

const money=cents=>new Intl.NumberFormat("es-ES",{style:"currency",currency:"EUR"}).format(Number(cents||0)/100);
const escape=text=>String(text).replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
const payments={online:"Pagado con tarjeta",cash:"En efectivo",card_on_delivery:"Con tarjeta al recibirlo o recogerlo"};

export function confirmationEmail(order,items,origin=publicOrigin()){
  const pickup=order.delivery_method==="pickup",link=origin?`${origin}/tracking?id=${order.id}`:null;
  const lines=items.map(item=>[`${item.quantity} × ${item.product_name}`,money(item.unit_price_cents*item.quantity)]);
  const totals=[["Subtotal",money(order.subtotal_cents)],
    ...(Number(order.discount_cents)?[[`Descuento${order.promo_code?` (${order.promo_code})`:""}`,`−${money(order.discount_cents)}`]]:[]),
    ...(pickup?[]:[["Envío",money(order.delivery_cents)]]),["Total",money(order.total_cents)]];
  const details=[[pickup?"Recogida en":"Entrega en",order.delivery_address],["Hora",order.scheduled_for?`${scheduleLabel(order.scheduled_for)} (hora de Madrid)`:"Lo antes posible"],
    ["Pago",payments[order.payment_method]],...(order.delivery_notes?[["Notas",order.delivery_notes]]:[])];
  const intro=`Hola, ${order.customer_name}: hemos recibido tu pedido #${order.id}. ${order.restaurant_name} lo confirmará en breve.`;
  const contact=order.restaurant_phone?`¿Algún cambio? Llama al ${order.restaurant_phone}.`:"";
  const row=([label,value])=>`<tr><td style="padding:6px 12px 6px 0;vertical-align:top">${escape(label)}</td><td style="padding:6px 0;text-align:right;white-space:nowrap">${escape(value)}</td></tr>`;
  return {
    subject:`Pedido #${order.id} recibido · ${order.restaurant_name}`.replace(/[\r\n]+/g," "),
    text:[intro,"",...lines.map(line=>line.join("  ")),"",...totals.map(line=>line.join(": ")),"",...details.map(line=>line.join(": ")),...(link?["",`Sigue tu pedido: ${link}`]:[]),...(contact?["",contact]:[])].join("\n"),
    html:`<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;line-height:1.5"><p>${escape(intro)}</p>
<table style="width:100%;border-collapse:collapse;border-bottom:1px solid #ddd">${lines.map(row).join("")}</table>
<table style="width:100%;border-collapse:collapse">${totals.map(row).join("")}</table>
${details.map(([label,value])=>`<p style="margin:6px 0"><strong>${label}:</strong> ${escape(value)}</p>`).join("")}
${link?`<p style="margin:20px 0"><a href="${escape(link)}" style="background:#9d3d24;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">Seguir mi pedido</a></p>`:""}
${contact?`<p>${escape(contact)}</p>`:""}</div>`};
}

/*
 * Se envía una sola vez por pedido, sin hacer esperar al cliente ni al banco: un fallo
 * del correo nunca afecta al pedido. Sin EMAIL_HOST no se envía nada.
 */
export async function sendOrderConfirmation(orderId,send=sendEmail){
  if(!process.env.EMAIL_HOST)return false;
  try{
    const [order]=await query(`SELECT o.*,DATE_FORMAT(o.scheduled_for,'%Y-%m-%dT%H:%i:%sZ') AS scheduled_for_utc,c.email,r.name AS restaurant_name,r.phone AS restaurant_phone
      FROM orders o JOIN customers c ON c.id=o.customer_id JOIN restaurants r ON r.id=o.restaurant_id WHERE o.id=?`,[orderId]);
    // Reserved domains (RFC 2606) never have a mailbox; the tests use them.
    if(!order?.email||/\.(invalid|test|example|localhost)$|@example\.(com|net|org)$/i.test(order.email))return false;
    order.scheduled_for=order.scheduled_for_utc;
    const items=await query("SELECT product_name,quantity,unit_price_cents FROM order_items WHERE order_id=? ORDER BY id",[orderId]);
    // The bank can notify the same payment twice.
    const claimed=await query("UPDATE orders SET confirmation_sent_at=NOW(),updated_at=updated_at WHERE id=? AND confirmation_sent_at IS NULL",[orderId]);
    if(!claimed.affectedRows)return false;
    try{await send({to:order.email,...confirmationEmail(order,items)})}
    catch(error){
      await query("UPDATE orders SET confirmation_sent_at=NULL,updated_at=updated_at WHERE id=?",[orderId]);
      await logEvent({query},orderId,"email.confirmation_failed",{});
      throw error;
    }
    return true;
  }catch(error){
    console.error("Correo de confirmación no enviado:",{orderId:String(orderId),code:error.code});
    return false;
  }
}
