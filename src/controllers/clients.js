import {markNoticeSeen,noticeStage} from "../services/customer-notices.js";
import {configureProduct,publicProduct} from "../services/product-options.js";
import {parseDetails,safeTrackingUrl} from "../services/delivery-tracking.js";
import {parseOrderSchedule,scheduleLabel} from "../services/order-scheduling.js";
import QRCode from "qrcode";
import {query,transaction} from "../db.js";
import {associateCustomer} from "../services/restaurant-customers.js";
import {getRestaurant} from "../services/restaurants.js";
import {logEvent} from "../services/order-events.js";
import {httpError} from "../services/http-error.js";
import {cleanAddress,validateAddress} from "../services/geocoding.js";
import {getConfiguredDeliveryProvider} from "../delivery/index.js";
import {normalizeDelivery,applyDeliveryUpdate} from "../services/delivery-tracking.js";
import {quotePromotion} from "./promotions.js";
import {refundCancelledDelivery} from "./payments.js";
import {restaurantProducts} from "../services/menu-order.js";
import {sendOrderConfirmation} from "../services/order-confirmation.js";
import {canPayOrder,paymentLink} from "../services/customer-order-payment.js";
import {onlinePaymentGateway,requireActivePaymentConfig} from "../services/payment-config.js";
import {openingStatus,openTimeSlots,requireOpen} from "../services/opening-hours.js";
import {orderProgress} from "../services/order-progress.js";
import {startPayment} from "../services/payment-attempts.js";
import {checkDeliveryZone} from "../services/delivery-zones.js";

async function syncCustomerDelivery(order,customerId){
  if(order.provider!=="uber"||!order.provider_order_id||["delivered","cancelled"].includes(order.status))return;
  const details=parseDetails(order.delivery_details_json);
  const lastSync=Date.parse(details.customerSyncedAt||"");
  if(Number.isFinite(lastSync)&&Date.now()-lastSync<10000)return;
  try{
    const provider=await getConfiguredDeliveryProvider(order.restaurant_id,"uber",true);
    const snapshot=await provider.get(order.provider_order_id);
    const update=normalizeDelivery("uber",snapshot,{snapshot:true});
    if(!update)return;
    const applied=await transaction(async connection=>{
      const rows=await connection.query("SELECT * FROM orders WHERE id=? AND customer_id=? FOR UPDATE",[order.id,customerId]);
      if(!rows.length||rows[0].provider!=="uber")return;
      const result=await applyDeliveryUpdate(connection,rows[0],update,{source:"sync"});
      if(!result.ignored&&!result.released){
        const updated=await connection.query("SELECT delivery_details_json FROM orders WHERE id=?",[order.id]);
        const current=parseDetails(updated[0]?.delivery_details_json);
        current.customerSyncedAt=new Date().toISOString();
        await connection.query("UPDATE orders SET delivery_details_json=? WHERE id=?",[JSON.stringify(current),order.id]);
      }
      return result;
    });
    if(applied?.refund)await refundCancelledDelivery(order.id,order.restaurant_id);
  }catch{
    // El webhook o la siguiente recarga pueden completar la actualización.
  }
}

export async function menu(req){
  const r=await getRestaurant(req.query.restaurant_id); if(!r)throw httpError(404,"Restaurante no encontrado");
  const products=(await restaurantProducts(r.id)).filter(product=>Number(product.active)===1);
  const zones=await query("SELECT * FROM delivery_zones WHERE restaurant_id=? AND active=1",[r.id]);
  return ({restaurant:r,products:products.map(publicProduct),zones,online_payment:!!await onlinePaymentGateway(r.id),time_slots:openTimeSlots(r),opening:openingStatus(r),order_timezone:"Europe/Madrid",delivery_pricing:{base_cents:Number(r.delivery_base_cents ?? process.env.DELIVERY_BASE_CENTS ?? 399),free_from_cents:Number(r.free_delivery_from_cents ?? process.env.FREE_DELIVERY_FROM_CENTS ?? 3000)}});
}

export const productRows=restaurantId=>query("SELECT * FROM products WHERE restaurant_id=? AND active=1",[restaurantId]);

