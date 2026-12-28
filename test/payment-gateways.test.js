import test,{after,before} from "node:test";
import assert from "node:assert/strict";
import crypto,{randomUUID} from "node:crypto";
import {once} from "node:events";
import path from "node:path";
import express from "express";
import cookieParser from "cookie-parser";
import {engine} from "express-handlebars";
import {query,pool} from "../src/db.js";
import {signAdmin,signCustomer} from "../src/auth.js";
import pageRoutes from "../src/routes/pages.js";
import paymentRoutes from "../src/routes/payments.js";
import {createCecabankPayment,isCecabankKey,verifyCecabankNotification} from "../src/services/cecabank.js";
import {checkDeliveryZone} from "../src/services/delivery-zones.js";

// Integration test: requires the configured MariaDB. The bank calls are replaced; nothing is charged.
const env={PUBLIC_URL:"https://example.com",JWT_SECRET:"payment-gateways-test",DELIVERY_CREDENTIALS_KEY:Buffer.alloc(32,7).toString("base64"),
  REDSYS_MERCHANT_CODE:"999008881",REDSYS_TERMINAL:"001",REDSYS_SECRET_KEY:"env-redsys-key-1234",REDSYS_ENV:"test"};
const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
const cecaKey="MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0";
const originalFetch=globalThis.fetch;
const csrf="a".repeat(64);
let server,base,restaurantId,customerId,adminCookie,customerCookie,refunds=[],refundAnswer=()=>new Response('<?xml version="1.0"?><TRANSACCION valor="OK"/>');

before(async()=>{
  Object.assign(process.env,env);
  globalThis.fetch=async(url,options)=>{
    if(!/ceca\.es|redsys\.es/.test(String(url)))return originalFetch(url,options);
    refunds.push({url:String(url),body:options.body});
    return refundAnswer(options);
  };
  const suffix=randomUUID();
  restaurantId=Number((await query("INSERT INTO restaurants(name,slug,address) VALUES(?,?,?)",["Gateways",`gateways-${suffix}`,"Local"])).insertId);
  process.env.DEFAULT_RESTAURANT_ID=String(restaurantId);
  customerId=Number((await query("INSERT INTO customers(name,email,phone) VALUES(?,?,?)",["Cliente",`gateways-${suffix}@example.invalid`,"900000000"])).insertId);
  adminCookie=`web_csrf=${csrf}; admin_session=${signAdmin({id:1,restaurant_id:restaurantId,email:"a@example.invalid"})}`;
  customerCookie=`web_csrf=${csrf}; customer_session=${signCustomer({id:customerId,name:"Cliente",email:"c@example.invalid"})}`;
  const app=express(),views=path.join(process.cwd(),"src/views");
  app.engine("handlebars",engine({defaultLayout:"main",layoutsDir:path.join(views,"layouts"),partialsDir:path.join(views,"partials"),helpers:{
    eq:(a,b)=>String(a)===String(b),money:v=>`${Number(v||0)/100} €`,decimal:v=>String(Number(v||0)/100),multiply:(a,b)=>Number(a)*Number(b),date:String,json:v=>JSON.stringify(v||{})}}));
  app.set("views",views);app.set("view engine","handlebars");
  app.use(cookieParser());app.use(express.urlencoded({extended:false}));
  app.use(paymentRoutes);app.use(pageRoutes);
  app.use((error,req,res,next)=>res.status(error.status||500).send(error.message));
  server=app.listen(0,"127.0.0.1");await once(server,"listening");
  base=`http://127.0.0.1:${server.address().port}`;
});
after(async()=>{
  globalThis.fetch=originalFetch;
  if(server)await new Promise(resolve=>server.close(resolve));
  if(restaurantId)await query("DELETE FROM restaurants WHERE id=?",[restaurantId]);
  if(customerId)await query("DELETE FROM customers WHERE id=?",[customerId]);
  for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  await pool.end();
});

