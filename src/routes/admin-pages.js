import { allergenNames, optionsForm, priceCart } from "../services/product-options.js";
import { Router } from "express";
import { restaurantLogoUpload, saveRestaurantLogo } from "../services/restaurant-logo-upload.js";
import { orderNotificationSnapshot } from "../services/order-notifications.js";
import multer from "multer";
import QRCode from "qrcode";
import rateLimit from "express-rate-limit";
import { signAdmin } from "../auth.js";
import * as admin from "../controllers/admin.js";
import * as promotions from "../controllers/promotions.js";
import * as adminBroadcast from "../controllers/admin-broadcast.js";
import * as accounts from "../controllers/accounts.js";
import { httpError } from "../services/http-error.js";
import {
  presentOrder,
  labels,
  eventLabels,
} from "../services/order-presenter.js";
import {
  requireAdmin,
  setSession,
  clearSession,
  validateCsrf,
  readAdminOrderCart,
  writeAdminOrderCart,
} from "../services/web-session.js";
import { publicOrigin } from "../services/seo.js";
import { getRestaurant } from "../services/restaurants.js";
import { openingStatus, readOpening, weekHours } from "../services/opening-hours.js";
import { addClosedDay, pauseOrders, removeClosedDay, saveHours } from "../services/opening-settings.js";
import { menuCategories, moveCategory, moveProduct, renameCategory } from "../services/menu-order.js";
import { missingFields, providerNames, providerProblem } from "../services/provider-help.js";
import { localDay } from "../services/order-scheduling.js";
import { searchAddresses } from "../services/geocoding.js";
import {
  productImageUpload,
  saveProductImage,
} from "../services/product-image-upload.js";
const router = Router();
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });
const addressLimit = rateLimit({ windowMs: 60 * 1000, max: 30 });
const customerEmailUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 4 },
  fileFilter: (req, file, cb) => {
    if (["image/jpeg", "image/png", "image/gif"].includes(file.mimetype))
      return cb(null, true);
    cb(httpError(400, "ERROR MULTER: tipo de imagen no admitido."));
  },
}).single("image");
function parseCustomerEmail(req, res, next) {
  customerEmailUpload(req, res, (error) => {
    if (error) {
      const message =
        error.code === "LIMIT_FILE_SIZE"
          ? "La imagen no puede superar 5 MB."
          : error.message;
      const target = req.params.id
        ? "/admin/clientes/email/" + encodeURIComponent(req.params.id)
        : "/admin/clientes/difusion";
      return res.redirect(
        303,
        target + "?problem=" + encodeURIComponent(message),
      );
    }
    next();
  });
}
router.get("/admin/login", (req, res) =>
  res.render("admin/login", { title: "Acceso del restaurante" }),
);
router.post("/admin/login", loginLimit, validateCsrf, async (req, res) => {
  const user = await accounts.loginAdmin(req.body);
  setSession(res, "admin", signAdmin(user));
  res.redirect(303, "/admin/orders");
});
router.post("/admin/logout", validateCsrf, (req, res) => {
  clearSession(res, "admin");
  res.redirect(303, "/");
});
router.get(["/admin", "/admin.html"], (req, res) =>
  res.redirect(303, req.user ? "/admin/orders" : "/admin/login"),
);
router.use("/admin", requireAdmin);
router.use("/admin", async (req, res, next) => {
  const pathname = req.originalUrl.split("?")[0];
  if (
    req.method === "GET" &&
    pathname !== "/admin/address-search" &&
    pathname !== "/admin/order-notifications" &&
    !pathname.endsWith("/pickup-qr")
  ) {
    const snapshot = await orderNotificationSnapshot(req.user.restaurant_id);
    res.locals.orderNotificationSnapshot = JSON.stringify(snapshot);
    res.locals.adminRestaurantId = String(req.user.restaurant_id);
  }
  next();
});
router.get("/admin/address-search", addressLimit, async (req, res) => {
  try {
    return res.json(await searchAddresses(req.query.q));
  } catch {
    return res
      .status(502)
      .json({ error: "No se pudo consultar el buscador de direcciones" });
  }
});
router.get("/admin/orders", async (req, res) => {
  // Match the native initial view while retaining bookmarked grouped filters.
  const query = { ...req.query };
  if (query.status === undefined && query.filter === undefined) query.status = "new";
  const orders = await admin.adminOrders({ user: req.user, query });
  const status = query.status || "all";
  const filter = req.query.filter || "all";
  const delivery = req.query.delivery_method || "all";
  const payment = req.query.payment_method || "all";
  const url = (changes = {}) => {
    const values = { filter, status, delivery_method: delivery, payment_method: payment, ...changes };
    return "/admin/orders?" + new URLSearchParams(Object.entries(values).filter(([key, value]) => (key === "filter" || value !== "all") && value !== undefined));
  };
  const statusFilters = [["new", "Nuevos"], ["accepted", "Aceptados"], ["preparing", "Preparación"], ["ready", "Listos"], ["delivery_requested", "Buscando reparto"], ["courier_assigned", "Asignados"], ["out_for_delivery", "En reparto"], ["delivered", "Entregados"], ["cancelled", "Cancelados"], ["all", "Todos"]]
    .map(([value, label]) => ({ label, selected: status === value && filter === "all", href: url({ status: value, filter: "all" }) }));
  res.render("admin/orders", {
    title: "Pedidos",
    opening: openingStatus(await getRestaurant(req.user.restaurant_id)),
    ordersActive: true,
    filter, status, statusFilters, deliveryFilter: delivery,
    deliveryFilters: [["all", "Todos"], ["pickup", "Recogida"], ["delivery", "Reparto"]]
      .map(([value, label]) => ({ label, selected: delivery === value, href: url({ delivery_method: value }) })),
    paymentFilter: payment,
    refreshUrl: url({ before_id: req.query.before_id }),
    recentUrl: req.query.before_id ? url() : undefined,
    previousUrl: orders.length === 200 ? url({ before_id: String(orders.at(-1).id) }) : undefined,
    orders: orders.map(order => ({ ...presentOrder(order), elapsedMinutes: Math.max(0, Math.floor((Date.now() - new Date(order.created_at).getTime()) / 60000)) })),
    refresh: !req.query.before_id && !["delivered", "cancelled"].includes(status) && !["delivered", "cancelled"].includes(filter),
  });
});
router.get("/admin/kitchen", async (req, res) => {
  res.render("admin/kitchen", {
    title: "Cocina",
    kitchenActive: true,
    ...(await admin.adminKitchen(req)),
    refresh: true,
  });
});
router.get("/admin/order-notifications", async (req, res) => {
  const { afterId, since } = req.query;
  if (
    typeof afterId !== "string" ||
    !/^\d{1,20}$/.test(afterId) ||
    typeof since !== "string" ||
    !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(since)
  )
    throw httpError(400, "Cursor de avisos no válido");
  res
    .set("Cache-Control", "no-store")
    .json(
      await orderNotificationSnapshot(req.user.restaurant_id, {
        afterId,
        since,
      }),
    );
});
router.get("/admin/pedidotelefonico", async (req, res) => {
  const products = (await admin.adminProducts(req)).filter(
    (item) => Number(item.active) === 1,
  );
  const customer = req.query.phone
    ? await admin.telephoneCustomer(req.query.phone, req.user.restaurant_id)
    : null;
  const phone = String(req.query.phone || "").slice(0, 40);
  const { lines: cartItems } = priceCart(readAdminOrderCart(req), await admin.adminProductRows(req));
  res.render("admin/admin-order-create", {
    title: "Nuevo pedido",
    pedidotelefonicoActive: true,
    products,
    cartItems,
    cartTotal: cartItems.reduce((sum, item) => sum + item.lineTotal, 0),
    phone,
    customer,
    created: req.query.created === "1",
    createError:
      typeof req.query.create_error === "string"
        ? req.query.create_error
        : null,
    addressData: customer?.delivery_place_id
      ? {
          formatted_address: customer.delivery_formatted_address,
          street: customer.delivery_street,
          number: customer.delivery_number,
          city: customer.delivery_city,
          province: customer.delivery_province,
          postal_code: customer.delivery_postal_code,
          country: customer.delivery_country,
          latitude: customer.delivery_latitude,
          longitude: customer.delivery_longitude,
          place_id: customer.delivery_place_id,
        }
      : null,
  });
});
router.post(
  "/admin/pedidotelefonico/cliente",
  validateCsrf,
  async (req, res) => {
    try {
      await admin.createAdminCustomer(req);
      res.redirect(
        303,
        "/admin/pedidotelefonico?phone=" +
          encodeURIComponent(req.body.phone) +
          "&created=1",
      );
    } catch (error) {
      res.redirect(
        303,
        "/admin/pedidotelefonico?phone=" +
          encodeURIComponent(req.body.phone || "") +
          "&create_error=" +
          encodeURIComponent(
            error.status >= 500
              ? error.message
              : "No se pudo crear el usuario: " + error.message,
          ),
      );
    }
  },
);
router.post(
  "/admin/pedidotelefonico/carrito/:action",
  validateCsrf,
  async (req, res) => {
    req.body.action = req.params.action;
    const cart = await admin.updateAdminOrderCart(req);
    writeAdminOrderCart(res, cart);
    res.redirect(
      303,
      "/admin/pedidotelefonico?phone=" +
        encodeURIComponent(req.body.phone || ""),
    );
  },
);
router.post("/admin/pedidotelefonico", validateCsrf, async (req, res) => {
  const id = await admin.createAdminOrder(req);
  writeAdminOrderCart(res, []);
  res.redirect(303, "/admin/orders/" + id);
});
router.get("/admin/stats", async (req, res) => {
  const stats = await admin.adminOrderStats(req);
  res.render("admin/order-stats", {
    title: "Estadísticas de pedidos",
    statsActive: true,
    stats,
  });
});
router.get("/admin/orders/:id", async (req, res) => {
  const order = presentOrder(await admin.adminOrder(req));
  order.canMarkPaid =
    ["cash", "card_on_delivery"].includes(order.payment_method) &&
    order.payment_status !== "paid" &&
    !["cancelled", "refunded"].includes(order.payment_status) &&
    order.status !== "cancelled";
  // Prices asked before cancelling a delivery cannot be used again.
  const event = order.events.find((e) => ["delivery.quoted", "delivery.released"].includes(e.event_type));
  const payload = event?.event_type === "delivery.quoted" ? JSON.parse(event.payload_json) : null;
  const quotes = order.canQuote
    ? (payload?.quotes || (payload?.quoteId ? [payload] : [])).filter(
        (item) => item.expiresAt > Date.now(),
      )
    : [];
  const quoteErrors = payload?.errors || [];
  const events = order.events.map((e) => {
    const p = JSON.parse(e.payload_json || "{}");
    return {
      ...e,
      label: eventLabels[e.event_type] || e.event_type,
      statusLabel: p.ignored ? null : labels[p.status],
      reason: p.reason,
      feeCents: p.feeCents,
      courier: p.courier,
    };
  });
  for (const item of events)
    if (item.event_type === "payment.manual_paid")
      item.label = "Pago marcado como recibido manualmente";
  const choosing = order.canStartOwnDelivery || order.canAssignCourier;
  const couriers = choosing ? await admin.adminCouriers(req) : [];
  const mode = choosing ? await admin.adminDeliveryMode(req) : null;
  res.render("admin/order", {
    title: "Pedido #" + order.id,
    ordersActive: true,
    order,
    couriers: couriers.map((courier) => ({ ...courier, selected: courier.id === Number(order.courier_id) })),
    courierAvailable: couriers.some((courier) => courier.available),
    ownFirst: mode === "own",
    externalFirst: mode === "external",
    events,
    quotes,
    quoteErrors,
    refresh: !order.finished,
  });
});
router.get("/admin/orders/:id/pickup-qr", async (req, res) =>
  res
    .set("Cache-Control", "no-store")
    .type("png")
    .send(await admin.pickupQr(req)),
);
router.post("/admin/orders/:id/mark-paid", validateCsrf, async (req, res) => {
  await admin.markOrderPaid(req);
  res.redirect(303, "/admin/orders/" + req.params.id);
});
router.post("/admin/orders/:id/:action", validateCsrf, async (req, res) => {
  const operations = {
    status: admin.setOrderStatus,
    estimate: admin.estimateOrder,
    quote: admin.deliveryQuote,
    dispatch: admin.dispatchDelivery,
    simulate: admin.simulateDelivery,
    sync: admin.syncDelivery,
    "cancel-delivery": admin.cancelDelivery,
    "assign-courier": admin.assignOrderCourier,
    "unassign-courier": admin.unassignOrderCourier,
    "collect-on-delivery": admin.collectOnDelivery,
    refund: admin.retryRefund,
  };
  const operation = operations[req.params.action];
  if (!Object.hasOwn(operations, req.params.action))
    throw httpError(404, "Operación no encontrada");
  if (req.params.action === "dispatch")
    req.body = { provider: req.body.provider, quoteId: req.body.quoteId };
  await operation(req);
  // The list and the kitchen send their own address, so that the person stays there.
  const back = String(req.body.return_to || "");
  res.redirect(303, back === "/admin/kitchen" || /^\/admin\/orders\?[^\r\n\\]*$/.test(back) ? back : "/admin/orders/" + req.params.id);
});
router.get("/admin/products", async (req, res) => {
  const products = await admin.adminProducts(req);
  const productCategories = [
    ...new Set(products.map((product) => product.category).filter(Boolean)),
  ].sort();
  const promotionList = await promotions.adminPromotions(
    req.user.restaurant_id,
  );
  res.locals.promotionList = promotionList;
  res.locals.productCategories = productCategories;
  res.locals.promotion =
    promotionList.find(
      (item) => String(item.id) === String(req.query.promotion_edit),
    ) || null;
  const product = req.query.edit
    ? products.find((p) => String(p.id) === req.query.edit)
    : { category: "Pizzas", active: 1, sort_order: 0 };
  if (!product) throw httpError(404, "Artículo no encontrado");
  res.render("admin/products", {
    title: "Gestionar artículos",
    productsActive: true,
    products,
    product,
    optionsForm: product.options_form || optionsForm({}),
    allergens: Object.entries(allergenNames).map(([code, name]) => ({ code, name, checked: product.options_form?.allergens.includes(code) })),
    productCount: products.length,
    activeProductCount: products.filter((item) => Number(item.active) === 1)
      .length,
  });
});
const renderMenuOrder = async (req, res, merge) =>
  res.render("admin/menu-order", {
    title: "Orden de la carta",
    productsActive: true,
    categories: menuCategories(await admin.adminProducts(req)),
    merge,
  });
