import test,{after,before} from "node:test";
import assert from "node:assert/strict";
import {createHmac,randomUUID} from "node:crypto";
import {once} from "node:events";
import path from "node:path";
import express from "express";
import cookieParser from "cookie-parser";
import {engine} from "express-handlebars";
import {query,pool} from "../src/db.js";
import {signAdmin,signCustomer} from "../src/auth.js";
import {encryptSecret} from "../src/services/delivery-credentials.js";
import apiRoutes from "../src/routes/api.js";
import pageRoutes from "../src/routes/pages.js";

// Integration test: requires the configured MariaDB. Uber is replaced; no delivery is requested.
const env={PUBLIC_URL:"https://example.com",JWT_SECRET:"couriers-test",DELIVERY_CREDENTIALS_KEY:Buffer.alloc(32,5).toString("base64"),DELIVERY_PROVIDER:"uber",DEFAULT_RESTAURANT_ID:""};
const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
const originalFetch=globalThis.fetch,csrf="b".repeat(64),secret="courier-webhook-secret";
let server,base,restaurantId,otherId,customerId,token,adminCookie,customerToken,cancelReply,createKeys=[],suffix=randomUUID();
const json=(data,status=200)=>new Response(JSON.stringify(data),{status});

before(async()=>{
  Object.assign(process.env,env);
  globalThis.fetch=async(url,options={})=>{
    url=String(url);
    if(url.startsWith("http://127.0.0.1:"))return originalFetch(url,options);
    if(url.endsWith("/oauth/v2/token"))return json({access_token:"fixture",expires_in:300});
    if(url.endsWith("/delivery_quotes"))return json({id:"quote-"+randomUUID(),fee:450,expires:new Date(Date.now()+300000).toISOString()});
    if(url.endsWith("/cancel")){assert.equal(options.method,"POST");return cancelReply(url.split("/").at(-2));}
    if(url.endsWith("/deliveries")){
      createKeys.push(JSON.parse(options.body).idempotency_key);
      return json({id:"del_"+randomUUID(),status:"pending",updated:new Date().toISOString()});
    }
    throw new Error("Unexpected external request: "+url);
  };
  restaurantId=Number((await query("INSERT INTO restaurants(name,slug) VALUES(?,?)",["Repartos",`couriers-${suffix}`])).insertId);
  process.env.DEFAULT_RESTAURANT_ID=String(restaurantId);
  otherId=Number((await query("INSERT INTO restaurants(name,slug) VALUES(?,?)",["Otro",`couriers-other-${suffix}`])).insertId);
  await query("INSERT INTO delivery_providers(restaurant_id,provider,enabled,credentials_ciphertext,settings_json,webhook_secret_ciphertext) VALUES(?,'uber',1,?,?,?)",
    [restaurantId,encryptSecret(JSON.stringify({clientId:suffix,clientSecret:"fixture"})),JSON.stringify({customerId:"customer",apiBaseUrl:"https://uber.invalid",pickupName:"Local",pickupPhone:"+34900000000",pickupAddress:"Local"}),encryptSecret(secret)]);
  customerId=Number((await query("INSERT INTO customers(name,email,phone) VALUES(?,?,?)",["Cliente",`couriers-${suffix}@example.invalid`,"900000000"])).insertId);
  const adminId=Number((await query("INSERT INTO admins(restaurant_id,email,password_hash) VALUES(?,?,'x')",[restaurantId,`couriers-${suffix}@example.invalid`])).insertId);
  token=signAdmin({id:adminId,restaurant_id:restaurantId,email:"a@example.invalid"});
  adminCookie=`web_csrf=${csrf}; admin_session=${token}`;
  customerToken=signCustomer({id:customerId,name:"Cliente",email:"c@example.invalid"});
  const app=express(),views=path.join(process.cwd(),"src/views");
  app.engine("handlebars",engine({defaultLayout:"main",layoutsDir:path.join(views,"layouts"),partialsDir:path.join(views,"partials"),helpers:{
    eq:(a,b)=>String(a)===String(b),money:v=>`${Number(v||0)/100} €`,decimal:String,multiply:(a,b)=>Number(a)*Number(b),date:String,json:v=>JSON.stringify(v||{})}}));
  app.set("views",views);app.set("view engine","handlebars");
  app.set("json replacer",(key,value)=>typeof value==="bigint"?value.toString():value);
  app.use(cookieParser());app.use("/api/webhooks/delivery",express.raw({type:"application/json"}));
  app.use(express.json());app.use(express.urlencoded({extended:false}));app.use("/api",apiRoutes);app.use(pageRoutes);
  app.use((error,req,res,next)=>res.status(error.status||500).json({error:error.message}));
  server=app.listen(0,"127.0.0.1");await once(server,"listening");
  base=`http://127.0.0.1:${server.address().port}`;
});
after(async()=>{
  globalThis.fetch=originalFetch;
  if(server)await new Promise(resolve=>server.close(resolve));
  for(const id of [restaurantId,otherId])if(id)await query("DELETE FROM restaurants WHERE id=?",[id]);
  if(customerId)await query("DELETE FROM customers WHERE id=?",[customerId]);
  for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  await pool.end();
});

