import jwt from "jsonwebtoken";
import {createHash,randomBytes} from "node:crypto";
import {query,transaction} from "../db.js";
import {httpError} from "./http-error.js";
import {logEvent} from "./order-events.js";
import {parseDetails} from "./delivery-tracking.js";
import {cookieOptions,readToken} from "./web-session.js";

export const deliveryModes=["own","external","choose"];
const inProgress="('courier_assigned','out_for_delivery')";
const hashOf=token=>createHash("sha256").update(token).digest("hex");

export async function getCouriers(restaurantId){
  const rows=await query(`SELECT c.id,c.name,c.phone,c.available,c.access_token_hash IS NOT NULL AS has_access,
    (SELECT COUNT(*) FROM orders o WHERE o.courier_id=c.id AND o.status IN ${inProgress}) AS active_orders
    FROM couriers c WHERE c.restaurant_id=? AND c.archived_at IS NULL ORDER BY c.available DESC,active_orders,c.name`,[restaurantId]);
  return rows.map(row=>({id:Number(row.id),name:row.name,phone:row.phone,available:Number(row.available)===1,
    hasAccess:Number(row.has_access)===1,activeOrders:Number(row.active_orders)}));
}

export async function saveCourier(restaurantId,id,body={}){
  const name=typeof body.name==="string"?body.name.trim():"",phone=typeof body.phone==="string"?body.phone.trim():"";
  if(!name||name.length>80)throw httpError(400,"Escribe el nombre del repartidor (máximo 80 caracteres)");
  if(phone.length>40||phone.replace(/\D/g,"").length<7)throw httpError(400,"Escribe un teléfono válido");
  if(!id){
    await query("INSERT INTO couriers(restaurant_id,name,phone) VALUES(?,?,?)",[restaurantId,name,phone]);
    return;
  }
  await requireCourier(restaurantId,id);
  await query("UPDATE couriers SET name=?,phone=?,available=? WHERE id=? AND restaurant_id=?",[name,phone,body.available==="1"?1:0,id,restaurantId]);
}

async function requireCourier(restaurantId,id,run=query){
  const [courier]=await run("SELECT * FROM couriers WHERE id=? AND restaurant_id=? AND archived_at IS NULL",[id,restaurantId]);
  if(!courier)throw httpError(404,"Repartidor no encontrado");
  return courier;
}

export async function archiveCourier(restaurantId,id){
  await transaction(async connection=>{
    const [courier]=await connection.query("SELECT id FROM couriers WHERE id=? AND restaurant_id=? AND archived_at IS NULL FOR UPDATE",[id,restaurantId]);
    if(!courier)throw httpError(404,"Repartidor no encontrado");
    const [{total}]=await connection.query(`SELECT COUNT(*) AS total FROM orders WHERE courier_id=? AND status IN ${inProgress}`,[id]);
    if(Number(total))throw httpError(409,"Este repartidor tiene pedidos en curso. Asígnalos a otra persona antes de darlo de baja.");
    // Past orders keep pointing to the courier.
    await connection.query("UPDATE couriers SET archived_at=NOW(),available=0,access_token_hash=NULL WHERE id=?",[id]);
  });
}

export async function createCourierAccess(restaurantId,id){
  const courier=await requireCourier(restaurantId,id),token=randomBytes(32).toString("base64url");
  await query("UPDATE couriers SET access_token_hash=? WHERE id=?",[hashOf(token),courier.id]);
  return {courier,token};
}

export async function saveDeliveryMode(restaurantId,mode){
  if(!deliveryModes.includes(mode))throw httpError(400,"Modo de reparto no válido");
  await query("UPDATE restaurants SET delivery_mode=? WHERE id=?",[mode,restaurantId]);
}

export async function getDeliveryMode(restaurantId){
  return (await query("SELECT delivery_mode FROM restaurants WHERE id=?",[restaurantId]))[0]?.delivery_mode||"choose";
}

// Caller holds the order row lock.
export async function assignCourier(connection,order,{courier_id,eta_minutes}={}){
  if(order.delivery_method==="pickup")throw httpError(409,"Los pedidos para recoger no requieren reparto");
  const own=order.provider==="own"&&["courier_assigned","out_for_delivery"].includes(order.status);
  if(order.provider_order_id||!(order.status==="ready"||own))
    throw httpError(409,"El pedido debe estar listo y sin reparto externo");
  const [courier]=await connection.query("SELECT id,name,available FROM couriers WHERE id=? AND restaurant_id=? AND archived_at IS NULL FOR UPDATE",[courier_id??null,order.restaurant_id]);
  if(!courier)throw httpError(404,"Repartidor no encontrado");
  if(Number(courier.available)!==1)throw httpError(409,`${courier.name} no está disponible`);
  const details=order.status==="ready"?{}:parseDetails(order.delivery_details_json);
  if(eta_minutes!==undefined&&eta_minutes!==""){
    const minutes=Number(eta_minutes);
    if(!Number.isInteger(minutes)||minutes<5||minutes>180)throw httpError(400,"El tiempo estimado debe estar entre 5 y 180 minutos");
    details.dropoffEta=new Date(Date.now()+minutes*60000).toISOString();
  }
  const status=own?order.status:"courier_assigned";
  await connection.query("UPDATE orders SET status=?,provider='own',provider_status=?,courier_id=?,delivery_details_json=? WHERE id=?",
    [status,status,courier.id,JSON.stringify(details),order.id]);
  await logEvent(connection,order.id,"delivery.courier_assigned",{from:order.status,status,courier:courier.name});
}