router.get("/admin/menu-order", (req, res) => renderMenuOrder(req, res));
router.post("/admin/menu-order/rename", validateCsrf, async (req, res) => {
  const from = String(req.body.category ?? ""), to = String(req.body.name ?? "").trim();
  if ((await renameCategory(req.user.restaurant_id, from, to, req.body.merge === "1")) === "exists")
    return renderMenuOrder(req, res.status(409), { from, to });
  const index = menuCategories(await admin.adminProducts(req)).findIndex(({ name }) => name === to);
  res.redirect(303, "/admin/menu-order#categoria-" + Math.max(0, index));
});
router.post("/admin/menu-order", validateCsrf, async (req, res) => {
  const { category, product, direction } = req.body;
  if (product !== undefined) await moveProduct(req.user.restaurant_id, product, direction);
  else await moveCategory(req.user.restaurant_id, String(category ?? ""), direction);
  const categories = menuCategories(await admin.adminProducts(req));
  const index = categories.findIndex(({ name, products }) => product === undefined ? name === category : products.some((item) => String(item.id) === String(product)));
  res.redirect(303, "/admin/menu-order#categoria-" + Math.max(0, index));
});
const pickupAddress = (restaurant) =>
  restaurant.delivery_formatted_address || [restaurant.delivery_street, restaurant.delivery_number].filter(Boolean).join(" ");
