import {createHash} from "node:crypto";
import {httpError} from "./http-error.js";

// options_json: {baseSize,sizes:[{name,price_cents}],extras:[{name,price_cents}],without:["Cebolla"],allergens:["gluten"]|null}
// The first size always costs products.price_cents, so apps that ignore sizes still order something real.
export const allergenNames={gluten:"Gluten",crustaceans:"Crustáceos",eggs:"Huevos",fish:"Pescado",peanuts:"Cacahuetes",soy:"Soja",milk:"Leche",
  nuts:"Frutos de cáscara",celery:"Apio",mustard:"Mostaza",sesame:"Sésamo",sulphites:"Sulfitos",lupin:"Altramuces",molluscs:"Moluscos"};
const maxChosen=10;
// Derived from the name: reordering the options does not break saved carts.
const idOf=name=>createHash("sha256").update(name.toLowerCase()).digest("hex").slice(0,6);
const list=value=>value===undefined||value===null||value===""?[]:Array.isArray(value)?value:[value];

function readOptions(product){
  let value={};
  try{value=JSON.parse(product.options_json||"{}")||{}}catch{/* no options */}
  return {baseSize:value.baseSize||"",sizes:value.sizes||[],extras:value.extras||[],without:value.without||[],allergens:value.allergens||null};
}

export function publicProduct({options_json,...product}){
  const saved=readOptions({options_json}),withId=item=>({id:idOf(item.name),...item});
  const sizes=saved.sizes.length?[{name:saved.baseSize,price_cents:Number(product.price_cents),isDefault:true},...saved.sizes.map(size=>({...size,isDefault:false}))]
    .map(withId).sort((a,b)=>a.price_cents-b.price_cents):[];
  return {...product,options:{sizes,extras:saved.extras.map(withId),
    without:saved.without.map(name=>withId({name})),allergens:saved.allergens?.map(code=>({code,name:allergenNames[code]}))||null},
    fromPriceCents:sizes[0]?.price_cents??null,
    hasOptions:!!(sizes.length||saved.extras.length||saved.without.length)};
}

// Price and name always come from the saved product, never from the request.
export function configureProduct(product,{size,extras,without}={}){
  const {options}=publicProduct(product);
  const pick=(available,chosen)=>{
    const ids=new Set(list(chosen).map(String)),found=available.filter(option=>ids.has(option.id));
    if(found.length!==ids.size)throw httpError(400,`Han cambiado las opciones de ${product.name}. Quítalo del pedido y vuelve a añadirlo.`);
    if(found.length>maxChosen)throw httpError(400,`Elige como máximo ${maxChosen} opciones de cada tipo`);
    return found;
  };
  const chosenSize=list(size).length?pick(options.sizes,size)[0]:options.sizes.find(option=>option.isDefault);
  const added=pick(options.extras,extras),removed=pick(options.without,without);
  const details=[chosenSize?.name,...added.map(option=>`+ ${option.name}`),...removed.map(option=>`sin ${option.name}`)].filter(Boolean);
  return {
    name:product.name+(details.length?` (${details.join(", ")})`:""),
    unit_price_cents:(chosenSize?.price_cents??Number(product.price_cents))+added.reduce((sum,option)=>sum+option.price_cents,0),
    selection:{...(chosenSize?{size:chosenSize.id}:{}),...(added.length?{extras:added.map(option=>option.id)}:{}),...(removed.length?{without:removed.map(option=>option.id)}:{})},
  };
}

/* Cesta: una línea por cada combinación de artículo y opciones. */
export const lineKey=item=>[item.product_id,item.size||"",list(item.extras).join(","),list(item.without).join(",")].join("|");

export function priceCart(cart,products){
  const byId=new Map(products.map(product=>[Number(product.id),product])),lines=[],valid=[];
  for(const item of cart){
    const product=byId.get(Number(item.product_id));
    if(!product||!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>50)continue;
    try{
      const {name,unit_price_cents}=configureProduct(product,item);
      lines.push({...product,id:Number(product.id),product_id:Number(product.id),name,price_cents:unit_price_cents,quantity:item.quantity,
        lineTotal:unit_price_cents*item.quantity,line:lineKey(item)});
      valid.push(item);
    }catch(error){if(!error.status)throw error;}
  }
  return {lines,valid};
}

