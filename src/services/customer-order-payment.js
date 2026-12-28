import jwt from "jsonwebtoken";
import {httpError} from "./http-error.js";
import {publicOrigin} from "./seo.js";
import {createRedsysPayment,redsysEnvConfig} from "./redsys.js";
import {createCecabankPayment} from "./cecabank.js";

const customerAppSchemes = new Set(["massaefuoco", "massaefuoco-dev"]);
export const isCustomerAppScheme = scheme => customerAppSchemes.has(scheme);

export function canPayOrder(order) {
  return order.status !== "cancelled" &&
    ["pending", "failed"].includes(order.payment_status) && Number(order.total_cents) > 0;
}

export function orderPayment(order, appScheme, config = redsysEnvConfig(), {wallet = false} = {}) {
  const origin = publicOrigin();
  if (!origin) throw httpError(503, "Pago online no disponible: PUBLIC_URL no configurado");
  if (appScheme && !isCustomerAppScheme(appScheme))
    throw httpError(400, "Esquema de retorno de la app no válido");
  const appReturn = appScheme ? `&appScheme=${encodeURIComponent(appScheme)}` : "";
  const base = `${origin}/payment/${config.gateway}`;
  const payment = {
    config,
    order: order.redsys_order,
    amountCents: Number(order.total_cents),
    urlOk: `${base}/success?order=${order.id}${appReturn}`,
    urlKo: `${base}/error?order=${order.id}${appReturn}`,
  };
  if (config.gateway === "cecabank")
    return createCecabankPayment({...payment, description: `Pedido ${order.id}`});
  const redsys = createRedsysPayment({...payment, wallet, merchantUrl: `${base}/notification`});
  return {...redsys, fields: [
    ["Ds_SignatureVersion", redsys.signatureVersion],
    ["Ds_MerchantParameters", redsys.merchantParameters],
    ["Ds_Signature", redsys.signature],
  ]};
}

export function paymentLink(order, customerId, appScheme) {
  const ticket = jwt.sign({purpose: "order-payment", orderId: String(order.id),
    customerId: String(customerId), reference: order.redsys_order,
    ...(appScheme ? {appScheme} : {})}, process.env.JWT_SECRET,
    {algorithm: "HS256", expiresIn: "10m"});
  return `${publicOrigin()}/payment/order?ticket=${encodeURIComponent(ticket)}`;
}

export function verifyPaymentTicket(ticket) {
  try {
    const data = jwt.verify(ticket, process.env.JWT_SECRET, {algorithms: ["HS256"]});
    if (data.purpose !== "order-payment" || !data.orderId || !data.customerId || !data.reference ||
      (data.appScheme !== undefined && !isCustomerAppScheme(data.appScheme))) throw new Error();
    return data;
  } catch { throw httpError(401, "Enlace de pago caducado. Abre el pedido desde la app."); }
}

export function paymentForm(payment, {submit = false} = {}) {
  const escape = value => String(value).replace(/[&<>"']/g, char =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Pagar pedido</title>
    <style>body{font-family:system-ui;background:#f7f4ee;color:#392d27;padding:24px}main{max-width:420px;margin:15vh auto;background:white;padding:28px;border-radius:20px}button{background:#9d3d24;color:white;border:0;border-radius:12px;padding:16px;width:100%;font-size:16px}</style></head>
    <body><main><h1>Pagar pedido</h1><p>Completa el pago en la página segura del banco. Después podrás consultar el estado de tu pedido.</p>
    <form method="POST" action="${escape(payment.endpoint)}">
    ${payment.fields.map(([name,value])=>`<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join("")}
    <button type="submit">Continuar al pago seguro</button></form></main>${submit ? "<script>document.forms[0].submit()</script>" : ""}</body></html>`;
}