export async function product(id) {
  const [product] = await query(
    "SELECT * FROM products WHERE id=?",
    [id]
  );
  return product ? publicProduct(product) : null;
}

async function priceItems(restaurantId,items){
  const ids=items.map(x=>Number(x?.product_id)).filter(id=>Number.isInteger(id)&&id>0);
  if(ids.length!==items.length)throw httpError(400,"Productos no validos");
  const products=await query(`SELECT id,name,category,price_cents,options_json FROM products WHERE restaurant_id=? AND active=1 AND id IN (${ids.map(()=>"?").join(",")})`,[restaurantId,...ids]);
  const map=new Map(products.map(p=>[Number(p.id),p])); let subtotal=0; const normalized=[];
  for(const x of items){
    const p=map.get(Number(x.product_id)),q=Number(x.quantity);
    if(!p||!Number.isInteger(q)||q<1||q>50)throw httpError(400,"Producto/cantidad inválidos");
    const {name,unit_price_cents}=configureProduct(p,x);
    subtotal+=unit_price_cents*q;normalized.push({id:p.id,product_id:p.id,product_name:name,category:p.category,price_cents:unit_price_cents,quantity:q,unit_price_cents});
  }
  return {normalized,subtotal};
}

// The app shows the discount before ordering. createOrder calculates it again.
export async function promotionQuote(req){
  const {restaurant_id,promo_code,items}=req.body||{};
  const r=await getRestaurant(restaurant_id); if(!r)throw httpError(404,"Restaurante no encontrado");
  if(typeof promo_code!=="string"||!promo_code.trim())throw httpError(400,"Escribe un código de descuento.");
  if(!Array.isArray(items)||!items.length)throw httpError(400,"Faltan datos del pedido");
  return quotePromotion(r.id,promo_code,(await priceItems(r.id,items)).normalized);
}

