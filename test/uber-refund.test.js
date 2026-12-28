import test,{after,before} from "node:test";
import assert from "node:assert/strict";
import crypto,{createHmac,randomUUID} from "node:crypto";
import {once} from "node:events";
import express from "express";
import {query,pool} from "../src/db.js";
import {signAdmin} from "../src/auth.js";
import {encryptSecret} from "../src/services/delivery-credentials.js";
import apiRoutes from "../src/routes/api.js";

// Integration test: requires the configured MariaDB. Uber and the bank are replaced; nothing is charged.
const env={DELIVERY_CREDENTIALS_KEY:Buffer.alloc(32,5).toString("base64"),JWT_SECRET:"uber-refund-test",
  REDSYS_MERCHANT_CODE:"999008881",REDSYS_TERMINAL:"001",REDSYS_SECRET_KEY:"env-redsys-key-1234",REDSYS_ENV:"test"};
const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
const originalFetch=globalThis.fetch,secret="uber-refund-secret",snapshots=new Map();
let server,base,restaurantId,customerId,productId,refunds=[],bankAnswer;

function redsysSign(parameters,reference){
  const encoded=Buffer.from(JSON.stringify(parameters)).toString("base64url");
  const aes=crypto.createCipheriv("aes-128-cbc",Buffer.from(env.REDSYS_SECRET_KEY.slice(0,16)),Buffer.alloc(16));
  const derived=Buffer.concat([aes.update(reference),aes.final()]).toString("base64");
  return {Ds_SignatureVersion:"HMAC_SHA512_V2",Ds_MerchantParameters:encoded,Ds_Signature:createHmac("sha512",derived).update(encoded).digest("base64url")};
}
const accepted=sent=>Response.json(redsysSign({Ds_Order:sent.DS_MERCHANT_ORDER,Ds_Amount:sent.DS_MERCHANT_AMOUNT,Ds_Response:"0900"},sent.DS_MERCHANT_ORDER));

before(async()=>{
  Object.assign(process.env,env);
  globalThis.fetch=async(url,options={})=>{
    if(String(url).startsWith("http://127.0.0.1:"))return originalFetch(url,options);
    if(url==="https://auth.uber.com/oauth/v2/token")return Response.json({access_token:"fixture",expires_in:300});
    if(String(url).startsWith("https://uber.invalid/"))return Response.json(snapshots.get(String(url).split("/").at(-1)));
    if(!/redsys\.es/.test(String(url)))throw new Error("Unexpected external request: "+url);
    const sent=JSON.parse(Buffer.from(JSON.parse(options.body).Ds_MerchantParameters,"base64url"));
    refunds.push(sent);
    return bankAnswer(sent);
  };
  const suffix=randomUUID();
  restaurantId=Number((await query("INSERT INTO restaurants(name,slug) VALUES('Uber refunds',?)",[`uber-refund-${suffix}`])).insertId);
  customerId=Number((await query("INSERT INTO customers(name,email) VALUES('Cliente',?)",[`uber-refund-${suffix}@example.invalid`])).insertId);
  productId=Number((await query("INSERT INTO products(restaurant_id,name,category,price_cents) VALUES(?,'Margarita','Pizzas',1000)",[restaurantId])).insertId);
  await query("INSERT INTO delivery_providers(restaurant_id,provider,enabled,credentials_ciphertext,settings_json,webhook_secret_ciphertext) VALUES(?,'uber',1,?,?,?)",
    [restaurantId,encryptSecret(JSON.stringify({clientId:suffix,clientSecret:"fixture"})),JSON.stringify({customerId:"test",apiBaseUrl:"https://uber.invalid",pickupName:"Store",pickupPhone:"+34963510732",pickupAddress:"Pickup"}),encryptSecret(secret)]);
  const app=express();
  app.set("json replacer",(key,value)=>typeof value==="bigint"?value.toString():value);
  app.use("/api/webhooks/delivery",express.raw({type:"application/json"}));app.use(express.json());app.use("/api",apiRoutes);
  app.use((error,req,res,next)=>res.status(error.status||500).json({error:error.message}));
  server=app.listen(0,"127.0.0.1");await once(server,"listening");base=`http://127.0.0.1:${server.address().port}/api`;
});
after(async()=>{
  globalThis.fetch=originalFetch;
  if(server)await new Promise(resolve=>server.close(resolve));
  if(restaurantId)await query("DELETE FROM restaurants WHERE id=?",[restaurantId]);
  if(customerId)await query("DELETE FROM customers WHERE id=?",[customerId]);
  for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  await pool.end();
});

