import test,{after,before} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import path from "node:path";
import express from "express";
import cookieParser from "cookie-parser";
import {engine} from "express-handlebars";
import {query,pool} from "../src/db.js";
import {signAdmin,signCustomer} from "../src/auth.js";
import {orderNotificationSnapshot} from "../src/services/order-notifications.js";
import apiRoutes from "../src/routes/api.js";
import pageRoutes from "../src/routes/pages.js";

// Integration test: requires the configured MariaDB.
const csrf="d".repeat(64),previous={JWT_SECRET:process.env.JWT_SECRET,DEFAULT_RESTAURANT_ID:process.env.DEFAULT_RESTAURANT_ID};
let server,base,restaurantId,customerId,productId,token,cookie,customerToken,customerCookie;
before(async()=>{
  process.env.JWT_SECRET="customer-notices-test";
  const suffix=randomUUID();
  restaurantId=Number((await query("INSERT INTO restaurants(name,slug) VALUES('Avisos',?)",[`notices-${suffix}`])).insertId);
  process.env.DEFAULT_RESTAURANT_ID=String(restaurantId);
  productId=Number((await query("INSERT INTO products(restaurant_id,name,category,price_cents) VALUES(?,'Margarita','Pizzas',1000)",[restaurantId])).insertId);
  customerId=Number((await query("INSERT INTO customers(name,email,phone) VALUES('Cliente',?,'900000000')",[`notices-${suffix}@example.invalid`])).insertId);
  const adminId=Number((await query("INSERT INTO admins(restaurant_id,email,password_hash) VALUES(?,?,'x')",[restaurantId,`notices-${suffix}@example.invalid`])).insertId);
  token=signAdmin({id:adminId,restaurant_id:restaurantId,email:"a@example.invalid"});cookie=`web_csrf=${csrf}; admin_session=${token}`;
  customerToken=signCustomer({id:customerId,name:"Cliente",email:"c@example.invalid"});customerCookie=`web_csrf=${csrf}; customer_session=${customerToken}`;
  const app=express(),views=path.join(process.cwd(),"src/views");
  app.engine("handlebars",engine({defaultLayout:"main",layoutsDir:path.join(views,"layouts"),partialsDir:path.join(views,"partials"),helpers:{
    eq:(a,b)=>String(a)===String(b),money:v=>`${Number(v||0)/100} €`,decimal:String,multiply:(a,b)=>Number(a)*Number(b),date:String,json:v=>JSON.stringify(v||{})}}));
  app.set("views",views);app.set("view engine","handlebars");
  app.set("json replacer",(key,value)=>typeof value==="bigint"?value.toString():value);
  app.use(cookieParser());app.use(express.json());app.use(express.urlencoded({extended:false}));app.use("/api",apiRoutes);app.use(pageRoutes);
  app.use((error,req,res,next)=>res.status(error.status||500).json({error:error.message}));
  server=app.listen(0,"127.0.0.1");await once(server,"listening");base=`http://127.0.0.1:${server.address().port}`;
});
after(async()=>{
  if(server)await new Promise(resolve=>server.close(resolve));
  if(restaurantId)await query("DELETE FROM restaurants WHERE id=?",[restaurantId]);
  if(customerId)await query("DELETE FROM customers WHERE id=?",[customerId]);
  for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  await pool.end();
});
async function post(url,body={},cookies=cookie){
  const response=await fetch(base+url,{method:"POST",redirect:"manual",headers:{"Content-Type":"application/x-www-form-urlencoded",Cookie:cookies},body:new URLSearchParams({_csrf:csrf,...body})});
  await response.text();
  return {status:response.status,location:response.headers.get("location"),cookies:response.headers.getSetCookie()};
}
const page=async(url,cookies=cookie)=>(await fetch(base+url,{headers:{Cookie:cookies}})).text();
async function api(url,method="GET",body,auth=token){
  const response=await fetch(base+"/api"+url,{method,headers:{"Content-Type":"application/json",Authorization:`Bearer ${auth}`},...(body?{body:JSON.stringify(body)}:{})});
  return {status:response.status,data:await response.json()};
}
async function newOrder(fields={}){
  const values={restaurant_id:restaurantId,customer_id:customerId,customer_name:"Cliente",customer_phone:"900000000",delivery_address:"Calle",payment_method:"cash",subtotal_cents:2000,total_cents:2000,...fields};
  const id=Number((await query(`INSERT INTO orders(${Object.keys(values)}) VALUES(${Object.keys(values).map(()=>"?")})`,Object.values(values))).insertId);
  await query("INSERT INTO order_items(order_id,product_id,product_name,quantity,unit_price_cents) VALUES(?,?,'Margarita',2,1000)",[id,productId]);
  return id;
}
const notices=async()=>(await api("/customer/notices","GET",undefined,customerToken)).data;
const status=(id,body)=>api(`/admin/orders/${id}/status`,"PATCH",body);