export async function unassignCourier(connection,order){
  if(order.provider!=="own"||order.status!=="courier_assigned")
    throw httpError(409,"Solo se puede quitar el repartidor antes de que recoja el pedido");
  await connection.query("UPDATE orders SET status='ready',provider=NULL,provider_status=NULL,courier_id=NULL,delivery_details_json=NULL WHERE id=?",[order.id]);
  await logEvent(connection,order.id,"delivery.courier_removed",{from:order.status,status:"ready"});
}

/* Sesión del repartidor: el enlace privado abre una cookie ligada al enlace vigente. */
export async function openCourierSession(res,token){
  if(typeof token!=="string"||!/^[\w-]{43}$/.test(token))return false;
  const hash=hashOf(token),[courier]=await query("SELECT id FROM couriers WHERE access_token_hash=? AND archived_at IS NULL",[hash]);
  if(!courier)return false;
  res.cookie("courier_session",jwt.sign({sub:String(courier.id),role:"courier",access:hash.slice(0,16)},process.env.JWT_SECRET,{algorithm:"HS256",expiresIn:"30d"}),
    {...cookieOptions(),maxAge:30*24*60*60*1000});
  return true;
}

export async function readCourier(req){
  const session=readToken(req.cookies.courier_session);
  if(session?.role!=="courier")return null;
  const [courier]=await query(`SELECT c.*,r.name AS restaurant_name,r.phone AS restaurant_phone FROM couriers c JOIN restaurants r ON r.id=c.restaurant_id
    WHERE c.id=? AND c.archived_at IS NULL AND r.active=1`,[session.sub]);
  // A new link, or removing the courier, closes every earlier session.
  return courier?.access_token_hash?.slice(0,16)===session.access?courier:null;
}

const needsCollection=order=>order.payment_status!=="paid";

export async function courierOrders(courier){
  const orders=await query(`SELECT id,status,customer_name,customer_phone,delivery_address,delivery_notes,delivery_apartment,delivery_patio,delivery_latitude,delivery_longitude,
    delivery_details_json,DATE_FORMAT(estimated_for,'%Y-%m-%dT%H:%i:%sZ') AS estimated_for,payment_method,payment_status,total_cents FROM orders WHERE courier_id=? AND restaurant_id=? AND provider='own' AND status IN ${inProgress}
    ORDER BY status='out_for_delivery' DESC,id`,[courier.id,courier.restaurant_id]);
  const items=orders.length?await query(`SELECT order_id,product_name,quantity FROM order_items WHERE order_id IN (${orders.map(()=>"?").join(",")})`,orders.map(order=>order.id)):[];
  return orders.map(order=>({...order,
    items:items.filter(item=>String(item.order_id)===String(order.id)),
    pickedUp:order.status==="out_for_delivery",
    collect:needsCollection(order),
    byCard:order.payment_method==="card_on_delivery",
    dropoffEta:parseDetails(order.delivery_details_json).dropoffEta||order.estimated_for||null,
    phoneHref:`tel:${String(order.customer_phone).replace(/[^\d+]/g,"")}`,
    mapUrl:"https://www.google.com/maps/dir/?api=1&destination="+encodeURIComponent(order.delivery_latitude!=null&&order.delivery_longitude!=null
      ?`${order.delivery_latitude},${order.delivery_longitude}`:order.delivery_address)}));
}

export async function courierDay(courier){
  const [row]=await query(`SELECT COUNT(DISTINCT o.id) AS delivered,COALESCE(SUM(CASE WHEN o.payment_method='cash' AND o.payment_status='paid' THEN o.total_cents ELSE 0 END),0) AS cash
    FROM orders o WHERE o.courier_id=? AND o.status='delivered' AND EXISTS(SELECT 1 FROM order_events e WHERE e.order_id=o.id AND e.event_type='delivery.courier_delivered' AND e.created_at>=CURRENT_DATE)`,[courier.id]);
  return {delivered:Number(row.delivered),cash:Number(row.cash)};
}

export async function setCourierAvailability(courier,available){
  await query("UPDATE couriers SET available=? WHERE id=?",[available?1:0,courier.id]);
}

export async function advanceCourierOrder(courier,orderId,step,{collected}={}){
  await transaction(async connection=>{
    const [order]=await connection.query("SELECT * FROM orders WHERE id=? AND courier_id=? AND restaurant_id=? AND provider='own' FOR UPDATE",[orderId,courier.id,courier.restaurant_id]);
    if(!order)throw httpError(404,"Este pedido ya no está asignado a ti");
    if(step==="pickup"){
      if(order.status!=="courier_assigned")throw httpError(409,"El pedido ya ha cambiado. Actualiza la página.");
      await connection.query("UPDATE orders SET status='out_for_delivery',provider_status='out_for_delivery' WHERE id=?",[order.id]);
      await logEvent(connection,order.id,"status.changed",{from:order.status,status:"out_for_delivery",courier:courier.name});
      return;
    }
    if(order.status!=="out_for_delivery")throw httpError(409,"El pedido ya ha cambiado. Actualiza la página.");
    if(needsCollection(order)){
      if(collected!=="1")throw httpError(409,"Confirma que has cobrado el pedido antes de cerrarlo");
      // A pending card attempt is dropped, so the bank cannot charge the customer again later.
      await connection.query(`UPDATE orders SET payment_status='paid',paid_at=NOW(),payment_method=IF(payment_method='online','cash',payment_method),
        redsys_order=NULL,payment_gateway=NULL WHERE id=?`,[order.id]);
      await logEvent(connection,order.id,"payment.manual_paid",{method:order.payment_method,courier:courier.name});
    }
    await connection.query("UPDATE orders SET status='delivered',provider_status='delivered' WHERE id=?",[order.id]);
    await logEvent(connection,order.id,"delivery.courier_delivered",{from:order.status,status:"delivered",courier:courier.name});
  });
}