const order=async id=>(await query("SELECT * FROM orders WHERE id=?",[id]))[0];
async function onTheWay({method="online"}={}){
  const reference=String(crypto.randomInt(1e11,1e12)),delivery=`del_${randomUUID()}`,paid=method==="online"?"paid":"pending";
  const id=Number((await query(`INSERT INTO orders(restaurant_id,customer_id,customer_name,customer_phone,delivery_address,payment_method,payment_status,redsys_order,payment_gateway,
    subtotal_cents,total_cents,status,provider,provider_order_id,provider_status) VALUES(?,?,'Cliente','900','Calle',?,?,?,?,1550,1550,'out_for_delivery','uber',?,'pickup_complete')`,
    [restaurantId,customerId,method,paid,method==="online"?reference:null,method==="online"?"redsys":null,delivery])).insertId);
  if(method==="online")await query("INSERT INTO payment_attempts(order_id,gateway,environment,reference,amount_cents,status) VALUES(?,'redsys','test',?,1550,'paid')",[id,reference]);
  return {id,delivery,reference};
}
async function cancelled(delivery,data={}){
  const body=JSON.stringify({kind:"event.delivery_status",id:`evt_${randomUUID()}`,delivery_id:delivery,status:"canceled",created:new Date().toISOString(),data:{pickup:{status:"completed"},...data}});
  const response=await fetch(`${base}/webhooks/delivery/uber/${restaurantId}`,{method:"POST",headers:{"Content-Type":"application/json","x-uber-signature":createHmac("sha256",secret).update(body).digest("hex")},body});
  assert.equal(response.status,200);
}
// The refund runs after answering Uber.
async function settled(id,event){
  for(let i=0;i<100;i++){
    if((await query("SELECT id FROM order_events WHERE order_id=? AND event_type=?",[id,event])).length)return order(id);
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.fail(`Sin evento ${event}`);
}
async function syncCancelled(id,delivery){
  snapshots.set(delivery,{id:delivery,status:"canceled",updated:new Date().toISOString(),pickup:{status:"completed"}});
  const response=await fetch(`${base}/admin/orders/${id}/delivery/sync`,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${await adminToken()}`},body:"{}"});
  assert.equal(response.status,200);
}
async function adminToken(){
  const [admin]=await query("SELECT id FROM admins WHERE restaurant_id=?",[restaurantId]);
  const id=admin?.id||(await query("INSERT INTO admins(restaurant_id,email,password_hash) VALUES(?,?,'x')",[restaurantId,`${randomUUID()}@example.invalid`])).insertId;
  return signAdmin({id:Number(id),restaurant_id:restaurantId,email:"a@example.invalid"});
}

test("Uber cancels with the food collected: the card payment is returned once",async()=>{
  refunds=[];bankAnswer=accepted;
  const {id,delivery,reference}=await onTheWay();
  await cancelled(delivery,{cancelation_reason:{primary_reason:"UBER",secondary_reason:"COURIER_CANCEL"}});
  const done=await settled(id,"payment.refunded");
  assert.deepEqual([done.status,done.payment_status,Number(done.refund_amount_cents)],["cancelled","refunded",1550]);
  await cancelled(delivery);
  await syncCancelled(id,delivery);
  assert.deepEqual(refunds.map(sent=>sent.DS_MERCHANT_ORDER),[reference]);
});

test("a lost webhook: checking the state with Uber also returns the payment",async()=>{
  refunds=[];bankAnswer=accepted;
  const {id,delivery}=await onTheWay();
  await syncCancelled(id,delivery);
  assert.equal((await order(id)).payment_status,"refunded");assert.equal(refunds.length,1);
});

test("without the bank's confirmation the payment stays pending of a manual refund",async t=>{
  t.mock.method(console,"error",()=>{});
  refunds=[];bankAnswer=()=>{throw new Error("timeout")};
  const {id,delivery}=await onTheWay();
  await cancelled(delivery);
  const failed=await settled(id,"payment.refund_failed");
  assert.deepEqual([failed.status,failed.payment_status],["cancelled","paid"]);
  await cancelled(delivery);
  await syncCancelled(id,delivery);
  assert.equal(refunds.length,1); // Never repeated on its own: the bank may have done it.
});

test("the customer did not take the order, or paid in cash: nothing is returned on its own",async()=>{
  refunds=[];bankAnswer=accepted;
  const absent=await onTheWay(),cash=await onTheWay({method:"cash"});
  await cancelled(absent.delivery,{undeliverable_reason:"customer_unavailable",undeliverable_action:"return"});
  await cancelled(cash.delivery);
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.deepEqual([(await order(absent.id)).payment_status,(await order(cash.id)).payment_status],["paid","pending"]);
  assert.equal(JSON.parse((await order(absent.id)).delivery_details_json).customerCaused,true);
  assert.equal(refunds.length,0);
});

test("the app gets the discount for its cart without an account",async()=>{
  await query("INSERT INTO promotions(restaurant_id,code,name,promotion_type,percentage) VALUES(?,'DIEZ','Diez','percentage',10)",[restaurantId]);
  const quote=async body=>{
    const response=await fetch(`${base}/public/promo`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({restaurant_id:restaurantId,items:[{product_id:productId,quantity:2}],...body})});
    return {status:response.status,data:await response.json()};
  };
  assert.equal((await quote({promo_code:" diez "})).data.discount_cents,200);
  assert.equal((await quote({promo_code:"NADA"})).status,400);
  assert.equal((await quote({promo_code:""})).status,400);
  assert.equal((await quote({promo_code:"DIEZ",items:[{product_id:productId,quantity:0}]})).status,400);
});