test("the customer is told once about each change that matters",async()=>{
  const id=await newOrder({delivery_method:"pickup"});
  assert.deepEqual(await notices(),[]);
  assert.equal((await status(id,{status:"accepted",eta_minutes:30})).status,200);
  const [accepted]=await notices();
  assert.deepEqual([accepted.order_id,accepted.stage],[String(id),"accepted"]);assert.ok(accepted.estimated_for);
  assert.equal((await post("/client/notices/seen",{order_id:id,stage:"accepted"},customerCookie)).status,200);
  await status(id,{status:"preparing"});
  assert.deepEqual(await notices(),[]);

  await status(id,{status:"ready"});
  // Closing an old notice does not hide a newer one.
  await api("/customer/notices/seen","POST",{order_id:id,stage:"accepted"},customerToken);
  assert.equal((await notices())[0].stage,"ready");
  // Opening the order counts as seen.
  assert.equal((await fetch(`${base}/tracking?id=${id}`,{headers:{Cookie:customerCookie}})).status,200);
  assert.deepEqual(await notices(),[]);
});

test("a cancellation carries its reason and nobody else can read or close it",async t=>{
  const id=await newOrder();
  assert.equal((await status(id,{status:"cancelled",reason:"No hay repartidores disponibles"})).status,200);
  assert.equal((await notices())[0].cancel_reason,"No hay repartidores disponibles");
  const strangerId=Number((await query("INSERT INTO customers(name,email,phone) VALUES('Otro',?,'900000001')",[`notices-${randomUUID()}@example.invalid`])).insertId);
  t.after(()=>query("DELETE FROM customers WHERE id=?",[strangerId]));
  const stranger=signCustomer({id:strangerId,name:"Otro",email:"o@example.invalid"});
  assert.deepEqual((await api("/customer/notices","GET",undefined,stranger)).data,[]);
  await api("/customer/notices/seen","POST",{order_id:id,stage:"cancelled"},stranger);
  assert.equal((await notices()).length,1);
  assert.equal((await api("/customer/notices/seen","POST",{order_id:id,stage:"otro"},customerToken)).status,400);
  assert.equal((await post("/client/notices/seen",{_csrf:"mal",order_id:id,stage:"cancelled"},customerCookie)).status,403);
});

test("the restaurant is alerted of orders paid by card at pickup, and of online ones only once paid",async()=>{
  const {cursor}=await orderNotificationSnapshot(restaurantId);
  const pickup=await newOrder({delivery_method:"pickup",payment_method:"card_on_delivery"});
  const online=await newOrder({payment_method:"online"});
  const ids=async()=>(await orderNotificationSnapshot(restaurantId,cursor)).events.map(event=>[Number(event.id),event.kind]);
  assert.deepEqual(await ids(),[[pickup,"cash"]]);
  await query("UPDATE orders SET payment_status='paid',paid_at=NOW() WHERE id=?",[online]);
  assert.deepEqual((await ids()).sort((a,b)=>a[0]-b[0]),[[pickup,"cash"],[online,"card"]]);
});
