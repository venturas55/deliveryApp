const labels={customerId:"Customer ID",clientId:"Client ID",clientSecret:"Client secret",pickupName:"nombre del local",pickupPhone:"teléfono del local",
  pickupPhoneFormat:"un teléfono válido, por ejemplo +34963510732",pickupAddress:"dirección de recogida",apiBaseUrl:"URL base",accountId:"Account ID",tokenPath:"ruta de token",quotePath:"ruta de cotización",createPath:"ruta de creación"};
export const providerNames={uber:"Uber Direct",glovo:"Glovo On-Demand",just_eat_jet_go:"Just Eat JET Go"};
const required={uber:["customerId","pickupName","pickupPhone"],glovo:["apiBaseUrl"],just_eat_jet_go:["apiBaseUrl","quotePath","createPath","pickupName","pickupPhone","pickupAddress"]};

// What the restaurant still has to fill in, in words.
export function missingFields({provider,configured,settings},restaurantAddress){
  const missing=required[provider].filter(name=>!settings[name]);
  if(provider==="uber"&&!restaurantAddress&&!settings.pickupAddress)missing.push("pickupAddress");
  if(provider==="uber"&&settings.pickupPhone&&!/^(\+\d{8,15}|(34)?\d{9})$/.test(settings.pickupPhone.replace(/[\s().-]/g,"")))
    missing.push("pickupPhoneFormat");
  return [...(configured?[]:["Client ID y Client secret"]),...missing.map(name=>labels[name])];
}

// The provider's own text is kept as technical detail.
export function providerProblem(message,provider){
  const name=providerNames[provider],text=String(message||"");
  const field=text.match(/^Falta configuración [^:]+: (\w+)/)?.[1];
  if(field)return `Falta rellenar: ${labels[field]||field}.`;
  if(/faltan credenciales/i.test(text))return "Falta el Client ID o el Client secret.";
  if(/invalid_scope|scope/i.test(text))return `Tu cuenta de ${name} todavía no tiene permiso para pedir repartos por API. Pídeselo a ${name}.`;
  if(/invalid_client|unauthori[sz]ed|\b40[013]\b/i.test(text))return `${name} no reconoce las claves. Vuelve a copiar el Client ID y el Client secret completos.`;
  if(/fetch failed|timeout|aborted|ENOTFOUND|ECONN/i.test(text))return `No se pudo conectar con ${name}. Comprueba la URL base en las opciones avanzadas o inténtalo en unos minutos.`;
  if(/decrypt|authenticate data|DELIVERY_CREDENTIALS_KEY/i.test(text))return "No se pueden leer las claves guardadas: DELIVERY_CREDENTIALS_KEY del servidor falta o ha cambiado. Revísala y vuelve a escribir las claves.";
  if(/\b5\d\d\b/.test(text))return `${name} tiene un problema en este momento. Inténtalo en unos minutos.`;
  return `${name} ha rechazado la conexión.`;
}