export function changeCart(cart,product,body){
  const id=Number(product.id),{action}=body;
  if(!["add","decrease","remove"].includes(action))throw httpError(400,"Operación de carrito no válida");
  const line=typeof body.line==="string"&&body.line?body.line:null;
  const entry=line?null:{product_id:id,quantity:0,...configureProduct(product,body).selection};
  const key=line||lineKey(entry);
  let item=cart.find(current=>current.product_id===id&&lineKey(current)===key)
    // Forms rendered before options existed only name the product.
    ||(!line&&action!=="add"?cart.find(current=>current.product_id===id):undefined);
  if(action==="add"){
    if(!item){
      if(line)throw httpError(409,"Ese artículo ya no está en el pedido");
      if(cart.length>=40)throw httpError(400,"Máximo 40 artículos distintos por pedido");
      cart.push(item=entry);
    }
    if(item.quantity>=50)throw httpError(400,"Máximo 50 unidades por artículo");
    item.quantity++;
  }else if(item)item.quantity=action==="remove"?0:item.quantity-1;
  return cart.filter(current=>current.quantity>0);
}

/* Formulario del administrador, común a la web y la app. */
const euros=cents=>(cents/100).toFixed(2).replace(".",",");
export function optionsForm(product){
  const saved=readOptions(product),lines=items=>items.map(item=>`${item.name} ${euros(item.price_cents)}`).join("\n");
  return {base_size:saved.baseSize,sizes:lines(saved.sizes),extras:lines(saved.extras),without:saved.without.join(", "),
    allergens:saved.allergens||[],allergens_reviewed:!!saved.allergens};
}

function names(values,what){
  const seen=new Set();
  for(const name of values){
    if(name.length>60)throw httpError(400,`${what}: cada nombre admite 60 caracteres como máximo`);
    if(seen.has(idOf(name)))throw httpError(400,`${what}: «${name}» está repetido`);
    seen.add(idOf(name));
  }
  return values;
}
function pricedLines(text,what,max){
  if(text!==undefined&&typeof text!=="string")throw httpError(400,`${what}: formato no válido`);
  const items=String(text||"").split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(line=>{
    const match=line.match(/^(.*\S)\s+(\d{1,4}(?:[.,]\d{1,2})?)\s*€?$/);
    if(!match)throw httpError(400,`${what}: escribe el precio al final de «${line.slice(0,60)}», por ejemplo «Bacon 1,50»`);
    return {name:match[1],price_cents:Math.round(Number(match[2].replace(",","."))*100)};
  });
  if(items.length>max)throw httpError(400,`${what}: máximo ${max}`);
  return items;
}
export function parseOptionsForm(form){
  if(!form||typeof form!=="object"||Array.isArray(form))throw httpError(400,"Opciones de artículo no válidas");
  const sizes=pricedLines(form.sizes,"Otros tamaños",8),extras=pricedLines(form.extras,"Extras",30);
  const baseSize=typeof form.base_size==="string"?form.base_size.trim():"";
  if(sizes.length&&!baseSize)throw httpError(400,"Escribe a qué tamaño corresponde el precio principal");
  if(baseSize&&!sizes.length)throw httpError(400,"Añade otro tamaño o deja vacío el nombre del tamaño principal");
  names([...(baseSize?[baseSize]:[]),...sizes.map(item=>item.name)],"Tamaños");
  names(extras.map(item=>item.name),"Extras");
  const without=names(String(form.without||"").split(/[,\n]/).map(name=>name.trim()).filter(Boolean),"Ingredientes que se pueden quitar");
  if(without.length>30)throw httpError(400,"Ingredientes que se pueden quitar: máximo 30");
  const chosen=list(form.allergens);
  if(chosen.some(code=>!Object.hasOwn(allergenNames,code)))throw httpError(400,"Alérgeno no válido");
  const reviewed=chosen.length>0||[true,"1"].includes(form.allergens_reviewed);
  return JSON.stringify({baseSize,sizes,extras,without,allergens:reviewed?Object.keys(allergenNames).filter(code=>chosen.includes(code)):null});
}
// Keeps everything else of each product.
export const replaceExtras=(product,source)=>JSON.stringify({...readOptions(product),extras:readOptions(source).extras});
