import crypto from "node:crypto";

const PAYMENT_URLS={
  test:"https://tpv.ceca.es/tpvweb/tpv/compra.action",
  live:"https://pgw.ceca.es/tpvweb/tpv/compra.action",
};
const REFUND_URLS={
  test:"https://democonsolatpvvirtual.ceca.es/webapp/ConsTpvVirtWeb/ConsTpvVirtS?modo=anularOperacionExt",
  live:"https://comercios.ceca.es/webapp/ConsTpvVirtWeb/ConsTpvVirtS?modo=anularOperacionExt",
};
const CURRENCY="978",EXPONENT="2";

// Literal answers that Cecabank expects from the merchant.
export const CECABANK_ACCEPT="$*$OKY$*$";
export const CECABANK_REJECT="$*$NOK$*$";

const isLegacyKey=key=>key.length===8;
export function isCecabankKey(key){
  return isLegacyKey(key)||/^[A-Za-z0-9+/]{32}$/.test(key);
}

function merchantFields(config){
  return {
    MerchantID:config.merchantId.padStart(9,"0"),
    AcquirerBIN:config.acquirerBin.padStart(10,"0"),
    TerminalID:config.terminalId.padStart(8,"0"),
  };
}

const sha2=(secretKey,text)=>crypto.createHash("sha256").update(secretKey+text,"utf8").digest("hex");

/*
 * HMAC de Cecabank: la clave se diversifica cifrando Num_operacion con
 * 3DES-CBC (IV y relleno de ceros) y firma clave + campos con HMAC-SHA256.
 */
function hmac(secretKey,text,operation){
  const plain=Buffer.from(operation,"utf8");
  const padded=Buffer.concat([plain,Buffer.alloc((8-plain.length%8)%8)]);
  const cipher=crypto.createCipheriv("des-ede3-cbc",Buffer.from(secretKey,"base64"),Buffer.alloc(8));
  cipher.setAutoPadding(false);
  const key=Buffer.concat([cipher.update(padded),cipher.final()]);
  return crypto.createHmac("sha256",key).update(secretKey+text,"utf8").digest("base64");
}

function sign(config,text,operation){
  return isLegacyKey(config.secretKey)?sha2(config.secretKey,text):hmac(config.secretKey,text,operation);
}
const cipherName=config=>isLegacyKey(config.secretKey)?"SHA2":"HMAC";

export function createCecabankPayment({order,amountCents,urlOk,urlKo,description,config}){
  const merchant=merchantFields(config),operation=String(order),amount=String(amountCents),cipher=cipherName(config);
  const text=merchant.MerchantID+merchant.AcquirerBIN+merchant.TerminalID+operation+amount+CURRENCY+EXPONENT+cipher+urlOk+urlKo;
  return {
    endpoint:PAYMENT_URLS[config.environment],
    fields:Object.entries({
      ...merchant,
      Num_operacion:operation,
      Importe:amount,
      TipoMoneda:CURRENCY,
      Exponente:EXPONENT,
      Cifrado:cipher,
      URL_OK:urlOk,
      URL_NOK:urlKo,
      Firma:sign(config,text,operation),
      Pago_soportado:"SSL",
      Idioma:"1",
      Descripcion:description,
    }),
  };
}

function sameSignature(a,b){
  const left=Buffer.from(a),right=Buffer.from(b);
  return left.length===right.length&&crypto.timingSafeEqual(left,right);
}

export function verifyCecabankNotification(body,config){
  const names=["MerchantID","AcquirerBIN","TerminalID","Num_operacion","Importe","TipoMoneda","Exponente","Referencia"];
  if([...names,"Firma"].some(name=>typeof body?.[name]!=="string"||!body[name]))return false;
  const merchant=merchantFields(config);
  if(Object.entries(merchant).some(([name,value])=>body[name].padStart(value.length,"0")!==value))return false;
  if(body.Exponente!==EXPONENT)return false;
  const text=names.map(name=>body[name]).join("");
  // Cecabank's own module validates notifications with SHA2 even for HMAC keys.
  const accepted=[sha2(config.secretKey,text)];
  if(!isLegacyKey(config.secretKey))accepted.push(hmac(config.secretKey,text,body.Num_operacion));
  return accepted.some(signature=>sameSignature(signature,body.Firma));
}

export async function refundCecabankPayment({order,amountCents,gatewayReference,config}){
  const merchant=merchantFields(config),operation=String(order),amount=String(amountCents),cipher=cipherName(config);
  const text=merchant.MerchantID+merchant.AcquirerBIN+merchant.TerminalID+operation+amount+CURRENCY+EXPONENT+gatewayReference+cipher;
  const response=await fetch(REFUND_URLS[config.environment],{
    method:"POST",
    body:new URLSearchParams({...merchant,Num_operacion:operation,Importe:amount,TipoMoneda:CURRENCY,Exponente:EXPONENT,
      Referencia:gatewayReference,Cifrado:cipher,Idioma:"1",Firma:sign(config,text,operation)}),
    signal:AbortSignal.timeout(20000),
  });
  if(!response.ok)throw new Error(`Error HTTP Cecabank devolución: ${response.status}`);
  const xml=await response.text();
  const result=xml.match(/<[A-Za-z][^>]*\bvalor\s*=\s*["'](\w+)["']/)?.[1];
  if(!result)throw new Error("Respuesta de devolución Cecabank no reconocida");
  return {success:result==="OK",responseCode:xml.match(/<codigo>\s*([^<]{1,20}?)\s*<\/codigo>/i)?.[1]||result};
}
