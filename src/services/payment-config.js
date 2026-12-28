import {query,transaction} from "../db.js";
import {decryptSecret,encryptSecret} from "./delivery-credentials.js";
import {httpError} from "./http-error.js";
import {isCecabankKey} from "./cecabank.js";
import {redsysEnvConfig} from "./redsys.js";

export const gateways=["redsys","cecabank"];
export const gatewayNames={redsys:"Redsys",cecabank:"Cecabank"};

const settingRules={
  redsys:{merchantCode:[/^\d{1,9}$/,"El código de comercio de Redsys tiene hasta 9 cifras"],terminal:[/^\d{1,3}$/,"El terminal de Redsys tiene hasta 3 cifras"]},
  cecabank:{merchantId:[/^\d{1,9}$/,"El MerchantID de Cecabank tiene hasta 9 cifras"],acquirerBin:[/^\d{1,10}$/,"El AcquirerBIN de Cecabank tiene hasta 10 cifras"],terminalId:[/^\d{1,8}$/,"El TerminalID de Cecabank tiene hasta 8 cifras"]},
};

function parseJson(value){try{return value?JSON.parse(value):{}}catch{return {}}}
function complete(gateway,settings,secret){
  return !!secret&&Object.keys(settingRules[gateway]).every(name=>settings[name]);
}

function rowConfig(row){
  if(!row?.secret_ciphertext)return null;
  return {gateway:row.gateway,environment:row.environment,...parseJson(row.settings_json),secretKey:decryptSecret(row.secret_ciphertext)};
}

// Restaurants that have not saved a gateway keep using the REDSYS_* variables.
export async function getPaymentConfig(restaurantId,gateway){
  const [row]=await query("SELECT * FROM payment_gateways WHERE restaurant_id=? AND gateway=?",[restaurantId,gateway]);
  return rowConfig(row)||(gateway==="redsys"?redsysEnvConfig():null);
}

export async function getActivePaymentConfig(restaurantId){
  const [row]=await query("SELECT * FROM payment_gateways WHERE restaurant_id=? AND active=1",[restaurantId]);
  if(row&&row.gateway!=="redsys")return rowConfig(row);
  return rowConfig(row)||redsysEnvConfig();
}

export async function onlinePaymentGateway(restaurantId){
  try{return (await getActivePaymentConfig(restaurantId))?.gateway||null}
  catch(error){console.error("Pasarela de pago no disponible:",error.message);return null}
}

export async function requireActivePaymentConfig(restaurantId){
  const config=await getActivePaymentConfig(restaurantId);
  if(!config)throw httpError(503,"El pago con tarjeta no está disponible. Elige otra forma de pago.");
  return config;
}

export async function getPaymentGateways(restaurantId){
  const rows=new Map((await query("SELECT * FROM payment_gateways WHERE restaurant_id=?",[restaurantId])).map(row=>[row.gateway,row]));
  const env=redsysEnvConfig();
  const chosen=[...rows.values()].find(row=>Number(row.active)===1)?.gateway||(env?"redsys":null);
  return gateways.map(gateway=>{
    const row=rows.get(gateway),fromServer=gateway==="redsys"&&!row?.secret_ciphertext&&!!env;
    const settings=fromServer?{merchantCode:env.merchantCode,terminal:env.terminal}:parseJson(row?.settings_json);
    const configured=fromServer||complete(gateway,settings,row?.secret_ciphertext);
    return {gateway,name:gatewayNames[gateway],active:chosen===gateway&&configured,configured,fromServer,
      environment:fromServer?env.environment:row?.environment||"test",settings};
  });
}

export async function savePaymentGateway(restaurantId,gateway,input){
  if(!gateways.includes(gateway))throw httpError(404,"Pasarela no válida");
  const [row]=await query("SELECT * FROM payment_gateways WHERE restaurant_id=? AND gateway=?",[restaurantId,gateway]);
  const environment=input?.environment;
  if(!["test","live"].includes(environment))throw httpError(400,"Elige el entorno de pruebas o el real");
  const settings={};
  for(const [name,[pattern,message]] of Object.entries(settingRules[gateway])){
    const value=typeof input[name]==="string"?input[name].trim():"";
    if(!pattern.test(value))throw httpError(400,message);
    settings[name]=value;
  }
  const secret=typeof input.secretKey==="string"?input.secretKey.trim():"";
  if(secret.length>200)throw httpError(400,"La clave secreta no es válida");
  if(!secret&&!row?.secret_ciphertext)throw httpError(400,"Escribe la clave secreta que te ha dado el banco");
  if(!secret&&row.environment!==environment)throw httpError(400,"Al cambiar entre pruebas y real, escribe también la clave de ese entorno");
  if(secret&&gateway==="cecabank"&&!isCecabankKey(secret))
    throw httpError(400,"La clave de Cecabank debe ser la de 32 caracteres (HMAC) o la antigua de 8 caracteres");
  let ciphertext;
  try{ciphertext=secret?encryptSecret(secret):row.secret_ciphertext}
  catch{throw httpError(503,"No se pueden guardar claves: falta configurar DELIVERY_CREDENTIALS_KEY en el servidor")}
  await query(`INSERT INTO payment_gateways(restaurant_id,gateway,environment,settings_json,secret_ciphertext) VALUES(?,?,?,?,?)
    ON DUPLICATE KEY UPDATE environment=VALUES(environment),settings_json=VALUES(settings_json),secret_ciphertext=VALUES(secret_ciphertext)`,
    [restaurantId,gateway,environment,JSON.stringify(settings),ciphertext]);
}

export async function activatePaymentGateway(restaurantId,gateway){
  const target=(await getPaymentGateways(restaurantId)).find(item=>item.gateway===gateway);
  if(!target)throw httpError(404,"Pasarela no válida");
  if(!target.configured)throw httpError(409,`Guarda antes los datos de ${target.name}`);
  await transaction(async connection=>{
    // Lock the restaurant so that two changes cannot leave two active gateways.
    await connection.query("SELECT id FROM restaurants WHERE id=? FOR UPDATE",[restaurantId]);
    await connection.query("UPDATE payment_gateways SET active=0 WHERE restaurant_id=?",[restaurantId]);
    await connection.query("INSERT INTO payment_gateways(restaurant_id,gateway,active) VALUES(?,?,1) ON DUPLICATE KEY UPDATE active=1",[restaurantId,gateway]);
  });
}