router.get("/admin/providers", async (req, res) => {
  const origin = publicOrigin();
  const restaurant = await getRestaurant(req.user.restaurant_id);
  const restaurantAddress = pickupAddress(restaurant);
  const rows = await admin.adminDeliveryProviders(req);
  const deliveryProviders = rows.map((row) => ({ ...row, label: providerNames[row.provider], selected: false }));
  const current = deliveryProviders.find((row) => row.provider === req.query.provider) || deliveryProviders.find((row) => row.enabled) || deliveryProviders[0];
  current.selected = true;
  const missing = missingFields(current, restaurantAddress);
  res.render("admin/providers", {
    title: "Proveedores de reparto",
    providersActive: true,
    deliveryProviders,
    restaurant,
    restaurantAddress,
    current: {
      ...current,
      missing,
      started: current.configured || current.enabled || Object.keys(current.settings).length > 0,
      problem: current.lastTestStatus === "error" && !missing.length ? providerProblem(current.lastTestError, current.provider) : null,
      usesRestaurantAddress: current.provider === "uber" && !!restaurantAddress,
      openAdvanced: current.provider !== "uber" && !current.settings.apiBaseUrl,
      webhookUrl: origin ? `${origin}/api/webhooks/delivery/${current.provider}/${req.user.restaurant_id}` : null,
    },
  });
});
router.post("/admin/providers/:provider", validateCsrf, async (req, res) => {
  const saved = await admin.saveAdminDeliveryProvider(req);
  // An active provider with missing data would stop the quotes of the others.
  if (saved.enabled && missingFields(saved, pickupAddress(await getRestaurant(req.user.restaurant_id))).length)
    await admin.saveAdminDeliveryProvider({ user: req.user, params: req.params, body: { enabled: "0" } });
  // The result, good or bad, is stored with the provider and shown on the page.
  if (req.body.test === "1" && saved.configured) await admin.testAdminDeliveryProvider(req).catch(() => {});
  res.redirect(303, "/admin/providers?provider=" + req.params.provider);
});
router.post("/admin/providers/:provider/test", validateCsrf, async (req, res) => {
  await admin.testAdminDeliveryProvider(req).catch(() => {});
  res.redirect(303, "/admin/providers?provider=" + encodeURIComponent(req.params.provider));
});
async function renderCouriers(req, res, access) {
  res.render("admin/couriers", {
    title: "Repartidores",
    couriersActive: true,
    mode: await admin.adminDeliveryMode(req),
    couriers: await admin.adminCouriers(req),
    saved: req.query.saved === "1",
    access,
  });
}
router.get("/admin/couriers", (req, res) => renderCouriers(req, res));
router.post("/admin/couriers/mode", validateCsrf, async (req, res) => {
  await admin.saveAdminDeliveryMode(req);
  res.redirect(303, "/admin/couriers?saved=1");
});
router.post(["/admin/couriers", "/admin/couriers/:id"], validateCsrf, async (req, res) => {
  await admin.saveAdminCourier(req);
  res.redirect(303, "/admin/couriers?saved=1");
});
router.post("/admin/couriers/:id/archive", validateCsrf, async (req, res) => {
  await admin.archiveAdminCourier(req);
  res.redirect(303, "/admin/couriers?saved=1");
});
router.post("/admin/couriers/:id/access", validateCsrf, async (req, res) => {
  const origin = publicOrigin();
  if (!origin) return renderCouriers(req, res, { name: "" });
  const { courier, token } = await admin.createAdminCourierAccess(req);
  const url = `${origin}/repartidor/acceso/${token}`;
  // Rendered instead of redirected, so that the link never reaches the history or the logs.
  res.set("Cache-Control", "no-store");
  await renderCouriers(req, res, {
    name: courier.name,
    url,
    qr: await QRCode.toDataURL(url, { width: 220, margin: 2 }),
    whatsapp: `https://wa.me/${courierPhone(courier.phone)}?text=${encodeURIComponent(`Este es tu enlace para ver tus repartos: ${url}`)}`,
  });
});
function courierPhone(phone) {
  const digits = phone.replace(/\D/g, "").replace(/^00/, "");
  return digits.length === 9 ? "34" + digits : digits;
}
router.get("/admin/payments", async (req, res) => {
  const origin = publicOrigin();
  res.render("admin/payments", {
    title: "Pagos",
    paymentsActive: true,
    gateways: (await admin.adminPaymentGateways(req)).sort((a, b) => Number(b.active) - Number(a.active)).map((gateway) => ({
      ...gateway,
      notificationUrl: origin ? `${origin}/payment/${gateway.gateway}/notification` : null,
    })),
    saved: req.query.saved === "1",
  });
});
router.post("/admin/payments/:gateway", validateCsrf, async (req, res) => {
  await admin.saveAdminPaymentGateway(req);
  res.redirect(303, "/admin/payments?saved=1");
});
router.post("/admin/payments/:gateway/activate", validateCsrf, async (req, res) => {
  await admin.activateAdminPaymentGateway(req);
  res.redirect(303, "/admin/payments?saved=1");
});
router.get("/admin/hours", async (req, res) => {
  const restaurant = await getRestaurant(req.user.restaurant_id);
  const { closed, days } = readOpening(restaurant), today = localDay(new Date());
  const week = weekHours(restaurant) || weekHours({ opening_json: '{"days":{}}' });
  res.render("admin/hours", {
    title: "Horarios",
    hoursActive: true,
    today,
    enabled: !!days,
    status: openingStatus(restaurant),
    week: week.map(({ day, name, shifts: [first = [], second = []] }) => ({ day, name, from1: first[0], to1: first[1], from2: second[0], to2: second[1] })),
    closed: closed.filter((value) => value >= today).map((value) => ({
      value,
      label: new Intl.DateTimeFormat("es-ES", { dateStyle: "full", timeZone: "UTC" }).format(new Date(value)),
    })),
    saved: req.query.saved === "1",
  });
});
for (const [path, save] of [
  ["/admin/hours", (req) => saveHours(req.user.restaurant_id, req.body)],
  ["/admin/hours/closed", (req) => addClosedDay(req.user.restaurant_id, req.body.day)],
  ["/admin/hours/closed/remove", (req) => removeClosedDay(req.user.restaurant_id, req.body.day)],
  ["/admin/hours/pause", (req) => pauseOrders(req.user.restaurant_id, req.body.time)],
])
  router.post(path, validateCsrf, async (req, res) => {
    await save(req);
    res.redirect(303, "/admin/hours?saved=1");
  });