async function post(url,body,cookie=""){
  const response=await fetch(base+url,{method:"POST",redirect:"manual",headers:{"Content-Type":"application/x-www-form-urlencoded",Cookie:cookie},body:new URLSearchParams(body)});
  return {status:response.status,text:await response.text()};
}
const admin=(url,body={})=>post(url,{_csrf:csrf,...body},adminCookie);
const page=async(url,cookie=adminCookie)=>(await fetch(base+url,{headers:{Cookie:cookie}})).text();
async function newOrder(method="online"){
  return Number((await query("INSERT INTO orders(restaurant_id,customer_id,customer_name,customer_phone,delivery_address,payment_method,subtotal_cents,total_cents) VALUES(?,?,?,?,?,?,?,?)",
    [restaurantId,customerId,"Cliente","900000000","Calle",method,1550,1550])).insertId);
}
const order=async id=>(await query("SELECT * FROM orders WHERE id=?",[id]))[0];
const attempts=id=>query("SELECT * FROM payment_attempts WHERE order_id=? ORDER BY id",[id]);
async function pay(id){
  const {status,text}=await post(`/client/orders/${id}/payment`,{_csrf:csrf},customerCookie);
  assert.equal(status,200,text);
  return Object.fromEntries([...text.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map(([,name,value])=>[name,value.replaceAll("&amp;","&")]));
}
function redsysSign(parameters,reference,key){
  const encoded=Buffer.from(JSON.stringify(parameters)).toString("base64url");
  const aes=crypto.createCipheriv("aes-128-cbc",Buffer.from(key.slice(0,16)),Buffer.alloc(16));
  const derived=Buffer.concat([aes.update(reference),aes.final()]).toString("base64");
  return {Ds_SignatureVersion:"HMAC_SHA512_V2",Ds_MerchantParameters:encoded,Ds_Signature:crypto.createHmac("sha512",derived).update(encoded).digest("base64url")};
}
const redsysNotice=(reference,{response="0000",amount="1550",key=env.REDSYS_SECRET_KEY}={})=>
  post("/payment/redsys/notification",redsysSign({Ds_Order:reference,Ds_Amount:amount,Ds_Currency:"978",Ds_Response:response,Ds_AuthorisationCode:"123456"},reference,key));
function cecaNotice(fields,{amount=fields.Importe}={}){
  const body={MerchantID:fields.MerchantID,AcquirerBIN:fields.AcquirerBIN,TerminalID:fields.TerminalID,Num_operacion:fields.Num_operacion,Importe:amount,TipoMoneda:"978",Exponente:"2",Referencia:"12003740332312111801243276007000"};
  const firma=crypto.createHash("sha256").update(cecaKey+Object.values(body).join("")).digest("hex");
  return post("/payment/cecabank/notification",{...body,Num_aut:"101000",Firma:firma});
}
const redsysRefundOk=options=>{
  const sent=JSON.parse(Buffer.from(JSON.parse(options.body).Ds_MerchantParameters,"base64url"));
  return Response.json(redsysSign({Ds_Order:sent.DS_MERCHANT_ORDER,Ds_Amount:sent.DS_MERCHANT_AMOUNT,Ds_Response:"0900"},sent.DS_MERCHANT_ORDER,env.REDSYS_SECRET_KEY));
};

test("Cecabank signatures: HMAC, legacy SHA2 and tampering",()=>{
  const config={environment:"test",merchantId:"111950028",acquirerBin:"554052",terminalId:"3",secretKey:cecaKey};
  const input={order:"100000003752",amountCents:1550,urlOk:"https://example.com/ok?a=1&b=2",urlKo:"https://example.com/ko",description:"Pedido 1"};
  const fields=Object.fromEntries(createCecabankPayment({...input,config}).fields);
  const text=`${cecaKey}11195002800005540520000000310000000375215509782HMAC${input.urlOk}${input.urlKo}`;
  // Same steps as Cecabank's module: 3DES-CBC of the zero-padded operation, then HMAC-SHA256.
  const des=crypto.createCipheriv("des-ede3-cbc",Buffer.from(cecaKey,"base64"),Buffer.alloc(8));des.setAutoPadding(false);
  const key=Buffer.concat([des.update("100000003752\0\0\0\0"),des.final()]);
  assert.equal(fields.Firma,crypto.createHmac("sha256",key).update(text).digest("base64"));
  const legacy=Object.fromEntries(createCecabankPayment({...input,config:{...config,secretKey:"99888888"}}).fields);
  assert.equal(legacy.Cifrado,"SHA2");
  assert.match(legacy.Firma,/^[a-f0-9]{64}$/);
  assert.equal(verifyCecabankNotification({...fields,Referencia:"1"},config),false);
  assert.equal(isCecabankKey("corta"),false);
});

test("delivery zones: postal code, minimum order and restaurants without a defined area",()=>{
  const zones=[{postal_codes:"46001, 46002",min_order_cents:1500}];
  assert.doesNotThrow(()=>checkDeliveryZone(zones,"46002",1500));
  assert.throws(()=>checkDeliveryZone(zones,"28001",5000),e=>e.status===422);
  assert.throws(()=>checkDeliveryZone(zones,"46001",1499),e=>e.status===422);
  assert.throws(()=>checkDeliveryZone(zones,"",5000),e=>e.status===422);
  assert.doesNotThrow(()=>checkDeliveryZone([],"28001",1));
  assert.doesNotThrow(()=>checkDeliveryZone([{postal_codes:"",min_order_cents:0}],"28001",1));
});

test("Redsys: accept only when paid, new reference after a rejection, late and repeated charges",async()=>{
  refundAnswer=redsysRefundOk;
  const id=await newOrder();
  const reference=fields=>JSON.parse(Buffer.from(fields.Ds_MerchantParameters,"base64url")).DS_MERCHANT_ORDER;
  const first=reference(await pay(id));
  assert.match(first,/^\d{12}$/);
  assert.equal((await admin(`/admin/orders/${id}/status`,{status:"accepted"})).status,409);
  assert.equal((await redsysNotice(first,{key:"another-secret-key"})).status,400);
  assert.equal((await redsysNotice(first,{amount:"1"})).status,400);
  assert.equal((await order(id)).payment_status,"pending");
  assert.equal((await redsysNotice(first,{response:"0190"})).status,200);
  assert.equal((await order(id)).payment_status,"failed");
  const second=reference(await pay(id));
  assert.notEqual(second,first);
  assert.equal((await redsysNotice(second)).status,200);
  assert.equal((await redsysNotice(second)).status,200);
  assert.equal((await order(id)).payment_status,"paid");
  assert.equal(refunds.length,0);
  // The first attempt turns out to be charged as well: only that one is refunded.
  await redsysNotice(first);
  assert.equal(refunds.length,1);
  assert.deepEqual((await attempts(id)).map(item=>item.status),["refunded","paid"]);
  assert.equal((await order(id)).payment_status,"paid");
  assert.equal((await admin(`/admin/orders/${id}/status`,{status:"accepted"})).status,303);

  // Cancelled while unpaid, then charged; the first automatic refund gets no answer.
  const late=await newOrder(),lateReference=reference(await pay(late));
  assert.equal((await admin(`/admin/orders/${late}/status`,{status:"cancelled"})).status,303);
  refundAnswer=()=>{throw new Error("network down")};
  assert.equal((await redsysNotice(lateReference)).status,200);
  assert.equal((await order(late)).payment_status,"paid");
  assert.match(await page(`/admin/orders/${late}`),/15\.5 € por devolver/);
  refundAnswer=redsysRefundOk;
  assert.equal((await admin(`/admin/orders/${late}/refund`)).status,303);
  assert.equal((await order(late)).payment_status,"refunded");
  assert.doesNotMatch(await page(`/admin/orders/${late}`),/por devolver/);

  // A failed payment no longer blocks cancelling.
  const failed=await newOrder();await redsysNotice(reference(await pay(failed)),{response:"0190"});
  assert.equal((await admin(`/admin/orders/${failed}/status`,{status:"cancelled"})).status,303);
});

test("choosing Cecabank: encrypted key, payment, refund and refused late payment",async()=>{
  const oldRedsys=await newOrder(),oldFields=await pay(oldRedsys);
  const data={merchantId:"111950028",acquirerBin:"554052",terminalId:"3",environment:"test",secretKey:cecaKey};
  assert.equal((await post("/admin/payments/cecabank",data,adminCookie)).status,403);
  assert.equal((await admin("/admin/payments/cecabank/activate")).status,409);
  assert.equal((await admin("/admin/payments/cecabank",{...data,secretKey:"mal"})).status,400);
  assert.equal((await admin("/admin/payments/cecabank",data)).status,303);
  assert.equal((await admin("/admin/payments/cecabank",{...data,secretKey:""})).status,303);
  assert.equal((await admin("/admin/payments/cecabank",{...data,secretKey:"",environment:"live"})).status,400);
  assert.equal((await admin("/admin/payments/cecabank/activate")).status,303);
  const [stored]=await query("SELECT secret_ciphertext,active FROM payment_gateways WHERE restaurant_id=? AND gateway='cecabank'",[restaurantId]);
  assert.ok(!stored.secret_ciphertext.includes(cecaKey));
  const html=await page("/admin/payments");
  assert.ok(!html.includes(cecaKey));
  assert.match(html,/https:\/\/example\.com\/payment\/cecabank\/notification/);

  const id=await newOrder(),fields=await pay(id);
  assert.equal(fields.Cifrado,"HMAC");
  assert.match(fields.URL_OK,/\/payment\/cecabank\/success\?order=/);
  assert.equal((await cecaNotice(fields,{amount:"1"})).text,"$*$NOK$*$");
  assert.equal((await post("/payment/cecabank/notification",{...fields,Referencia:"1"})).status,400);
  assert.equal((await cecaNotice(fields)).text,"$*$OKY$*$");
  assert.equal((await order(id)).payment_status,"paid");
  refunds=[];refundAnswer=()=>new Response('<?xml version="1.0"?><TRANSACCION valor="ERROR"><ERROR><codigo>7</codigo></ERROR></TRANSACCION>');
  assert.equal((await admin(`/admin/orders/${id}/status`,{status:"cancelled"})).status,409);
  assert.equal((await order(id)).payment_status,"paid");
  assert.equal((await order(id)).status,"new");
  refundAnswer=()=>new Response('<?xml version="1.0"?><TRANSACCION valor="OK"/>');
  assert.equal((await admin(`/admin/orders/${id}/status`,{status:"cancelled"})).status,303);
  assert.equal((await order(id)).payment_status,"refunded");
  assert.equal(refunds.at(-1).body.get("Referencia"),"12003740332312111801243276007000");

  const late=await newOrder(),lateFields=await pay(late);
  await admin(`/admin/orders/${late}/status`,{status:"cancelled"});
  assert.equal((await cecaNotice(lateFields)).text,"$*$NOK$*$");
  assert.notEqual((await order(late)).payment_status,"paid");

  // A payment started with Redsys before the change is confirmed and refunded with Redsys.
  await redsysNotice(JSON.parse(Buffer.from(oldFields.Ds_MerchantParameters,"base64url")).DS_MERCHANT_ORDER);
  assert.equal((await order(oldRedsys)).payment_status,"paid");
  refundAnswer=redsysRefundOk;
  assert.equal((await admin(`/admin/orders/${oldRedsys}/status`,{status:"cancelled"})).status,303);
  assert.match(refunds.at(-1).url,/redsys\.es/);
});

test("unpaid order collected on delivery, late card charge refused, honest return pages",async()=>{
  const id=await newOrder(),fields=await pay(id);
  assert.equal((await post(`/admin/orders/${id}/collect-on-delivery`,{},adminCookie)).status,403);
  assert.equal((await admin(`/admin/orders/${id}/collect-on-delivery`)).status,303);
  assert.equal((await admin(`/admin/orders/${id}/status`,{status:"accepted"})).status,303);
  assert.equal((await admin(`/admin/orders/${id}/mark-paid`)).status,303);
  assert.equal((await cecaNotice(fields)).text,"$*$NOK$*$");
  assert.equal((await order(id)).payment_method,"cash");

  const online=await newOrder(),onlineFields=await pay(online);
  assert.match(await page(`/payment/cecabank/success?order=${online}`,customerCookie),/Estamos confirmando tu pago/);
  await cecaNotice(onlineFields);
  assert.match(await page(`/payment/cecabank/success?order=${online}`,customerCookie),/Pago recibido/);
  assert.match(await page(`/payment/cecabank/success?order=${online}`,""),/Estamos confirmando tu pago/);
  assert.match(await page(`/payment/cecabank/error?order=${online}`,customerCookie),/Volver a intentarlo/);
});
