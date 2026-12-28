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
import fs from "node:fs";
import {optionsForm,parseOptionsForm,priceCart,publicProduct} from "../src/services/product-options.js";
import apiRoutes from "../src/routes/api.js";
import pageRoutes from "../src/routes/pages.js";

// Integration test: requires the configured MariaDB.
const csrf="d".repeat(64),previous={JWT_SECRET:process.env.JWT_SECRET,DEFAULT_RESTAURANT_ID:process.env.DEFAULT_RESTAURANT_ID};
let server,base,restaurantId,customerId,productId,token,cookie,customerToken,customerCookie;
before(async()=>{
  process.env.JWT_SECRET="product-options-test";
  const suffix=randomUUID();
  restaurantId=Number((await query("INSERT INTO restaurants(name,slug) VALUES('Opciones',?)",[`options-${suffix}`])).insertId);
  process.env.DEFAULT_RESTAURANT_ID=String(restaurantId);
  productId=Number((await query("INSERT INTO products(restaurant_id,name,category,price_cents) VALUES(?,'Margarita','Pizzas',1000)",[restaurantId])).insertId);
  customerId=Number((await query("INSERT INTO customers(name,email,phone) VALUES('Cliente',?,'900000000')",[`options-${suffix}@example.invalid`])).insertId);
  const adminId=Number((await query("INSERT INTO admins(restaurant_id,email,password_hash) VALUES(?,?,'x')",[restaurantId,`options-${suffix}@example.invalid`])).insertId);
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
const form={base_size:"Mediana",sizes:"Familiar 15,00\nIndividual 7 €",extras:"Bacon 1,50\nExtra de queso 1",without:"Cebolla, Aceitunas",allergens:["milk","gluten"]};
const formFields={option_base_size:form.base_size,option_sizes:form.sizes,option_extras:form.extras,option_without:form.without};
const idOf=(list,name)=>list.find(option=>option.name===name).id;
const saveOptions=(value=form,id=productId)=>api(`/admin/products/${id}`,"PATCH",{options_form:value});
const menuProduct=async()=>(await api("/public/menu")).data.products.find(item=>Number(item.id)===productId);
const cartCookie=response=>response.cookies.map(value=>value.split(";")[0]).find(value=>value.startsWith("customer_cart="));

test("the admin form round-trips and rejects ambiguous options",()=>{
  const product={name:"Margarita",price_cents:1000,options_json:parseOptionsForm(form)};
  assert.deepEqual(optionsForm(product),{base_size:"Mediana",sizes:"Familiar 15,00\nIndividual 7,00",extras:"Bacon 1,50\nExtra de queso 1,00",without:"Cebolla, Aceitunas",allergens:["gluten","milk"],allergens_reviewed:true});
  assert.equal(publicProduct(product).fromPriceCents,700);
  for(const [change,message] of [[{base_size:""},/tamaño corresponde/],[{sizes:""},/otro tamaño/],[{sizes:"mediana 12"},/repetido/],[{extras:"Bacon"},/precio al final/],[{extras:"Bacon 1\nbacon 2"},/repetido/],[{allergens:["otro"]},/Alérgeno/]])
    assert.throws(()=>parseOptionsForm({...form,...change}),{status:400,message},JSON.stringify(change));
  // Not reviewed is different from reviewed without allergens.
  assert.equal(publicProduct({options_json:parseOptionsForm({})}).options.allergens,null);
  assert.deepEqual(publicProduct({options_json:parseOptionsForm({allergens_reviewed:"1"})}).options.allergens,[]);
});

test("the app shows the same price that the server charges",async()=>{
  const source=fs.readFileSync("react-native/src/shared/product-lines.js","utf8");
  const native=await import("data:text/javascript,"+encodeURIComponent(source));
  const row={id:7,name:"Margarita",price_cents:1000,options_json:parseOptionsForm(form)},product=publicProduct(row),{sizes,extras,without}=product.options;
  const lines=[{product_id:7},{product_id:7,size:idOf(sizes,"Familiar"),extras:extras.map(option=>option.id),without:[idOf(without,"Cebolla")]}];
  let cart=[];for(const line of [...lines,lines[1]])cart=native.changeCart(cart,line,1);
  assert.deepEqual(cart.map(line=>line.quantity),[1,2]);
  assert.deepEqual(native.pricedCart(cart,[product]).map(item=>item.totalCents),[1000,3500]);
  assert.deepEqual(priceCart(cart,[row]).lines.map(item=>item.lineTotal),[1000,3500]);
  assert.equal(native.pricedCart([{product_id:7,quantity:1,extras:["borrado"]}],[product]).length,0);
  assert.equal(native.changeCart(cart,lines[0],-1).length,1);
});

test("orders from the app are priced by the server, with or without options",async()=>{
  assert.equal((await saveOptions()).status,200);
  const {options}=await menuProduct();
  const base={restaurant_id:restaurantId,delivery_method:"pickup",payment_method:"cash",timing_mode:"asap",customer_name:"Cliente",customer_phone:"900000000"};
  const chosen={product_id:productId,quantity:2,size:idOf(options.sizes,"Familiar"),extras:[idOf(options.extras,"Bacon")],without:[idOf(options.without,"Cebolla")],price_cents:1};
  const created=await api("/orders","POST",{...base,items:[chosen,{product_id:productId,quantity:1}]},customerToken);
  assert.equal(created.status,201,JSON.stringify(created.data));
  const items=await query("SELECT product_name,quantity,unit_price_cents FROM order_items WHERE order_id=? ORDER BY id",[created.data.id]);
  assert.deepEqual(items.map(item=>({...item})),[{product_name:"Margarita (Familiar, + Bacon, sin Cebolla)",quantity:2,unit_price_cents:1650},{product_name:"Margarita (Mediana)",quantity:1,unit_price_cents:1000}]);
  const [order]=await query("SELECT subtotal_cents FROM orders WHERE id=?",[created.data.id]);
  assert.equal(order.subtotal_cents,4300);
  assert.match(await page("/admin/orders?filter=all"),/Margarita \(Familiar, \+ Bacon, sin Cebolla\)/);
  assert.equal((await api("/orders","POST",{...base,items:[{...chosen,extras:["borrado"]}]},customerToken)).status,400);
  const phone=await api("/admin/orders","POST",{customer_id:customerId,channel:"telephone",delivery_method:"pickup",payment_method:"cash",items:[chosen,{product_id:productId,quantity:1}]});
  assert.equal(phone.status,201,JSON.stringify(phone.data));
  assert.equal(Number((await query("SELECT subtotal_cents FROM orders WHERE id=?",[phone.data.id]))[0].subtotal_cents),4300);
});

test("the web cart keeps one line per choice and drops choices that no longer exist",async()=>{
  await saveOptions();
  const {options}=await menuProduct(),family=idOf(options.sizes,"Familiar"),bacon=idOf(options.extras,"Bacon");
  assert.match(await page(`/product/${productId}`,customerCookie),new RegExp(`name="extras" value="${bacon}"`));
  let jar=customerCookie;
  const add=async body=>{const response=await post("/cart",{product_id:productId,...body},jar);assert.equal(response.status,303);jar=`${customerCookie}; ${cartCookie(response)}`;};
  await add({action:"add",from:"menu",size:family,extras:bacon});
  await add({action:"add",from:"menu"});
  let html=await page("/",jar);
  assert.match(html,/Margarita \(Familiar, \+ Bacon\)<\/strong><p>1 × 16\.5 €/);assert.match(html,/Margarita \(Mediana\)/);
  const line=`${productId}|${family}|${bacon}|`;assert.ok(html.includes(`name="line" value="${line}"`));
  await add({action:"add",line});
  assert.match(await page("/",jar),/Margarita \(Familiar, \+ Bacon\)<\/strong><p>2 × 16\.5 €/);
  await saveOptions({...form,extras:""});
  html=await page("/",jar);
  assert.match(html,/Hemos quitado de tu pedido/);assert.doesNotMatch(html,/Margarita \(Familiar/);assert.match(html,/Margarita \(Mediana\)/);
});

test("the web editor saves options, shares extras in the category and other edits keep them",async()=>{
  const other=Number((await query("INSERT INTO products(restaurant_id,name,category,price_cents) VALUES(?,'Barbacoa','Pizzas',1200)",[restaurantId])).insertId);
  const drink=Number((await query("INSERT INTO products(restaurant_id,name,category,price_cents) VALUES(?,'Agua','Bebidas',150)",[restaurantId])).insertId);
  await saveOptions({without:"Bacon",allergens:["milk"]},other);
  const body=new FormData();
  for(const [key,value] of Object.entries({_csrf:csrf,name:"Margarita",category:"Pizzas",description:"",price:"10",sort_order:"0",active:"1",image_url:"",image_description:"",...formFields,option_share_extras:"1"}))body.append(key,value);
  for(const code of ["milk","gluten"])body.append("option_allergens",code);
  const saved=await fetch(base+`/admin/products/${productId}/edit`,{method:"POST",redirect:"manual",headers:{Cookie:cookie},body});
  assert.equal(saved.status,303,await saved.text());
  const products=new Map((await api("/admin/products")).data.map(item=>[Number(item.id),item]));
  assert.deepEqual(products.get(productId).options.allergens.map(item=>item.code),["gluten","milk"]);
  assert.equal(products.get(other).options_form.extras,"Bacon 1,50\nExtra de queso 1,00");
  assert.equal(products.get(other).options_form.without,"Bacon");assert.equal(products.get(drink).hasOptions,false);
  await api(`/admin/products/${productId}`,"PATCH",{active:1,name:"Margarita"});
  assert.equal((await menuProduct()).options.sizes.length,3);
});
