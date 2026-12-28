import test,{after,before} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import path from "node:path";
import express from "express";
import cookieParser from "cookie-parser";
import {engine} from "express-handlebars";
import {query,pool} from "../src/db.js";
import {signAdmin} from "../src/auth.js";
import {kitchenBoard} from "../src/services/kitchen.js";
import {confirmationEmail,sendOrderConfirmation} from "../src/services/order-confirmation.js";
import {missingFields,providerProblem} from "../src/services/provider-help.js";
import apiRoutes from "../src/routes/api.js";
import pageRoutes from "../src/routes/pages.js";

// Integration test: requires the configured MariaDB. No email or delivery request leaves the machine.
const csrf="e".repeat(64),keys=["JWT_SECRET","DEFAULT_RESTAURANT_ID","EMAIL_HOST","DELIVERY_CREDENTIALS_KEY"];
const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]])),originalFetch=globalThis.fetch;
let server,base,restaurantId,customerId,cookie,uberAnswer=()=>Response.json({access_token:"fixture",expires_in:300});
before(async()=>{
  Object.assign(process.env,{JWT_SECRET:"menu-kitchen-test",DELIVERY_CREDENTIALS_KEY:Buffer.alloc(32,4).toString("base64")});
  globalThis.fetch=async(url,options)=>{
    if(String(url).startsWith("http://127.0.0.1:"))return originalFetch(url,options);
    if(String(url)==="https://auth.uber.com/oauth/v2/token")return uberAnswer();
    throw new Error("Unexpected external request: "+url);
  };
  const suffix=randomUUID();
  restaurantId=Number((await query("INSERT INTO restaurants(name,slug,phone) VALUES('Carta',?,'963510732')",[`menu-${suffix}`])).insertId);
  process.env.DEFAULT_RESTAURANT_ID=String(restaurantId);
  for(const [category,name] of [["Bebidas","Agua"],["Pizzas","Margarita"],["Pizzas","Diavola"],["Postres","Tiramisú"]])
    await query("INSERT INTO products(restaurant_id,category,name,price_cents) VALUES(?,?,?,1000)",[restaurantId,category,name]);
  customerId=Number((await query("INSERT INTO customers(name,email,phone) VALUES('Cliente',?,'900000000')",[`menu-${suffix}@correo-de-prueba.es`])).insertId);
  const adminId=Number((await query("INSERT INTO admins(restaurant_id,email,password_hash) VALUES(?,?,'x')",[restaurantId,`menu-${suffix}@example.invalid`])).insertId);
  cookie=`web_csrf=${csrf}; admin_session=${signAdmin({id:adminId,restaurant_id:restaurantId,email:"a@example.invalid"})}`;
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
  globalThis.fetch=originalFetch;
  if(server)await new Promise(resolve=>server.close(resolve));
  if(restaurantId)await query("DELETE FROM restaurants WHERE id=?",[restaurantId]);
  if(customerId)await query("DELETE FROM customers WHERE id=?",[customerId]);
  for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  await pool.end();
});
async function post(url,body){
  const response=await fetch(base+url,{method:"POST",redirect:"manual",headers:{"Content-Type":"application/x-www-form-urlencoded",Cookie:cookie},body:new URLSearchParams({_csrf:csrf,...body})});
  await response.text();
  return {status:response.status,location:response.headers.get("location")};
}
const page=async url=>(await fetch(base+url,{headers:{Cookie:cookie}})).text();
const menu=async()=>(await (await fetch(`${base}/api/public/menu?restaurant_id=${restaurantId}`)).json()).products.map(product=>product.name);
async function newOrder(fields={}){
  const values={restaurant_id:restaurantId,customer_id:customerId,customer_name:"Cliente",customer_phone:"900000000",delivery_address:"Calle Mayor 1",payment_method:"cash",subtotal_cents:2000,delivery_cents:399,total_cents:2399,...fields};
  const id=Number((await query(`INSERT INTO orders(${Object.keys(values)}) VALUES(${Object.keys(values).map(()=>"?")})`,Object.values(values))).insertId);
  await query("INSERT INTO order_items(order_id,product_id,product_name,quantity,unit_price_cents) SELECT ?,id,'Margarita <familiar>',2,1000 FROM products WHERE restaurant_id=? AND name='Margarita'",[id,restaurantId]);
  return id;
}

