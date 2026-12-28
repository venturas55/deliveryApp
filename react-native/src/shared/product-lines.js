// A cart is a list of lines: one per product and combination of options.
const NO_OPTIONS = { sizes: [], extras: [], without: [], allergens: null };
export const optionsOf = (product) => product?.options || NO_OPTIONS;

export const defaultSize = (product) => optionsOf(product).sizes.find((option) => option.isDefault);

export const lineKey = (line) =>
  [line.product_id, line.size || "", (line.extras || []).join(","), (line.without || []).join(",")].join("|");

export function changeCart(cart, line, delta) {
  const key = lineKey(line);
  const current = cart.find((item) => lineKey(item) === key);
  if (!current) return delta > 0 ? [...cart, { ...line, quantity: delta }] : cart;
  const quantity = Math.min(50, current.quantity + delta);
  return cart.map((item) => (item === current ? { ...item, quantity } : item)).filter((item) => item.quantity > 0);
}

// The server prices the order again; this only shows the same amount beforehand.
export function describeLine(product, line) {
  const { sizes, extras, without } = optionsOf(product);
  const chosen = (list, ids = []) => list.filter((option) => ids.includes(option.id));
  const size = line.size ? sizes.find((option) => option.id === line.size) : defaultSize(product);
  const added = chosen(extras, line.extras);
  const removed = chosen(without, line.without);
  const available =
    (!line.size || !!size) &&
    added.length === (line.extras || []).length &&
    removed.length === (line.without || []).length;
  return {
    available,
    size,
    added,
    removed,
    unitCents: Number(size ? size.price_cents : product.price_cents) + added.reduce((sum, option) => sum + option.price_cents, 0),
  };
}

export function pricedCart(cart, products) {
  return cart.flatMap((line) => {
    const product = products.find((item) => Number(item.id) === line.product_id);
    const detail = product && describeLine(product, line);
    return detail?.available
      ? [{ ...detail, key: lineKey(line), line, product, quantity: line.quantity, totalCents: detail.unitCents * line.quantity }]
      : [];
  });
}
export const cartTotal = (lines) => lines.reduce((sum, item) => sum + item.totalCents, 0);
export const quantityOf = (cart, productId) =>
  cart.reduce((sum, line) => sum + (line.product_id === Number(productId) ? line.quantity : 0), 0);