async function post(url,body={},cookie=adminCookie){
  const response=await fetch(base+url,{method:"POST",redirect:"manual",headers:{"Content-Type":"application/x-www-form-urlencoded",Cookie:cookie},body:new URLSearchParams({_csrf:csrf,...body})});
  return {status:response.status,text:await response.text()};
}
const page=async(url,cookie=adminCookie)=>(await fetch(base+url,{headers:{Cookie:cookie}})).text();
async function api(url,method="GET",body,auth=token){
  const response=await fetch(base+"/api"+url,{method,headers:{"Content-Type":"application/json",Authorization:`Bearer ${auth}`},...(body?{body:JSON.stringify(body)}:{})});
  return {status:response.status,data:await response.json()};
}
const order=async id=>(await query("SELECT * FROM orders WHERE id=?",[id]))[0];
async function newOrder(fields={}){
  const values={restaurant_id:restaurantId,customer_id:customerId,customer_name:"Cliente",customer_phone:"900 000 000",delivery_address:"Calle Mayor 1",payment_method:"cash",subtotal_cents:1550,total_cents:1550,status:"ready",...fields};
  return Number((await query(`INSERT INTO orders(${Object.keys(values)}) VALUES(${Object.keys(values).map(()=>"?")})`,Object.values(values))).insertId);
}
async function newCourier(name){
  assert.equal((await post("/admin/couriers",{name,phone:"600111222"})).status,303);
  return Number((await query("SELECT id FROM couriers WHERE restaurant_id=? AND name=?",[restaurantId,name]))[0].id);
}
async function accessLink(id){
  const {status,text}=await post(`/admin/couriers/${id}/access`);
  assert.equal(status,200,text);
  return text.match(/<code>https:\/\/example\.com(\/repartidor\/acceso\/[\w-]{43})<\/code>/)[1];
}
async function login(link){
  const response=await fetch(base+link,{redirect:"manual"});
  await response.text();
  const session=response.headers.getSetCookie().find(value=>value.startsWith("courier_session="));
  return {status:response.status,cookie:session&&`web_csrf=${csrf}; ${session.split(";")[0]}`};
}
async function webhook(deliveryId,status,extra={}){
  const raw=JSON.stringify({kind:"event.delivery_status",id:"evt_"+randomUUID(),delivery_id:deliveryId,status,created:new Date().toISOString(),data:{id:deliveryId,status,...extra}});
  const response=await fetch(`${base}/api/webhooks/delivery/uber/${restaurantId}`,{method:"POST",headers:{"Content-Type":"application/json","x-uber-signature":createHmac("sha256",secret).update(raw).digest("hex")},body:raw});
  return {status:response.status,data:await response.json()};
}

test("a courier picks up, collects and delivers only their own orders",async()=>{
  const ana=await newCourier("Ana Ruiz"),luis=await newCourier("Luis Gil");
  const id=await newOrder(),luisOrder=await newOrder();
  assert.equal((await post(`/admin/orders/${id}/assign-courier`,{courier_id:ana,eta_minutes:"30"})).status,303);
  assert.equal((await post(`/admin/orders/${luisOrder}/assign-courier`,{courier_id:luis})).status,303);
  assert.equal((await order(id)).status,"courier_assigned");

  const tracked=(await api(`/customer/orders/${id}`,"GET",undefined,customerToken)).data;
  assert.equal(tracked.courierName,"Ana");
  const eta=Date.parse(tracked.dropoffEta)-Date.now();
  assert.ok(eta>28*60000&&eta<=30*60000);
  assert.ok(!JSON.stringify(tracked).includes("Ruiz")&&!JSON.stringify(tracked).includes("600111222"));

  const {status,cookie}=await login(await accessLink(ana));
  assert.equal(status,303);
  const list=await page("/repartidor",cookie);
  assert.match(list,new RegExp(`Pedido #${id}<`));assert.doesNotMatch(list,new RegExp(`Pedido #${luisOrder}<`));
  assert.match(list,/tel:900000000/);assert.match(list,/15\.5 €/);

  assert.equal((await post(`/repartidor/pedidos/${luisOrder}/recogido`,{},cookie)).status,404);
  assert.equal((await post(`/repartidor/pedidos/${id}/entregado`,{collected:"1"},cookie)).status,409);
  assert.equal((await post(`/repartidor/pedidos/${id}/recogido`,{_csrf:"c".repeat(64)},cookie)).status,403);
  assert.equal((await post(`/repartidor/pedidos/${id}/recogido`,{},cookie)).status,303);
  assert.equal((await post(`/repartidor/pedidos/${id}/entregado`,{},cookie)).status,409);
  assert.equal((await order(id)).payment_status,"pending");
  assert.equal((await post(`/repartidor/pedidos/${id}/entregado`,{collected:"1"},cookie)).status,303);
  const done=await order(id);
  assert.deepEqual([done.status,done.payment_status],["delivered","paid"]);
  const after=await page("/repartidor",cookie);
  assert.doesNotMatch(after,new RegExp(`Pedido #${id}<`));assert.match(after,/Entregados hoy: <strong>1</);
  assert.equal((await api(`/customer/orders/${id}`,"GET",undefined,customerToken)).data.courierName,null);
});