router.get("/admin/zones", async (req, res) => {
  const zones = await admin.adminDeliveryZones(req);
  res.render("admin/zones", {
    title: "Zonas de reparto",
    zonesActive: true,
    zones,
    limited: zones.some((zone) => Number(zone.active) === 1 && zone.postal_codes?.trim()),
    saved: req.query.saved === "1",
  });
});
router.post(["/admin/zones", "/admin/zones/:id"], validateCsrf, async (req, res) => {
  await admin.saveAdminDeliveryZone(req);
  res.redirect(303, "/admin/zones?saved=1");
});
function productForm(req) {
  const price = req.body.price;
  if (typeof price !== "string" || !/^\d+(\.\d{1,2})?$/.test(price))
    throw httpError(400, "Precio no válido");
  req.body = {
    ...req.body,
    price_cents: Math.round(Number(price) * 100),
    sort_order: Number(req.body.sort_order),
    active: req.body.active === "1" ? 1 : 0,
    // The form always sends its option fields; other callers may omit them.
    ...(req.body.option_extras === undefined ? {} : { options_form: {
      base_size: req.body.option_base_size,
      sizes: req.body.option_sizes,
      extras: req.body.option_extras,
      without: req.body.option_without,
      allergens: req.body.option_allergens,
      allergens_reviewed: req.body.option_allergens_reviewed,
      share_extras: req.body.option_share_extras,
    } }),
  };
}
router.post(
  "/admin/products",
  productImageUpload,
  validateCsrf,
  saveProductImage,
  async (req, res) => {
    productForm(req);
    await admin.createProduct(req);
    res.redirect(303, "/admin/products");
  },
);
router.post(
  "/admin/products/:id/edit",
  productImageUpload,
  validateCsrf,
  saveProductImage,
  async (req, res) => {
    productForm(req);
    await admin.updateProduct(req);
    res.redirect(303, "/admin/products");
  },
);
router.post("/admin/products/:id/toggle", validateCsrf, async (req, res) => {
  req.body = { active: Number(req.body.active) };
  await admin.updateProduct(req);
  res.redirect(303, "/admin/products");
});
router.get("/admin/products/:id/delete", async (req, res) => {
  const product = (await admin.adminProducts(req)).find(
    (p) => String(p.id) === req.params.id,
  );
  if (!product) throw httpError(404, "Artículo no encontrado");
  res.render("admin/delete-product", {
    title: "Eliminar artículo",
    productsActive: true,
    product,
  });
});
router.post("/admin/products/:id/delete", validateCsrf, async (req, res) => {
  await admin.deleteProduct(req);
  res.redirect(303, "/admin/products");
});
router.post("/admin/promotions", validateCsrf, async (req, res) => {
  await promotions.savePromotion(req);
  res.redirect(303, "/admin/products#promotions");
});
router.post("/admin/promotions/:id/edit", validateCsrf, async (req, res) => {
  await promotions.savePromotion(req);
  res.redirect(303, "/admin/products#promotions");
});
router.post("/admin/promotions/:id/toggle", validateCsrf, async (req, res) => {
  await promotions.togglePromotion(req);
  res.redirect(303, "/admin/products#promotions");
});
router.post("/admin/promotions/:id/delete", validateCsrf, async (req, res) => {
  await promotions.deletePromotion(req);
  res.redirect(303, "/admin/products#promotions");
});