test("the administrator decides the order of categories and products, and customers get it",async()=>{
  assert.deepEqual(await menu(),["Agua","Margarita","Diavola","Tiramisú"]);
  const moved=await post("/admin/menu-order",{category:"Pizzas",direction:"up"});
  assert.deepEqual([moved.status,moved.location],[303,"/admin/menu-order#categoria-0"]);
  const [diavola]=await query("SELECT id FROM products WHERE restaurant_id=? AND name='Diavola'",[restaurantId]);
  await post("/admin/menu-order",{product:diavola.id,direction:"up"});
  assert.deepEqual(await menu(),["Diavola","Margarita","Agua","Tiramisú"]);
  // The first one stays first, and a new category goes last until it is moved.
  await post("/admin/menu-order",{category:"Pizzas",direction:"up"});
  await query("INSERT INTO products(restaurant_id,category,name,price_cents) VALUES(?,'Entrantes','Focaccia',500)",[restaurantId]);
  assert.deepEqual(await menu(),["Diavola","Margarita","Agua","Tiramisú","Focaccia"]);
  assert.equal((await post("/admin/menu-order",{category:"No existe",direction:"up"})).status,404);
  assert.equal((await post("/admin/menu-order",{category:"Pizzas",direction:"left"})).status,400);
  assert.match(await page("/admin/menu-order"),/Orden de la carta/);
});

test("renaming a category changes its articles, its place and its promotions, and joining asks first",async()=>{
  const rename=(category,name,extra={})=>post("/admin/menu-order/rename",{category,name,...extra});
  const categories=async()=>(await query("SELECT name,category FROM products WHERE restaurant_id=? ORDER BY name",[restaurantId])).map(row=>`${row.name}:${row.category}`);
  await query("INSERT INTO promotions(restaurant_id,code,name,promotion_type,trigger_category,reward_category) VALUES(?,'DOS','Dos','buy_get','Pizzas','Bebidas')",[restaurantId]);
  const before=await menu();
  assert.deepEqual(await rename("Pizzas"," Pizzas de horno "),{status:303,location:"/admin/menu-order#categoria-0"});
  assert.deepEqual(await menu(),before);
  assert.deepEqual(await categories(),["Agua:Bebidas","Diavola:Pizzas de horno","Focaccia:Entrantes","Margarita:Pizzas de horno","Tiramisú:Postres"]);
  const promotion=async()=>(await query("SELECT trigger_category,reward_category FROM promotions WHERE restaurant_id=?",[restaurantId]))[0];
  assert.deepEqual({...await promotion()},{trigger_category:"Pizzas de horno",reward_category:"Bebidas"});
  // Same letters in lower case is another category for customers, so it can be corrected.
  assert.equal((await rename("Bebidas","bebidas")).status,303);
  assert.equal((await promotion()).reward_category,"bebidas");
  // An existing name joins both only after confirming, behind the articles already there.
  assert.equal((await rename("Entrantes","Pizzas de horno")).status,409);
  assert.ok((await categories()).includes("Focaccia:Entrantes"));
  assert.equal((await rename("Entrantes","Pizzas de horno",{merge:"1"})).status,303);
  assert.deepEqual(await menu(),["Diavola","Margarita","Focaccia","Agua","Tiramisú"]);
  assert.equal((await rename("No existe","Otra")).status,404);
  assert.equal((await rename("Postres","   ")).status,400);
  assert.equal((await rename("Postres","x".repeat(81))).status,400);
});

