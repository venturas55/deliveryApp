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
import {orderProgress} from "../src/services/order-progress.js";
import apiRoutes from "../src/routes/api.js";
import pageRoutes from "../src/routes/pages.js";

// Integration test: requires the configured MariaDB.
const csrf="d".repeat(64),previous={JWT_SECRET:process.env.JWT_SECRET,DEFAULT_RESTAURANT_ID:process.env.DEFAULT_RESTAURANT_ID};
let server,base,restaurantId,customerId,productId,token,cookie,customerToken,customerCookie;
before(async()=>{
  process.env.JWT_SECRET="order-panel-test";
  const suffix=randomUUID();
  restaurantId=Number((await query("INSERT INTO restaurants(name,slug) VALUES('Panel',?)",[`panel-${suffix}`])).insertId);
  process.env.DEFAULT_RESTAURANT_ID=String(restaurantId);
  productId=Number((await query("INSERT INTO products(restaurant_id,name,category,price_cents) VALUES(?,'Margarita','Pizzas',1000)",[restaurantId])).insertId);
  customerId=Number((await query("INSERT INTO customers(name,email,phone) VALUES('Cliente',?,'900000000')",[`panel-${suffix}@example.invalid`])).insertId);
  const adminId=Number((await query("INSERT INTO admins(restaurant_id,email,password_hash) VALUES(?,?,'x')",[restaurantId,`panel-${suffix}@example.invalid`])).insertId);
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
const seen=async id=>(await api(`/customer/orders/${id}`,"GET",undefined,customerToken)).data;
const minutesLeft=value=>Math.round((Date.parse(value)-Date.now())/60000);

test("accepting from the list sets the time the customer sees and keeps the filters",async()=>{
  const id=await newOrder(),list=await page("/admin/orders?filter=all&status=new");
  assert.match(list,/<strong>2 ×<\/strong> Margarita/);assert.match(list,/name="eta_minutes" value="30"/);
  const back="/admin/orders?filter=all&status=new";
  const accepted=await post(`/admin/orders/${id}/status`,{status:"accepted",eta_minutes:"30",return_to:back});
  assert.deepEqual([accepted.status,accepted.location],[303,back]);
  const order=await seen(id);
  assert.equal(minutesLeft(order.estimated_for),30);assert.equal(order.dropoffEta,order.estimated_for);
  assert.equal(order.progress.find(step=>step.current).label,"En cocina");
  assert.match(await page(`/tracking?id=${id}`,customerCookie),/Llegará sobre las/);

  assert.equal((await api(`/admin/orders/${id}/estimate`,"POST",{eta_minutes:60})).status,200);
  assert.equal(minutesLeft((await seen(id)).estimated_for),60);
  assert.equal((await api(`/admin/orders/${id}/estimate`,"POST",{eta_minutes:4})).status,400);
  // The kitchen moving on does not lose the estimate.
  await api(`/admin/orders/${id}/status`,"PATCH",{status:"preparing"});
  assert.equal(minutesLeft((await seen(id)).estimated_for),60);
});

test("return address only accepts the order list",async()=>{
  for(const return_to of ["https://example.invalid/","//example.invalid/admin/orders?","/admin/products?x=1"]){
    const id=await newOrder();
    assert.equal((await post(`/admin/orders/${id}/status`,{status:"accepted",return_to})).location,`/admin/orders/${id}`);
  }
});

test("an unpaid card order offers no step and installed apps accept without a time",async()=>{
  const unpaid=await newOrder({payment_method:"online"}),plain=await newOrder();
  const listed=(await api("/admin/orders?view=mobile&filter=all&status=new")).data.find(order=>Number(order.id)===unpaid);
  assert.equal(listed.awaitingPayment,true);assert.equal(listed.quickStatus,null);assert.equal(listed.items[0].product_name,"Margarita");
  assert.match(await page("/admin/orders?filter=all&status=new"),/Tarjeta sin cobrar/);
  assert.equal((await api(`/admin/orders/${plain}/status`,"PATCH",{status:"accepted"})).status,200);
  assert.equal((await seen(plain)).estimated_for,null);
});

test("the customer sees why the order was rejected",async()=>{
  const id=await newOrder(),reason="No quedan ingredientes <b>";
  assert.equal((await api(`/admin/orders/${id}/status`,"PATCH",{status:"cancelled",reason:"x".repeat(201)})).status,400);
  assert.equal((await post(`/admin/orders/${id}/status`,{status:"cancelled",reason:"Otro",reason_text:reason})).status,303);
  const order=await seen(id);
  assert.equal(order.cancel_reason,reason);assert.equal(order.progress,null);
  assert.match(await page(`/tracking?id=${id}`,customerCookie),/No quedan ingredientes &lt;b&gt;/);
});

test("progress follows delivery and pickup orders",()=>{
  const current=order=>orderProgress(order).find(step=>step.current).label;
  assert.equal(current({status:"courier_assigned",delivery_method:"delivery"}),"Listo");
  assert.equal(current({status:"out_for_delivery",delivery_method:"delivery"}),"En camino");
  assert.equal(current({status:"ready",delivery_method:"pickup"}),"Listo para recoger");
  assert.equal(current({status:"delivered",delivery_method:"pickup"}),"Recogido");
  assert.ok(orderProgress({status:"delivered",delivery_method:"delivery"}).every(step=>step.done));
});

test("adding from the menu keeps the place and shows the cart bar",async()=>{
  const added=await post("/cart",{product_id:productId,action:"add",from:"menu"},`web_csrf=${csrf}`);
  assert.equal(added.location,`/#product-${productId}`);
  const html=await page("/",`web_csrf=${csrf}; ${added.cookies.find(value=>value.startsWith("customer_cart=")).split(";")[0]}`);
  assert.match(html,/data-cart-bar><span>1 artículo · 10 €/);
  assert.equal((await post("/cart",{product_id:productId,action:"add"},`web_csrf=${csrf}`)).location,"/#cartPanel");
});