router.get("/admin/configs", async (req, res) => {
  const configs = await admin.adminConfigs(req);
  const addressData = configs.delivery_place_id
    ? {
        formatted_address: configs.delivery_formatted_address,
        street: configs.delivery_street,
        number: configs.delivery_number,
        city: configs.delivery_city,
        province: configs.delivery_province,
        postal_code: configs.delivery_postal_code,
        country: configs.delivery_country,
        latitude: configs.delivery_latitude,
        longitude: configs.delivery_longitude,
        place_id: configs.delivery_place_id,
      }
    : null;
  res.render("admin/configs", {
    title: "Configuración",
    configsActive: true,
    configs,
    logoSaved: req.query.logo_saved === "1",
    logoError: typeof req.query.logo_error === "string" ? req.query.logo_error : null,
    addressData,
    refresh: true,
  });
});
router.post("/admin/configs/logo", (req, res, next) => {
  restaurantLogoUpload(req, res, (error) => {
    if (error) return res.redirect(303, "/admin/configs?logo_error=" + encodeURIComponent(error.message));
    next();
  });
}, validateCsrf, async (req, res) => {
  if (!req.file) return res.redirect(303, "/admin/configs?logo_error=" + encodeURIComponent("Selecciona un logo."));
  await saveRestaurantLogo(req);
  res.redirect(303, "/admin/configs?logo_saved=1");
});
router.post("/admin/configs", validateCsrf, async (req, res) => {
  await admin.updateAdminConfigs(req);
  res.redirect(303, "/admin/configs?saved=1");
});

