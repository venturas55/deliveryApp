import { Router } from "express";
import * as payments from "../controllers/payments.js";
import { query } from "../db.js";
import { CECABANK_ACCEPT, CECABANK_REJECT } from "../services/cecabank.js";
import { canPayOrder, isCustomerAppScheme, orderPayment, paymentForm, verifyPaymentTicket } from "../services/customer-order-payment.js";
import { getPaymentConfig } from "../services/payment-config.js";
import { httpError } from "../services/http-error.js";
import { readToken } from "../services/web-session.js";

const router = Router();
// The Redsys path keeps working for payment links that were already issued.
router.get(["/payment/order", "/payment/redsys/order"], async (req, res) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const ticket = verifyPaymentTicket(req.query.ticket);
  const [order] = await query("SELECT * FROM orders WHERE id=? AND customer_id=?", [ticket.orderId, ticket.customerId]);
  if (!order || order.redsys_order !== ticket.reference || order.payment_method !== "online" || !canPayOrder(order))
    throw httpError(409, "Este pedido ya no admite pago. Consulta su estado en la app.");
  const config = await getPaymentConfig(order.restaurant_id, order.payment_gateway || "redsys");
  if (!config) throw httpError(503, "El pago con tarjeta no está disponible ahora mismo.");
  res.type("html").send(paymentForm(orderPayment(order, ticket.appScheme, config)));
});

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// The browser return proves nothing: only the signed notification marks an order as paid.
async function confirmedPayment(req, orderId) {
  const customer = readToken(req.cookies?.customer_session);
  if (customer?.role !== "customer") return false;
  const [order] = await query("SELECT payment_status FROM orders WHERE id=? AND customer_id=?", [orderId, customer.sub]);
  return order?.payment_status === "paid";
}

async function paymentReturn(req, res, failed) {
  const orderId = typeof req.query.order === "string" && /^\d+$/.test(req.query.order)
    ? req.query.order
    : null;
  if (!orderId) return res.redirect(303, "/");
  const appScheme = typeof req.query.appScheme === "string" &&
    isCustomerAppScheme(req.query.appScheme) ? req.query.appScheme : null;
  const trackingUrl = `/tracking?id=${encodeURIComponent(orderId)}`;
  const appReturnUrl = appScheme
    ? `${appScheme}://payment/return?order=${encodeURIComponent(orderId)}`
    : null;
  const view = failed
    ? { state: "failed", icon: "!", title: "El pago no se ha completado", text: "Tu pedido está guardado, pero el restaurante no lo preparará hasta que esté pagado. Puedes volver a intentarlo.", link: "Volver a intentarlo" }
    : await confirmedPayment(req, orderId)
      ? { state: "paid", icon: "✓", title: "Pago recibido", text: "Hemos recibido tu pago correctamente.", link: "Ver mi pedido ahora" }
      : { state: "pending", icon: "…", title: "Estamos confirmando tu pago", text: "El banco nos lo confirmará en unos segundos. Verás el resultado en tu pedido.", link: "Ver mi pedido ahora" };

  res.set("Cache-Control", "no-store").send(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">

      <title>${view.title}</title>

      ${appReturnUrl
        ? `<meta http-equiv="refresh" content="0;url=${escapeHtml(appReturnUrl)}">`
        : failed ? "" : `<meta http-equiv="refresh" content="5;url=${trackingUrl}">`}

      <style>
        * {
          box-sizing: border-box;
        }

        body {
          margin: 0;
          min-height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 24px;
          font-family: Arial, sans-serif;
          background: #f5f5f5;
          color: #222;
        }

        .payment-success {
          width: 100%;
          max-width: 500px;
          padding: 40px;
          text-align: center;
          background: #fff;
          border-radius: 16px;
          box-shadow: 0 10px 30px rgba(0, 0, 0, .08);
        }

        .payment-success__icon {
          width: 72px;
          height: 72px;
          margin: 0 auto 24px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 50%;
          background: #dcfce7;
          color: #166534;
          font-size: 38px;
          font-weight: bold;
        }

        .payment-success--pending .payment-success__icon {
          background: #fef3c7;
          color: #92400e;
        }

        .payment-success--failed .payment-success__icon {
          background: #fee2e2;
          color: #991b1b;
        }

        h1 {
          margin: 0 0 12px;
          font-size: 28px;
        }

        p {
          margin: 8px 0;
          color: #666;
          line-height: 1.5;
        }

        .redirect {
          margin-top: 24px;
          font-size: 14px;
        }

        a {
          color: #111;
          font-weight: 600;
        }
      </style>
    </head>

    <body>

      <main class="payment-success payment-success--${view.state}">

        <div class="payment-success__icon" aria-hidden="true">
          ${view.icon}
        </div>

        <h1>${view.title}</h1>

        <p>${view.text}</p>

        <p>Pedido <strong>#${escapeHtml(orderId)}</strong></p>

        ${appReturnUrl || failed ? "" : `<p class="redirect">En 5 segundos te llevaremos a tu pedido.</p>`}

        <p>
          ${appReturnUrl
            ? `<a href="${escapeHtml(appReturnUrl)}">Volver a la app ahora</a>
               · <a href="${trackingUrl}">Ver mi pedido en la web</a>`
            : `<a href="${trackingUrl}">${view.link}</a>`}
        </p>

      </main>

      ${appReturnUrl
        ? `<script>window.location.replace(${JSON.stringify(appReturnUrl)});</script>`
        : ""}
    </body>
    </html>
  `);
}

// The bank may send the browser back with GET or POST.
for (const gateway of ["redsys", "cecabank"]) {
  router.all(`/payment/${gateway}/success`, (req, res) => paymentReturn(req, res, false));
  router.all(`/payment/${gateway}/error`, (req, res) => paymentReturn(req, res, true));
}

router.post("/payment/redsys/notification", async (req, res) => {
  try {
    const result = await payments.processRedsysNotification(req.body);
    console.log("Notificación Redsys:", { pedido: String(result.orderId), pagado: result.paid });
    return res.sendStatus(200);
  } catch (error) {
    console.error("Error procesando notificación Redsys:", error.message);
    return res.sendStatus(error.status || 500);
  }
});

router.post("/payment/cecabank/notification", async (req, res) => {
  res.type("text/plain");
  try {
    const result = await payments.processCecabankNotification(req.body);
    console.log("Notificación Cecabank:", { pedido: String(result.orderId), pagado: result.paid });
    // Rejecting makes Cecabank annul the operation instead of charging the customer.
    return res.send(result.rejected ? CECABANK_REJECT : CECABANK_ACCEPT);
  } catch (error) {
    console.error("Error procesando notificación Cecabank:", error.message);
    // No accept answer: Cecabank annuls what the shop could not register.
    return res.status(error.status || 500).send(CECABANK_REJECT);
  }
});

export default router;