export async function createOrder(req){
  const profiles=await query("SELECT name,phone,delivery_address,delivery_notes,delivery_formatted_address,delivery_street,delivery_number,delivery_city,delivery_province,delivery_postal_code,delivery_country,delivery_latitude,delivery_longitude,delivery_place_id,delivery_apartment,delivery_patio FROM customers WHERE id=?",[req.customer.sub]);
  if(!profiles.length)throw httpError(401,"Cuenta no disponible");
  const profile=profiles[0];
  const body=req.body||{};
  let addressData=body.delivery_address_data;
  if(typeof addressData==="string"){try{addressData=JSON.parse(addressData)}catch{addressData=null}}
  if(!addressData&&profile.delivery_place_id)addressData={formatted_address:profile.delivery_formatted_address,street:profile.delivery_street,number:profile.delivery_number,city:profile.delivery_city,province:profile.delivery_province,postal_code:profile.delivery_postal_code,country:profile.delivery_country,latitude:profile.delivery_latitude,longitude:profile.delivery_longitude,place_id:profile.delivery_place_id};
  const {restaurant_id,customer_name=profile.name,customer_phone=profile.phone,delivery_notes=profile.delivery_notes,delivery_apartment=profile.delivery_apartment||"",delivery_patio=profile.delivery_patio||"",payment_method="cash",delivery_method="delivery",items=[]}=body;
  const r=await getRestaurant(restaurant_id); if(!r)throw httpError(404,"Restaurante no encontrado");
  const scheduledFor=parseOrderSchedule(body,new Date(),openTimeSlots(r));
  requireOpen(r,!!scheduledFor);
  const isPickup=delivery_method==="pickup";
  if(!['delivery','pickup'].includes(delivery_method))throw httpError(400,"El tipo de pedido no es válido");
  if(!isPickup){const addressError=validateAddress(addressData);if(addressError)throw httpError(400,addressError);}
  const address=isPickup?{formatted_address:r.address||"Recogida en local",street:"",number:"",city:"",province:"",postal_code:"",country:"ES",latitude:null,longitude:null,place_id:""}:cleanAddress(addressData);
  const delivery_address=address.formatted_address;
  for(const [value,max] of [[customer_name,120],[customer_phone,40],[delivery_address,500],[delivery_notes,500],[delivery_apartment,120],[delivery_patio,120]]){
    if(typeof value!=="string"||value.length>max)throw httpError(400,"Revisa los datos de entrega");
  }
  if(!customer_name.trim()||!customer_phone.trim()||!delivery_address.trim())throw httpError(400,"Completa tu nombre, telefono y direccion de entrega en Mi cuenta o en el pedido");
  if(!customer_name||!customer_phone||!delivery_address||!Array.isArray(items)||!items.length)throw httpError(400,"Faltan datos del pedido");
  if(!["cash","online","card_on_delivery"].includes(payment_method))throw httpError(400,"Forma de pago no valida");
  const {normalized,subtotal}=await priceItems(r.id,items);
  if(!isPickup)checkDeliveryZone(await query("SELECT * FROM delivery_zones WHERE restaurant_id=? AND active=1",[r.id]),address.postal_code,subtotal);
  if(payment_method==="online")await requireActivePaymentConfig(r.id);
  const promotion=await quotePromotion(r.id,body.promo_code,normalized);
  const delivery=isPickup?0:subtotal>=Number(r.free_delivery_from_cents ?? process.env.FREE_DELIVERY_FROM_CENTS ?? 3000)?0:Number(r.delivery_base_cents ?? process.env.DELIVERY_BASE_CENTS ?? 399);
  const total=subtotal-promotion.discount_cents+delivery;
  const orderId=await transaction(async c=>{
    await associateCustomer(req.customer.sub,r.id,c);
    const result=await c.query(`INSERT INTO orders(customer_id,restaurant_id,customer_name,customer_phone,delivery_address,delivery_notes,delivery_formatted_address,delivery_street,delivery_number,delivery_city,delivery_province,delivery_postal_code,delivery_country,delivery_latitude,delivery_longitude,delivery_place_id,delivery_apartment,delivery_patio,payment_method,delivery_method,subtotal_cents,promo_code,discount_cents,delivery_cents,total_cents,scheduled_for) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [req.customer.sub,r.id,customer_name,customer_phone,delivery_address,delivery_notes,address.formatted_address,address.street,address.number,address.city,address.province,address.postal_code,address.country,address.latitude,address.longitude,address.place_id,delivery_apartment,delivery_patio,payment_method,delivery_method,subtotal,promotion.code||null,promotion.discount_cents,delivery,total,scheduledFor]);
    const id=Number(result.insertId);
    for(const i of normalized)await c.query("INSERT INTO order_items(order_id,product_id,product_name,quantity,unit_price_cents) VALUES(?,?,?,?,?)",[id,i.product_id,i.product_name,i.quantity,i.unit_price_cents]);
    await logEvent(c,id,"order.created",{status:"new"});
    return id;
  });
  // A card order is confirmed when the bank notifies the payment.
  if(payment_method!=="online")sendOrderConfirmation(orderId);
  return ({id:orderId,total_cents:total,status:"new",delivery_method,scheduled_for:scheduledFor?scheduledFor.replace(" ","T")+"Z":null,discount_cents:promotion.discount_cents,promo_code:promotion.code||null});
}

export async function customerOrders(req){
  const filter=req.query.filter||"active";
  if(!["active","history","all"].includes(filter))throw httpError(400,"Filtro no valido");
  const clause=filter==="active"?" AND status NOT IN ('delivered','cancelled')":filter==="history"?" AND status IN ('delivered','cancelled')":"";
  return (await query(`SELECT id,status,total_cents,payment_method,payment_status,delivery_method,DATE_FORMAT(scheduled_for,'%Y-%m-%dT%H:%i:%sZ') AS scheduled_for,created_at FROM orders WHERE customer_id=?${clause} ORDER BY id DESC LIMIT 200`,[req.customer.sub])).map(order=>({...order,scheduleLabel:scheduleLabel(order.scheduled_for)}));
}

export async function customerOrder(req){
  const rows=await query("SELECT id,restaurant_id,customer_name,delivery_address,delivery_method,status,payment_method,payment_status,paid_at,subtotal_cents,promo_code,discount_cents,delivery_cents,total_cents,provider,provider_order_id,provider_status,delivery_details_json,delivery_verification_code,DATE_FORMAT(scheduled_for,'%Y-%m-%dT%H:%i:%sZ') AS scheduled_for,created_at,updated_at FROM orders WHERE id=? AND customer_id=?",[req.params.id,req.customer.sub]);
  if(!rows.length)throw httpError(404,"Pedido no encontrado");
  await syncCustomerDelivery(rows[0],req.customer.sub);
  const refreshed=await query("SELECT id,(SELECT name FROM couriers c WHERE c.id=orders.courier_id) AS own_courier_name,cancel_reason,DATE_FORMAT(estimated_for,'%Y-%m-%dT%H:%i:%sZ') AS estimated_for,customer_name,delivery_address,delivery_method,status,payment_method,payment_status,paid_at,subtotal_cents,promo_code,discount_cents,delivery_cents,total_cents,provider,provider_status,delivery_details_json,delivery_verification_code,DATE_FORMAT(scheduled_for,'%Y-%m-%dT%H:%i:%sZ') AS scheduled_for,created_at,updated_at FROM orders WHERE id=? AND customer_id=?",[req.params.id,req.customer.sub]);
  const current=refreshed[0]||rows[0],stage=noticeStage(current);
  if(stage)await markNoticeSeen(req.customer.sub,current.id,stage);
  const items=await query("SELECT product_name,quantity,unit_price_cents FROM order_items WHERE order_id=?",[req.params.id]);
  const {delivery_details_json,delivery_verification_code,own_courier_name,...order}=current,details=parseDetails(delivery_details_json);
  // Pickup secrets, courier contact data and raw events remain restaurant-only.
  const courierName=["courier_assigned","out_for_delivery"].includes(order.status)?String(own_courier_name||details.courier?.name||"").trim().split(/\s+/)[0]||null:null;
  const finished=["delivered","cancelled"].includes(order.status);
  const estimated_for=finished?null:details.dropoffEta||order.estimated_for||null;
  return ({...order,estimated_for,progress:orderProgress(order),courierName,scheduleLabel:scheduleLabel(order.scheduled_for),canPay:canPayOrder(order),items,trackingUrl:safeTrackingUrl(details.trackingUrl),dropoffEta:details.dropoffEta||(order.delivery_method==="delivery"?estimated_for:null),dropoffVerification:details.dropoffVerification||null,hasDeliveryVerificationQr:!!delivery_verification_code&&order.status==="out_for_delivery",returnPending:!!details.returnPending});
}

async function payCustomerOrder(req,options){
  const [found]=await query("SELECT restaurant_id FROM orders WHERE id=? AND customer_id=?",[req.params.id,req.customer.sub]);
  if(!found)throw httpError(404,"Pedido no encontrado");
  const config=await requireActivePaymentConfig(found.restaurant_id);
  return transaction(async connection=>{
    const rows=await connection.query("SELECT * FROM orders WHERE id=? AND customer_id=? FOR UPDATE",[req.params.id,req.customer.sub]);
    const order=rows[0];
    if(!order)throw httpError(404,"Pedido no encontrado");
    if(!canPayOrder(order))throw httpError(409,"Este pedido no admite pago online");
    return startPayment(connection,order,config,options);
  });
}

export async function startCustomerOrderPayment(req){
  const appScheme=req.body?.appScheme;
  const {order}=await payCustomerOrder(req,{appScheme});
  return {url:paymentLink(order,req.customer.sub,appScheme)};
}

// The web already has the customer's session, so it can go straight to the bank.
export async function startWebOrderPayment(req,{wallet=false}={}){
  return (await payCustomerOrder(req,{wallet})).payment;
}

export async function deliveryQr(req){
  const rows=await query("SELECT delivery_verification_code,status FROM orders WHERE id=? AND customer_id=?",[req.params.id,req.customer.sub]);
  if(!rows.length)throw httpError(404,"Pedido no encontrado");
  if(!rows[0].delivery_verification_code||rows[0].status!=="out_for_delivery")throw httpError(409,"QR de entrega no disponible");
  return QRCode.toBuffer(rows[0].delivery_verification_code,{type:"png",width:320,margin:4,errorCorrectionLevel:"M"});
}