router.get("/admin/clientes/difusion", async (req, res) => {
  const total = await adminBroadcast.countBroadcastRecipients(req.user.restaurant_id);
  res.render("admin/customer-broadcast", {
    title: "Correo a clientes",
    clientesActive: true,
    total,
    sent: req.query.sent == null ? null : Number(req.query.sent),
    failed: req.query.failed == null ? null : Number(req.query.failed),
    resultTotal: req.query.total == null ? null : Number(req.query.total),
    hasResult: req.query.total != null,
    problem: typeof req.query.problem === "string" ? req.query.problem : null,
  });
});
router.post(
  "/admin/clientes/difusion",
  parseCustomerEmail,
  validateCsrf,
  async (req, res) => {
    try {
      const result = await adminBroadcast.sendCustomerBroadcast(
        req.body,
        req.file,
        req.user.restaurant_id,
      );
      res.redirect(
        303,
        "/admin/clientes/difusion?sent=" +
          result.sent +
          "&failed=" +
          result.failed +
          "&total=" +
          result.total,
      );
    } catch (error) {
      res.redirect(
        303,
        "/admin/clientes/difusion?problem=" + encodeURIComponent(error.message),
      );
    }
  },
);

router.get("/admin/clientes/email/:id", async (req, res) => {
  const customer = await admin.getClientes(req.params.id, req.user.restaurant_id);

  res.render("admin/customer-email", {
    title: "Correo a cliente",
    customer,
    hasResult: req.query.sent === "1",
    problem: typeof req.query.problem === "string" ? req.query.problem : null,
  });
});
router.post(
  "/admin/clientes/email/:id",
  parseCustomerEmail,
  validateCsrf,
  async (req, res) => {
    try {
      const customer = await admin.getClientes(req.params.id, req.user.restaurant_id);
      const result = await adminBroadcast.sendCustomerEmail(
        customer,
        req.body,
        req.file,
      );
      res.redirect(
        303,
        "/admin/clientes/email/" +
          req.params.id +
          "?sent=" +
          result.sent +
          "&failed=" +
          result.failed +
          "&success=" +
          encodeURIComponent("Mensaje enviado correctamente"),
      );
    } catch (error) {
      res.redirect(
        303,
        "/admin/clientes/email/" +
          req.params.id +
          "?problem=" +
          encodeURIComponent(error.message),
      );
    }
  },
);
router.get("/admin/clientes", async (req, res) => {
  const clientes = await admin.getClientes(null, req.user.restaurant_id);
  //console.log(clientes);
  res.render("admin/clientes", {
    title: "Clientes",
    clientesActive: true,
    clientes,
    restaurantId: req.user.restaurant_id,
  });
});
router.get("/admin/cliente/:id", async (req, res) => {
  const customer = await admin.getClientes(req.params.id, req.user.restaurant_id);
  //console.log(customer);
  res.render("admin/cliente", {
    title: "Cliente",
    clientesActive: true,
    customer,
    restaurantId: req.user.restaurant_id,
  });
});

export default router;