test("a paid order asks for no money and leaves the payment untouched",async()=>{
  const id=await newOrder({payment_method:"online",payment_status:"paid",paid_at:"2026-01-01 10:00:00",redsys_order:"0000PAID"+Date.now().toString().slice(-4)});
  const courier=await newCourier("Marta"),{cookie}=await login(await accessLink(courier));
  await post(`/admin/orders/${id}/assign-courier`,{courier_id:courier});
  assert.match(await page("/repartidor",cookie),/Ya está pagado/);
  await post(`/repartidor/pedidos/${id}/recogido`,{},cookie);
  assert.equal((await post(`/repartidor/pedidos/${id}/entregado`,{},cookie)).status,303);
  const done=await order(id);
  assert.equal(done.status,"delivered");assert.equal(done.payment_method,"online");assert.match(done.redsys_order,/^0000PAID/);
});

test("access ends with a new link or when the courier leaves",async()=>{
  const id=await newCourier("Eva"),first=await accessLink(id),old=await login(first);
  const second=await accessLink(id);
  assert.equal((await login(first)).status,401);
  assert.equal((await fetch(base+"/repartidor",{headers:{Cookie:old.cookie}})).status,401);
  const current=await login(second),pending=await newOrder();
  await post(`/admin/orders/${pending}/assign-courier`,{courier_id:id});
  assert.equal((await post(`/admin/couriers/${id}/archive`)).status,409);
  assert.equal((await post(`/admin/orders/${pending}/unassign-courier`)).status,303);
  assert.equal((await order(pending)).status,"ready");
  assert.equal((await post(`/admin/couriers/${id}/archive`)).status,303);
  assert.equal((await fetch(base+"/repartidor",{headers:{Cookie:current.cookie}})).status,401);
  assert.equal((await fetch(base+"/repartidor",{headers:{Cookie:`courier_session=${token}`}})).status,401);
});

test("assignment rejects foreign, unavailable or unsuitable couriers and orders",async()=>{
  const id=await newOrder(),courier=await newCourier("Iván"),second=await newCourier("Sara");
  const foreign=Number((await query("INSERT INTO couriers(restaurant_id,name,phone) VALUES(?,?,?)",[otherId,"Ajeno","600000000"])).insertId);
  const assign=(orderId,courier_id)=>api(`/admin/orders/${orderId}/courier`,"POST",{courier_id});
  assert.equal((await assign(id,foreign)).status,404);
  assert.equal((await assign(id)).status,404);
  assert.equal((await post(`/admin/couriers/${foreign}`,{name:"X",phone:"600000000"})).status,404);
  assert.equal((await assign(await newOrder({delivery_method:"pickup"}),courier)).status,409);
  assert.equal((await assign(await newOrder({status:"preparing"}),courier)).status,409);
  assert.equal((await assign(await newOrder({provider:"uber",provider_order_id:"del_x"+suffix,status:"delivery_requested"}),courier)).status,409);
  const {cookie}=await login(await accessLink(courier));
  await post("/repartidor/disponible",{available:"0"},cookie);
  assert.equal((await assign(id,courier)).status,409);
  await post("/repartidor/disponible",{available:"1"},cookie);
  assert.equal((await assign(id,courier)).status,200);
  assert.equal((await api("/admin/couriers")).data.couriers.find(c=>c.id===courier).activeOrders,1);
  // Handing over an order already on its way keeps it on its way.
  await post(`/repartidor/pedidos/${id}/recogido`,{},cookie);
  assert.equal((await assign(id,second)).status,200);
  assert.equal((await order(id)).status,"out_for_delivery");
  assert.equal((await post(`/repartidor/pedidos/${id}/entregado`,{collected:"1"},cookie)).status,404);
});

test("installed apps can still start an own delivery without choosing a courier",async()=>{
  const id=await newOrder();
  assert.equal((await api(`/admin/orders/${id}/status`,"PATCH",{status:"out_for_delivery"})).status,200);
  assert.equal((await api(`/admin/orders/${id}/status`,"PATCH",{status:"delivered"})).status,200);
});