test("the kitchen sees what to cook, without contact data, and stays on its screen",async()=>{
  const accepted=await newOrder({status:"accepted",delivery_notes:"Sin cebolla"}),unpaid=await newOrder({payment_method:"online"});
  const html=await page("/admin/kitchen"),board=html.slice(html.indexOf('id="adminMain"'));
  assert.match(board,/Sin cebolla/);assert.match(board,/Margarita &lt;familiar&gt;/);
  assert.ok(!board.includes("900000000")&&!board.includes("Calle Mayor"));
  assert.ok(!board.includes(`/admin/orders/${unpaid}"`)); // Not until the bank confirms the payment.
  const answer=await (await fetch(base+"/api/admin/kitchen",{headers:{Authorization:"Bearer "+cookie.split("admin_session=")[1]}})).text(),app=JSON.parse(answer);
  assert.deepEqual(app.columns[0].orders.map(order=>[String(order.id),order.items[0].quantity,order.quickStatus]),[[String(accepted),2,"preparing"]]);
  assert.equal(app.incoming.length,0);assert.ok(!/900000000|Calle Mayor|_cents|Cliente"/.test(answer));
  assert.equal((await fetch(base+"/api/admin/kitchen")).status,401);
  const step=await post(`/admin/orders/${accepted}/status`,{status:"preparing",return_to:"/admin/kitchen"});
  assert.equal(step.location,"/admin/kitchen");
});

test("the kitchen puts first what is due first",()=>{
  const now=Date.parse("2026-12-28T20:00:00Z"),at=minutes=>new Date(now+minutes*60000).toISOString();
  const {columns}=kitchenBoard([
    {id:1,status:"accepted",created_at:at(-50),scheduled_for:at(60)},
    {id:2,status:"accepted",created_at:at(-10),estimated_for:at(15)},
    {id:3,status:"accepted",created_at:at(-40),estimated_for:at(-5)},
    {id:4,status:"courier_assigned",created_at:at(-3)}],now);
  assert.deepEqual(columns[0].orders.map(order=>order.id),[3,2,1]);
  assert.deepEqual([columns[0].orders[0].late,columns[0].orders[0].waitLabel],[true,"5 min tarde"]);
  assert.equal(columns[2].count,1);
});

test("the confirmation is sent once, and a mail failure can be retried",async t=>{
  t.mock.method(console,"error",()=>{});
  const id=await newOrder(),sent=[],send=async message=>sent.push(message);
  delete process.env.EMAIL_HOST;
  assert.equal(await sendOrderConfirmation(id,send),false);
  process.env.EMAIL_HOST="127.0.0.1";
  assert.equal(await sendOrderConfirmation(id,async()=>{throw new Error("SMTP")}),false);
  await Promise.all([sendOrderConfirmation(id,send),sendOrderConfirmation(id,send)]);
  assert.equal(sent.length,1);
  assert.match(sent[0].to,/@correo-de-prueba\.es$/);
  assert.match(sent[0].text,/2 × Margarita <familiar>/);assert.match(sent[0].html,/Margarita &lt;familiar&gt;/);
  assert.match(sent[0].text,/Total: 23,99/);
});

test("the confirmation shows the discount and no delivery fee on pickup",()=>{
  const {text}=confirmationEmail({id:7,customer_name:"Ana",restaurant_name:"Carta",delivery_method:"pickup",delivery_address:"Local",payment_method:"online",
    subtotal_cents:2000,discount_cents:200,promo_code:"DIEZ",delivery_cents:0,total_cents:1800},[],"https://example.com");
  assert.match(text,/Descuento \(DIEZ\): −2,00/);assert.ok(!text.includes("Envío"));assert.match(text,/https:\/\/example\.com\/tracking\?id=7/);
});

test("providers: missing data keeps it off, and a rejected key is explained",async()=>{
  const form={"settings[customerId]":"cus","settings[pickupName]":"Carta","settings[pickupPhone]":"963510732",enabled:"1",test:"1"};
  const state=async()=>(await query("SELECT enabled,last_test_status FROM delivery_providers WHERE restaurant_id=? AND provider='uber'",[restaurantId]))[0];
  await post("/admin/providers/uber",form);
  assert.equal(Number((await state()).enabled),0);
  assert.match(await page("/admin/providers?provider=uber"),/Client ID y Client secret/);
  const complete={...form,"settings[pickupAddress]":"Calle Mayor 1","credentials[clientId]":"id","credentials[clientSecret]":"bad"};
  uberAnswer=()=>new Response('{"error":"invalid_client"}',{status:401});
  assert.equal((await post("/admin/providers/uber",complete)).location,"/admin/providers?provider=uber");
  assert.match(await page("/admin/providers?provider=uber"),/no reconoce las claves/);
  uberAnswer=()=>Response.json({access_token:"fixture",expires_in:300});
  await post("/admin/providers/uber",{...complete,"credentials[clientSecret]":"good"});
  assert.deepEqual([Number((await state()).enabled),(await state()).last_test_status],[1,"ok"]);
  assert.match(await page("/admin/providers"),/Conexión comprobada/);
});

test("provider help names the field and the problem",()=>{
  assert.deepEqual(missingFields({provider:"uber",configured:true,settings:{customerId:"x",pickupName:"x",pickupPhone:"123"}},"Calle"),["un teléfono válido, por ejemplo +34963510732"]);
  assert.match(providerProblem("fetch failed","glovo"),/No se pudo conectar con Glovo/);
  assert.match(providerProblem('Uber auth failed: 400 {"error":"invalid_scope"}',"uber"),/permiso/);
});
