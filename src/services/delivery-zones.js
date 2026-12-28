import {query} from "../db.js";
import {httpError} from "./http-error.js";

const codesOf=zone=>String(zone.postal_codes||"").split(/[\s,;]+/).filter(Boolean);

export function checkDeliveryZone(zones,postalCode,subtotalCents){
  const limited=zones.filter(zone=>codesOf(zone).length);
  // Without postal codes there is no area to enforce.
  if(!limited.length)return;
  const code=String(postalCode||"").replace(/\s/g,"");
  const matches=limited.filter(zone=>codesOf(zone).includes(code));
  if(!matches.length)
    throw httpError(422,code?`No repartimos en el código postal ${code}. Puedes elegir recogida en el local.`:"La dirección no tiene código postal. Selecciónala de nuevo o elige recogida en el local.");
  const minimum=Math.min(...matches.map(zone=>Number(zone.min_order_cents)));
  if(subtotalCents<minimum)
    throw httpError(422,`El pedido mínimo para reparto en tu zona es de ${(minimum/100).toFixed(2).replace(".",",")} €`);
}

export async function getDeliveryZones(restaurantId){
  return query("SELECT * FROM delivery_zones WHERE restaurant_id=? ORDER BY id",[restaurantId]);
}

export async function saveDeliveryZone(restaurantId,id,body={}){
  const name=typeof body.name==="string"?body.name.trim():"";
  if(!name||name.length>100)throw httpError(400,"Escribe un nombre de zona de hasta 100 caracteres");
  const codes=[...new Set(codesOf({postal_codes:body.postal_codes}))];
  if(codes.some(code=>!/^\d{5}$/.test(code)))throw httpError(400,"Escribe códigos postales de 5 cifras separados por comas");
  const postalCodes=codes.join(",");
  if(postalCodes.length>500)throw httpError(400,"Demasiados códigos postales en una zona (máximo 83). Crea otra zona.");
  const minimum=Number(String(body.min_order??"0").replace(",","."));
  if(!Number.isFinite(minimum)||minimum<0||minimum>10000)throw httpError(400,"El pedido mínimo no es válido");
  const values=[name,postalCodes,Math.round(minimum*100),body.active==="1"?1:0];
  if(!id)return query("INSERT INTO delivery_zones(name,postal_codes,min_order_cents,active,restaurant_id) VALUES(?,?,?,?,?)",[...values,restaurantId]);
  const [zone]=await query("SELECT id FROM delivery_zones WHERE id=? AND restaurant_id=?",[id,restaurantId]);
  if(!zone)throw httpError(404,"Zona no encontrada");
  await query("UPDATE delivery_zones SET name=?,postal_codes=?,min_order_cents=?,active=? WHERE id=? AND restaurant_id=?",[...values,id,restaurantId]);
}