test("the delivery mode decides which option comes first",async()=>{
  const id=await newOrder();
  assert.equal((await post("/admin/couriers/mode",{mode:"other"})).status,400);
  for(const [mode,hidden] of [["own","Usar reparto externo"],["external","Usar un repartidor propio"],["choose",null]]){
    assert.equal((await post("/admin/couriers/mode",{mode})).status,303);
    const html=await page(`/admin/orders/${id}`);
    for(const label of ["Usar reparto externo","Usar un repartidor propio"])assert.equal(html.includes(`<summary>${label}`),label===hidden,`${mode}: ${label}`);
    assert.match(html,/assign-courier/);assert.match(html,/\/quote"/);
  }
});

test("cancelling an Uber delivery frees the order for another one",async()=>{
  const id=await newOrder({delivery_formatted_address:"Calle Mayor 1",delivery_street:"Calle Mayor",delivery_number:"1",delivery_city:"Valencia",delivery_postal_code:"46001",delivery_country:"ES",delivery_latitude:39.47,delivery_longitude:-0.37});
  const request=async()=>{
    const quote=await api(`/admin/orders/${id}/delivery/quote`,"POST",{});
    assert.equal(quote.status,200,JSON.stringify(quote.data));
    const {provider,quoteId}=quote.data.quotes?.[0]||quote.data;
    const sent=await api(`/admin/orders/${id}/delivery`,"POST",{provider,quoteId});
    assert.ok(sent.status<300,JSON.stringify(sent.data));
    return {provider,quoteId};
  };
  const used=await request(),first=(await order(id)).provider_order_id;

  cancelReply=()=>json({code:"noncancelable_delivery",message:"Delivery cannot be cancelled."},400);
  assert.equal((await api(`/admin/orders/${id}/delivery/cancel`,"POST",{})).status,409);
  assert.equal((await order(id)).provider_order_id,first);

  cancelReply=deliveryId=>json({id:deliveryId,status:"canceled"});
  assert.equal((await api(`/admin/orders/${id}/delivery/cancel`,"POST",{})).status,200);
  assert.deepEqual([(await order(id)).status,(await order(id)).provider],["ready",null]);
  assert.equal((await api(`/admin/orders/${id}/delivery`,"POST",used)).status,409);

  const late=await webhook(first,"canceled");
  assert.equal(late.status,200);assert.equal((await order(id)).status,"ready");
  assert.equal((await webhook("del_unknown","canceled")).status,503);

  await request();
  assert.notEqual((await order(id)).provider_order_id,first);
  assert.equal(createKeys.length,2);assert.notEqual(createKeys[0],createKeys[1]);

  await webhook((await order(id)).provider_order_id,"pickup_complete");
  assert.equal((await api(`/admin/orders/${id}/delivery/cancel`,"POST",{})).status,409);
  assert.equal((await order(id)).status,"out_for_delivery");
});

test("when Uber cancels before pickup the paid order goes back to ready",async()=>{
  const assigned=(deliveryId,fields={})=>newOrder({provider:"uber",provider_order_id:deliveryId,provider_status:"pickup",status:"courier_assigned",payment_method:"online",payment_status:"paid",pickup_verification_code:"old-code",...fields});
  const delivery="del_"+randomUUID(),id=await assigned(delivery);
  assert.equal((await webhook(delivery,"canceled")).status,200);
  const freed=await order(id);
  assert.deepEqual([freed.status,freed.payment_status,freed.provider,freed.provider_order_id,freed.pickup_verification_code],["ready","paid",null,null,null]);
  assert.match(await page(`/admin/orders/${id}`),/Uber ha cancelado el reparto/);
  assert.equal((await api(`/admin/orders/${id}?view=mobile`)).data.cancelledByUber,true);
  assert.equal((await webhook(delivery,"canceled")).data.ignored,true);
  const courier=await newCourier("Noa");
  assert.equal((await api(`/admin/orders/${id}/courier`,"POST",{courier_id:courier})).status,200);
  assert.doesNotMatch(await page(`/admin/orders/${id}`),/Uber ha cancelado el reparto/);

  // The courier already had the food: it cannot be sent again.
  for(const extra of [{pickup:{status:"completed"}},{undeliverable_reason:"customer_unavailable"}]){
    const gone="del_"+randomUUID(),lost=await assigned(gone);
    await webhook(gone,"canceled",extra);
    assert.equal((await order(lost)).status,"cancelled");
  }
  const moving="del_"+randomUUID(),onWay=await assigned(moving,{status:"out_for_delivery",provider_status:"dropoff"});
  await webhook(moving,"canceled");
  assert.equal((await order(onWay)).status,"cancelled");
});
