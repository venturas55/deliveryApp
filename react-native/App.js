import { LocaleProvider, useLocale } from "./src/i18n/LocaleProvider";
import { formatMoney } from "./src/i18n/index";
import { LocalizedAlert as Alert } from "./src/i18n/LocaleProvider";
import { t } from "./src/i18n/index";
import {
  useTheme,
  useThemedStyles,
  ThemeProvider,
  ThemeToggle,
} from "./src/shared/theme";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  Platform,
  ScrollView,
  RefreshControl,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import {
  api,
  logoutSession,
  restoreSession,
  saveSession,
  setAuthLostHandler,
  getSessionRole,
} from "./src/api";
import { productImageUrl, RESTAURANT_ID } from "./src/config";
import ProductOptions, { allergenText, lineDetails, priceText } from "./src/shared/ProductOptions";
import { cartTotal, changeCart, optionsOf, pricedCart, quantityOf } from "./src/shared/product-lines";
import { CONTENT_MAX_WIDTH, ContentPane, Grid, TABLET_WIDTH, layoutScale, useAvailableWidth, useContentLayout } from "./src/shared/layout";
import Constants from "expo-constants";
import OrdersPanel from "./src/OrdersPanel";
import CustomerAccount from "./src/CustomerAccount";
import CustomerNotices from "./src/CustomerNotices";
import AdminNavigator from "./src/admin/AdminNavigator";
import {
  GoogleOneTapSignIn,
  isCancelledResponse,
  isNoSavedCredentialFoundResponse,
  isSuccessResponse,
} from "react-native-nitro-google-signin";

const money = formatMoney;
const PRODUCT_MIN_WIDTH = 270;
const Button = ({ title, onPress, secondary = false, disabled = false }) => {
  const styles = useThemedStyles(baseStyles);
  return (
    <TouchableOpacity
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        secondary && styles.secondary,
        disabled && { opacity: 0.5 },
      ]}
    >
      <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{t(title)}</Text>
    </TouchableOpacity>
  );
};
const Field = ({
  value,
  onChangeText,
  placeholder,
  secureTextEntry,
  keyboardType,
}) => {
  const { color } = useTheme();
  const styles = useThemedStyles(baseStyles);
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={t(placeholder)}
      placeholderTextColor={color("#817d75", "placeholderTextColor")}
      secureTextEntry={secureTextEntry}
      keyboardType={keyboardType}
      autoCapitalize={keyboardType === "email-address" ? "none" : "sentences"}
      style={styles.input}
    />
  );
};

// With several columns the button goes below the text, so narrow cards stay readable.
function ProductCard({ product, quantity, onPress }) {
  const styles = useThemedStyles(baseStyles);
  const tile = useContentLayout(PRODUCT_MIN_WIDTH).columns > 1;
  const image = productImageUrl(product.image_url);
  return (
    <View style={styles.card}>
      {image && (
        <Image
          source={{ uri: image }}
          style={styles.productImage}
          resizeMode="cover"
          accessibilityLabel={product.image_description || product.name}
        />
      )}
      <View style={tile ? styles.productTile : styles.productRow}>
        <View style={tile ? undefined : { flex: 1 }}>
          <Text style={styles.product}>{product.name}</Text>
          <Text style={styles.muted}>{product.description || product.category}</Text>
          {!!optionsOf(product).allergens && <Text style={styles.muted}>{allergenText(product)}</Text>}
          <Text style={styles.price}>{priceText(product)}</Text>
        </View>
        <Button
          title={
            product.hasOptions
              ? t(quantity ? "Elegir ({{v0}})" : "Elegir", { v0: quantity })
              : t(quantity ? `Añadir + ${quantity}` : "Añadir")
          }
          onPress={onPress}
        />
      </View>
    </View>
  );
}

function ClientNavigator({ onAdminAccess }) {
  const { color } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const { fontScale } = useWindowDimensions();
  const [availableWidth, measureWidth] = useAvailableWidth();
  const tablet = availableWidth >= TABLET_WIDTH;
  // Room for two panes: menu and order, or order and checkout.
  const wide = availableWidth >= 900 * layoutScale(fontScale);
  const [token, setToken] = useState(null),
    [profile, setProfile] = useState(null),
    [screen, setScreen] = useState("menu"),
    [menu, setMenu] = useState([]),
    [restaurant, setRestaurant] = useState(null),
    [deliveryPricing, setDeliveryPricing] = useState(null),
    [orders, setOrders] = useState([]),
    [cart, setCart] = useState([]),
    [choosing, setChoosing] = useState(null),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [authMode, setAuthMode] = useState("login"),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [name, setName] = useState("");
  const [timeSlots, setTimeSlots] = useState([]);
  const [opening, setOpening] = useState(null);
  const closed = opening?.open === false;
  const [scheduledFor, setScheduledFor] = useState("");
  const [timeSlotsLoading, setTimeSlotsLoading] = useState(false);
  async function refreshTimeSlots() {
    setTimeSlotsLoading(true);
    try {
      const data = await api(`/public/menu?restaurant_id=${encodeURIComponent(restaurant?.id || RESTAURANT_ID || "")}`);
      setTimeSlots(data.time_slots || []);
      setOpening(data.opening || null);
    } catch (e) { setError(e.message); }
    finally { setTimeSlotsLoading(false); }
  }
  const [pickup, setPickup] = useState(false),
    [paymentChoice, setPayment] = useState("online"),
    [onlinePayment, setOnlinePayment] = useState(true),
    [phone, setPhone] = useState(""),
    [notes, setNotes] = useState("");
  const payment = paymentChoice === "online" && !onlinePayment ? "cash" : paymentChoice;
  const [promoInput, setPromoInput] = useState(""),
    [promoCode, setPromoCode] = useState(""),
    [promo, setPromo] = useState(null),
    [promoError, setPromoError] = useState("");
  const [activeCategory, setActiveCategory] = useState("");
  const restaurantLogo = productImageUrl(restaurant?.logo_url);
  const [logoFailed, setLogoFailed] = useState(false);
  useEffect(() => setLogoFailed(false), [restaurantLogo]);
  const menuScroll = useRef(null);
  const ordersPanel = useRef(null);
  const refreshInFlight = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const categoryOffsets = useRef({});
  const menuCategories = useMemo(() => {
    const groups = new Map();
    menu.forEach((product) => {
      const category =
        typeof product.category === "string" && product.category.trim()
          ? product.category.trim()
          : "Otros";
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(product);
    });
    return [...groups].map(([name, products]) => ({ name, products }));
  }, [menu]);
  const cartLines = useMemo(() => pricedCart(cart, menu), [cart, menu]);
  const quantities = cartLines.reduce((sum, item) => sum + item.quantity, 0);
  const addToCart = (line, delta = 1) =>
    setCart((current) => changeCart(current, line, delta));
  useEffect(() => {
    setActiveCategory(menuCategories[0]?.name || "");
  }, [menuCategories]);
  useEffect(() => {
    setAuthLostHandler(() => {
      setToken(null);
      setProfile(null);
      setOrders([]);
      setScreen("auth");
      setError("La sesión ha caducado. Inicia sesión de nuevo.");
    });
    return () => setAuthLostHandler(null);
  }, []);
  function selectCategory(category) {
    const offset = categoryOffsets.current[category];
    if (offset === undefined) return;
    setActiveCategory(category);
    menuScroll.current?.scrollTo({
      y: Math.max(0, offset - 12),
      animated: true,
    });
  }
  function updateActiveCategory(event) {
    const scrollY = event.nativeEvent.contentOffset.y + 48;
    let current = menuCategories[0]?.name || "";
    for (const category of menuCategories) {
      const offset = categoryOffsets.current[category.name];
      if (offset !== undefined && offset <= scrollY) current = category.name;
      else break;
    }
    setActiveCategory((previous) =>
      previous === current ? previous : current,
    );
  }
  const total = cartTotal(cartLines);
  const discountCents = Number(promo?.discount_cents || 0);
  const promoItems = JSON.stringify(cartLines.map((item) => item.line));
  // The discount depends on the cart, so the server calculates it again after each change.
  useEffect(() => {
    setPromo(null);
    if (!promoCode || promoItems === "[]") return;
    let alive = true;
    api("/public/promo", {
      method: "POST",
      body: JSON.stringify({ restaurant_id: restaurant?.id, promo_code: promoCode, items: JSON.parse(promoItems) }),
    })
      .then((data) => {
        if (alive) setPromo(data);
      })
      .catch((e) => {
        if (!alive) return;
        setPromoCode("");
        setPromoError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [promoCode, promoItems, restaurant?.id]);
  const deliveryCents = pickup
    ? 0
    : deliveryPricing
      ? total >= Number(deliveryPricing.free_from_cents)
        ? 0
        : Number(deliveryPricing.base_cents)
      : null;
  async function refreshProfile(auth = token, syncFields = true) {
    if (!auth) return;
    const p = await api("/customer-auth/me", {}, auth);
    setProfile(p);
    if (syncFields) {
      setName(p.name || "");
      setPhone(p.phone || "");
      setNotes(p.delivery_notes || "");
    }
  }
  async function refreshOrders(auth = token) {
    if (auth) setOrders(await api("/customer/orders?filter=all", {}, auth));
  }
  async function refreshMenu() {
    const m = await api(`/public/menu${RESTAURANT_ID ? `?restaurant_id=${encodeURIComponent(RESTAURANT_ID)}` : ""}`);
    setMenu(m.products || []);
    setRestaurant(m.restaurant);
    setTimeSlots(m.time_slots || []);
    setOpening(m.opening || null);
    setOnlinePayment(m.online_payment !== false);
    setDeliveryPricing(
      m.delivery_pricing ||
        (m.restaurant
          ? {
              base_cents: m.restaurant.delivery_base_cents,
              free_from_cents: m.restaurant.free_delivery_from_cents,
            }
          : null),
    );
  }
  async function refreshClient() {
    if (refreshInFlight.current || busy) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    setError("");
    try {
      const results = await Promise.allSettled([
        refreshMenu(),
        token ? refreshProfile(token, false) : Promise.resolve(),
        ordersPanel.current ? ordersPanel.current.refresh() : refreshOrders(),
      ]);
      const failure = results.find(result => result.status === "rejected");
      if (failure) setError(failure.reason.message || "No se pudo actualizar.");
    } finally {
      refreshInFlight.current = false;
      setRefreshing(false);
    }
  }
  useEffect(() => {
    (async () => {
      try {
        await refreshMenu();
        const restored = await restoreSession();
        if (restored) {
          setToken(restored);
          await Promise.all([
            refreshProfile(restored),
            refreshOrders(restored),
          ]);
        } else {
          // An expired session does not hide the menu either.
          setScreen("menu");
        }
      } catch (e) {
        setError(e.message);
      } finally {
        setLoading(false);
      }
    })();
  }, []);
  useEffect(() => {
    async function handlePaymentReturn(url) {
      let destination;
      try {
        destination = new URL(url);
      } catch {
        return;
      }
      if (
        destination.protocol !== `${Constants.expoConfig?.scheme}:` ||
        destination.hostname !== "payment" ||
        destination.pathname !== "/return"
      )
        return;
      setError("");
      setScreen("orders");
      try {
        const auth = await restoreSession();
        if (auth) await refreshOrders(auth);
      } catch (e) {
        setError(e.message);
      }
    }
    const subscription = Linking.addEventListener("url", ({ url }) =>
      handlePaymentReturn(url),
    );
    Linking.getInitialURL()
      .then((url) => {
        if (url) return handlePaymentReturn(url);
      })
      .catch((e) => setError(e.message));
    return () => subscription.remove();
  }, []);
  async function authenticate() {
    setBusy(true);
    setError("");
    try {
      if (!restaurant?.id) throw new Error("No se pudo cargar el restaurante. Recarga la carta.");
      const data = await api(`/customer-auth/${authMode}`, {
        method: "POST",
        body: JSON.stringify(
          authMode === "login"
            ? { email, password, restaurant_id: restaurant?.id }
            : { name, email, password, restaurant_id: restaurant?.id },
        ),
      });
      const auth = await saveSession(data);
      setToken(auth);
      setProfile(data.customer);
      setScreen(quantities ? "cart" : "menu");
      await refreshProfile(auth);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function authenticateWithGoogle() {
    setBusy(true);
    setError("");

    try {
      if (!restaurant?.id) throw new Error("No se pudo cargar el restaurante. Recarga la carta.");
      const config = await api("/customer-auth/google/config");

      console.log("GOOGLE CONFIG:", {
        enabled: config.enabled,
        clientId: config.clientId,
        hasNonce: !!config.nonce,
        hasChallenge: !!config.challenge,
        iosClientId: Constants.expoConfig?.extra?.googleIosClientId,
      });

      if (!config.enabled) {
        throw new Error(
          "El acceso con Google no está configurado en el servidor.",
        );
      }
      GoogleOneTapSignIn.configure({
        webClientId: config.clientId,
        iosClientId: Constants.expoConfig?.extra?.googleIosClientId,
        nonce: config.nonce,
        scopes: ["email", "profile"],
      });

      console.log("GOOGLE: configure OK");

      await GoogleOneTapSignIn.checkPlayServices();

      console.log("GOOGLE: checkPlayServices OK");

      let response = await (Platform.OS === "ios"
        ? GoogleOneTapSignIn.presentExplicitSignIn()
        : GoogleOneTapSignIn.signIn());

      if (isNoSavedCredentialFoundResponse(response)) {
        console.log("GOOGLE: createAccount");
        response = await GoogleOneTapSignIn.createAccount();
      }

      if (isNoSavedCredentialFoundResponse(response)) {
        console.log("GOOGLE: presentExplicitSignIn fallback");
        response = await GoogleOneTapSignIn.presentExplicitSignIn();
      }

      if (isCancelledResponse(response)) {
        console.log("GOOGLE: cancelled");
        return;
      }

      if (!isSuccessResponse(response)) {
        console.log("GOOGLE: response not successful");
        throw new Error("No se pudo iniciar sesión con Google.");
      }

      const credential = response.data.idToken;

      console.log("GOOGLE: idToken received:", !!credential);

      if (!credential) {
        throw new Error("Google no devolvió un token de acceso.");
      }

      console.log("GOOGLE: sending token to backend");

      const data = await api("/customer-auth/google/native", {
        method: "POST",
        body: JSON.stringify({
          credential,
          challenge: config.challenge,
          restaurant_id: restaurant?.id,
        }),
      });

      console.log("GOOGLE: backend authentication OK");

      const auth = await saveSession(data);
      setToken(auth);
      setProfile(data.customer);
      setScreen(quantities ? "cart" : "menu");

      await Promise.all([refreshProfile(auth), refreshOrders(auth)]);
    } catch (e) {
      console.error("GOOGLE LOGIN ERROR:", e);
      console.error("GOOGLE ERROR MESSAGE:", e?.message);
      console.error("GOOGLE ERROR CODE:", e?.code);
      console.error("GOOGLE ERROR STACK:", e?.stack);

      setError(e?.message || "Error iniciando sesión con Google.");
    } finally {
      setBusy(false);
    }
  }
  async function checkout() {
    setBusy(true);
    setError("");
    try {
      if (!restaurant?.id) throw new Error("No se pudo cargar el restaurante. Recarga la carta.");
      if (payment === "card_on_delivery" && !pickup)
        throw new Error("El pago al recoger requiere recogida en el local.");
      if (!phone.trim())
        throw new Error("Añade un teléfono a tu perfil antes de pedir.");
      if (!pickup && !profile?.delivery_place_id)
        throw new Error(
          "Guarda una dirección validada en Mi cuenta, o elige recogida en local.",
        );
      const items = cartLines.map((item) => item.line);
      const order = await api(
        "/orders",
        {
          method: "POST",
          body: JSON.stringify({
            items,
            restaurant_id: restaurant?.id,
            delivery_method: pickup ? "pickup" : "delivery",
            payment_method: payment,
            promo_code: promoCode,
            timing_mode: scheduledFor ? "scheduled" : "asap",
            scheduled_for: scheduledFor,
            customer_name: profile.name,
            customer_phone: phone,
            delivery_notes: notes,
          }),
        },
        token,
      );
      setCart([]);
      setPromoCode("");
      setPromoInput("");
      setScheduledFor("");
      setScreen("order");
      if (payment === "online") {
        const { url } = await api(
          `/customer/orders/${order.id}/payment`,
          {
            method: "POST",
            body: JSON.stringify({ appScheme: Constants.expoConfig?.scheme }),
          },
          token,
        );
        await Linking.openURL(url);
      }
      await refreshOrders();
      Alert.alert(
        "Pedido realizado",
        `Pedido #${order.id} - ${money(order.total_cents)}`,
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    let logoutError = "";
    try {
      await logoutSession();
    } catch (e) {
      logoutError = `Se cerró la sesión localmente, pero no se pudo revocar en el servidor: ${e.message}`;
    } finally {
      setToken(null);
      setProfile(null);
      setOrders([]);
      setScreen("auth");
      setError(logoutError);
    }
  }
  if (loading)
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator size="large" color={color("#9d3d24", "color")} />
      </SafeAreaView>
    );
  const nav = (
    <View style={styles.nav}>
      {[
        ["menu", "Carta"],
        ["cart", `Carrito (${quantities})`],
        ["orders", "Pedidos"],
        ["account", token ? "Mi cuenta" : "Login"],
      ].map(([key, label]) => (
        <Text
          key={key}
          onPress={() => {
            setError("");
            if (
              (key === "orders" || key === "account") &&
              !token
            ) {
              setScreen("auth");
              return;
            }
            setScreen(key);
            if (key === "orders") refreshOrders();
          }}
          style={[styles.navItem, tablet && styles.navItemTablet, screen === key && styles.navActive]}
        >{t(label)}</Text>
      ))}
    </View>
  );
  const cartList = (
    <>
      <Text style={styles.title}>{t("Tu pedido")}</Text>
      {!quantities && (
        <Text style={styles.muted}>{t("Aún no has añadido pizzas.")}</Text>
      )}
      {cartLines.length < cart.length && (
        <Text style={styles.muted}>{t("Hemos quitado de tu pedido artículos que ya no están disponibles o han cambiado.")}</Text>
      )}
      {cartLines.map((item) => (
        <View style={styles.cartRow} key={item.key}>
          <View style={{ flex: 1 }}>
            <Text style={styles.product}>{item.product.name}</Text>
            {!!lineDetails(item) && <Text style={styles.muted}>{lineDetails(item)}</Text>}
          </View>
          <View style={styles.stepper}>
            <Text
              onPress={() => addToCart(item.line, -1)}
              style={styles.step}
            >{t("-")}</Text>
            <Text style={styles.cartText}>{item.quantity}</Text>
            <Text
              onPress={() => addToCart(item.line)}
              style={styles.step}
            >{t("+")}</Text>
          </View>
          <Text style={styles.cartText}>{money(item.totalCents)}</Text>
        </View>
      ))}
      <Text style={styles.total}>{t("Subtotal {{v0}}", { v0: t(money(total)) })}</Text>
    </>
  );
  const splitCart = wide && quantities > 0;
  const contentWidth =
    screen === "menu" || screen === "orders" || (screen === "cart" && splitCart)
      ? CONTENT_MAX_WIDTH
      : 640;
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header} onLayout={measureWidth}>
        {/* Logo, nombre del restaurante y botón de tema */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            width: "100%",
          }}
        >
          {restaurantLogo && !logoFailed && (
            <Image
              source={{ uri: restaurantLogo }}
              accessibilityLabel={t("Logo de {{v0}}", { v0: t(restaurant?.name || "restaurante") })}
              resizeMode="contain"
              onError={() => setLogoFailed(true)}
              style={styles.restaurantLogo}
            />
          )}
          <Text
            style={[styles.brand, { flex: 1, minWidth: 0, marginRight: 8 }]}
            numberOfLines={1}
          >{t(restaurant?.name || "Massa e fuoco Dev")}</Text>

          <ThemeToggle small />
        </View>

        <Text style={styles.sub}>{t("Pide tus pizzas favoritas.")}</Text>

        {!token && (
          <TouchableOpacity
            accessibilityRole="button"
            onPress={onAdminAccess}
            style={{ paddingVertical: 12 }}
          >
            <Text style={styles.sub}>{t("Acceso restaurante")}</Text>
          </TouchableOpacity>
        )}
      </View>
      {nav}
      {screen === "menu" && menuCategories.length > 0 && (
        <View style={styles.categoryBar}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.categoryList}
          >
            {menuCategories.map(({ name }) => {
              const active = activeCategory === name;
              return (
                <TouchableOpacity
                  key={name}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => selectCategory(name)}
                  style={[
                    styles.categoryChip,
                    active && styles.categoryChipActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.categoryChipText,
                      active && styles.categoryChipTextActive,
                    ]}
                  >{name === "Otros" ? t("Otros") : name}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      )}
      <View style={{ flex: 1, flexDirection: "row" }}>
      <ContentPane>
      <ScrollView
        ref={menuScroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { maxWidth: contentWidth }]}
        onScroll={screen === "menu" ? updateActiveCategory : undefined}
        scrollEventThrottle={100}
        alwaysBounceVertical
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refreshClient}
            enabled={!busy}
            tintColor={color("#9d3d24", "color")}
            colors={[color("#9d3d24", "color")]}
          />
        }
      >
        {error ? <Text style={styles.error}>{t(error)}</Text> : null}
        {closed && (screen === "menu" || screen === "cart") && (
          <View accessibilityLiveRegion="polite" style={styles.closed}>
            <Text style={styles.closedTitle}>{t(opening.paused ? "Ahora no aceptamos pedidos" : "Cerrado ahora")}</Text>
            {!!opening.next && <Text style={styles.closedText}>{t("Volvemos {{v0}}", { v0: t(opening.next) })}</Text>}
            {timeSlots.length > 0 && <Text style={styles.closedText}>{t("Puedes dejar tu pedido programado para hoy.")}</Text>}
          </View>
        )}
        {screen === "menu" && (
          <>
            <Text style={styles.title}>{t("Nuestra carta")}</Text>
            <Text style={styles.muted}>{t("Si tienes alguna alergia, avisa al restaurante antes de pedir.")}</Text>
            {menuCategories.map(({ name, products }) => (
              <View
                key={name}
                onLayout={({ nativeEvent }) => {
                  categoryOffsets.current[name] = nativeEvent.layout.y;
                }}
              >
                <Text style={styles.categoryHeading}>{name === "Otros" ? t("Otros") : name}</Text>
                <View style={styles.products}>
                  <Grid minWidth={PRODUCT_MIN_WIDTH}>
                    {products.map((p) => (
                      <ProductCard
                        key={String(p.id)}
                        product={p}
                        quantity={quantityOf(cart, p.id)}
                        onPress={() =>
                          p.hasOptions ? setChoosing(p) : addToCart({ product_id: Number(p.id) })
                        }
                      />
                    ))}
                  </Grid>
                </View>
              </View>
            ))}
          </>
        )}
        {screen === "auth" && (
          <>
            <Text style={styles.title}>{t(authMode === "login" ? "Entrar" : "Crear cuenta")}</Text>
            {authMode === "register" && (
              <Field value={name} onChangeText={setName} placeholder={t("Nombre")} />
            )}
            <Field
              value={email}
              onChangeText={setEmail}
              placeholder={t("Correo electrónico")}
              keyboardType="email-address"
            />
            <Field
              value={password}
              onChangeText={setPassword}
              placeholder={t("Contraseña (mínimo 8 caracteres)")}
              secureTextEntry
            />
            <Button
              title={
                t(busy
                  ? "Conectando:"
                  : authMode === "login"
                    ? "Iniciar sesión"
                    : "Registrarme")
              }
              onPress={authenticate}
              disabled={busy}
            />
            <Button
              secondary
              title={t(authMode === "login" ? "Crear cuenta" : "Ya tengo cuenta")}
              onPress={() =>
                setAuthMode(authMode === "login" ? "register" : "login")
              }
            />
            {authMode === "login" && (
              <>
                <Text style={styles.or}>{t("o")}</Text>
                <Button
                  secondary
                  title={
                    t(busy ? "Conectando con Google?" : "Continuar con Google")
                  }
                  onPress={authenticateWithGoogle}
                  disabled={busy}
                />
              </>
            )}
          </>
        )}
        {screen === "cart" && (
          <View style={splitCart && styles.split}>
            <View style={splitCart && styles.splitPane}>
            {cartList}
            {!!quantities && (
              <>
                {!pickup && (
                  <Text style={[styles.muted, { textAlign: "right" }]}>{t(deliveryCents === null
                      ? "Coste de env\u00edo no disponible"
                      : `Env\u00edo ${money(deliveryCents)}`)}</Text>
                )}
                {discountCents > 0 && (
                  <Text style={[styles.muted, { textAlign: "right" }]}>{t("Descuento ({{v0}}) −{{v1}}", { v0: promo.code, v1: money(discountCents) })}</Text>
                )}
                {deliveryCents !== null && (
                  <Text style={styles.total}>{t("Total {{v0}}", { v0: t(money(total - discountCents + deliveryCents)) })}</Text>
                )}
                <Text style={styles.label}>{t("Código de descuento")}</Text>
                <View style={[styles.row, { alignItems: "center" }]}>
                  <TextInput
                    value={promoInput}
                    onChangeText={setPromoInput}
                    placeholder={t("Código de descuento")}
                    placeholderTextColor={color("#817d75", "placeholderTextColor")}
                    accessibilityLabel={t("Código de descuento")}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={32}
                    editable={!promoCode}
                    style={[styles.input, { flex: 1, marginTop: 12, marginBottom: 0 }]}
                  />
                  <Button
                    secondary
                    title={t(promoCode ? "Quitar" : "Aplicar")}
                    disabled={busy || (!promoCode && !promoInput.trim())}
                    onPress={() => {
                      setPromoError("");
                      setPromoCode(promoCode ? "" : promoInput.trim().toUpperCase());
                      if (promoCode) setPromoInput("");
                    }}
                  />
                </View>
                {!!promo?.description && <Text style={styles.muted}>{t(promo.description)}</Text>}
                {!!promoError && <Text accessibilityLiveRegion="polite" style={[styles.error, { marginTop: 12, marginBottom: 0 }]}>{t(promoError)}</Text>}
              </>
            )}
            </View>
            <View style={splitCart && styles.splitPane}>
            {!!quantities && !token && (
              <>
                <Button title={t("Acceder y continuar")} onPress={() => setScreen("auth")} />
                <Text style={styles.muted}>{t("Inicia sesión o crea tu cuenta para confirmar. Conservaremos tu carrito.")}</Text>
              </>
            )}
            {!!quantities && !!token && (
              <>
                <Text style={styles.label}>{t("Entrega")}</Text>
                <View style={styles.row}>
                  <Button
                    secondary={pickup}
                    title={t("A domicilio")}
                    onPress={() => {
                      setPickup(false);
                      if (payment === "card_on_delivery") setPayment("online");
                    }}
                  />
                  <Button
                    secondary={!pickup}
                    title={t("Recogida")}
                    onPress={() => setPickup(true)}
                  />
                </View>
                <Text style={styles.muted}>{t(pickup
                    ? "Recogerás el pedido en el local."
                    : profile?.delivery_formatted_address ||
                      "Usaremos tu Dirección guardada en la cuenta.")}</Text>
                <Text style={styles.label}>{t("Hora solicitada")}</Text>
                <Text style={styles.muted}>{t("Hoy · Europe/Madrid")}</Text>
                {!closed && <Button secondary={!!scheduledFor} title={t("Lo antes posible")}
                  onPress={() => setScheduledFor("")} />}
                <Button secondary title={t("Actualizar horas")} onPress={refreshTimeSlots} disabled={timeSlotsLoading} />
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View style={styles.row}>
                    {timeSlots.map(slot => <Button key={slot.value} title={slot.label}
                      secondary={scheduledFor !== slot.value} onPress={() => setScheduledFor(slot.value)} />)}
                  </View>
                </ScrollView>
                {!!scheduledFor && <Text style={styles.muted}>{t("Hora solicitada: {{v0}}", {v0: timeSlots.find(slot => slot.value === scheduledFor)?.label || t("Actualizar horas")})}</Text>}
                <Text style={styles.label}>{t("Pago")}</Text>
                <View style={[styles.row, { flexWrap: "wrap" }]}>
                  {onlinePayment && <Button
                    secondary={payment !== "online"}
                    title={t("Tarjeta")}
                    onPress={() => setPayment("online")}
                  />}
                  <Button
                    secondary={payment !== "cash"}
                    title={t("Efectivo")}
                    onPress={() => setPayment("cash")}
                  />
                  {pickup && <Button
                    secondary={payment !== "card_on_delivery"}
                    title={t("Tarjeta al recoger")}
                    onPress={() => setPayment("card_on_delivery")}
                  />}
                </View>
                <Text style={styles.muted}>{t(payment === "online"
                    ? "Pago seguro con tarjeta en la página del banco."
                    : payment === "card_on_delivery"
                      ? "Paga con tarjeta al recoger en el local."
                      : pickup
                        ? "Paga en efectivo al recoger en el local."
                        : "Paga en efectivo al recibir el pedido.")}</Text>
                <Button
                  title={t(busy ? "Enviando pedido" : "Confirmar pedido")}
                  onPress={checkout}
                  disabled={busy || (closed && !scheduledFor)}
                />
              </>
            )}
            </View>
          </View>
        )}
        {screen === "orders" && <OrdersPanel ref={ordersPanel} token={token} />}
        {screen === "order" && (
          <>
            <Text style={styles.title}>{t("Pedido enviado")}</Text>
            <Text style={styles.muted}>{t("Puedes consultar el estado desde \"Pedidos\".")}</Text>
            <Button
              title={t("Ver pedidos")}
              onPress={() => {
                setScreen("orders");
                refreshOrders();
              }}
            />
          </>
        )}
        {screen === "account" && (
          <CustomerAccount profile={profile} token={token} onUpdated={refreshProfile} onLogout={logout} />
        )}
      </ScrollView>
      </ContentPane>
      {screen === "menu" && wide && (
        <View style={styles.cartPane}>
          <ScrollView contentContainerStyle={styles.cartPaneContent}>{cartList}</ScrollView>
          {quantities > 0 && (
            <View style={styles.cartPaneAction}>
              <Button
                title={t("Ver pedido")}
                onPress={() => {
                  setError("");
                  setScreen("cart");
                }}
              />
            </View>
          )}
        </View>
      )}
      </View>
      <CustomerNotices
        token={token}
        onOpen={() => {
          setError("");
          setScreen("orders");
          if (ordersPanel.current) ordersPanel.current.refresh();
        }}
      />
      {choosing && (
        <ProductOptions
          product={choosing}
          onClose={() => setChoosing(null)}
          onAdd={(line) => {
            addToCart(line);
            setChoosing(null);
          }}
        />
      )}
      {screen === "menu" && !wide && quantities > 0 && (
        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => {
            setError("");
            setScreen("cart");
          }}
          style={styles.cartBar}
        >
          <Text style={styles.buttonText}>{t(quantities === 1 ? "{{v0}} artículo · {{v1}}" : "{{v0}} artículos · {{v1}}", { v0: quantities, v1: money(total) })}</Text>
          <Text style={styles.buttonText}>{t("Ver pedido")}</Text>
        </TouchableOpacity>
      )}
    </SafeAreaView>
  );
}
function AppContent() {
  const { ready: localeReady } = useLocale();
  const { color } = useTheme();
  const styles = useThemedStyles(baseStyles);
  const { dark, ready } = useTheme();
  const adminOnly = Constants.expoConfig?.extra?.appTarget === "admin";
  const [mode, setMode] = useState(null);
  useEffect(() => {
    let alive = true;
    getSessionRole()
      .then((role) => {
        if (alive) setMode(adminOnly || role === "admin" ? "admin" : "client");
      })
      .catch(() => {
        if (alive) setMode(adminOnly ? "admin" : "client");
      });
    return () => {
      alive = false;
    };
  }, [adminOnly]);
  return (
    <SafeAreaProvider>
      <StatusBar barStyle={dark ? "light-content" : "dark-content"} />
      {!ready || !localeReady || mode === null ? (
        <SafeAreaView style={styles.center}>
          <ActivityIndicator color={color("#9d3d24", "color")} />
        </SafeAreaView>
      ) : mode === "admin" ? (
        <AdminNavigator
          adminOnly={adminOnly}
          onClient={() => setMode("client")}
        />
      ) : (
        <ClientNavigator onAdminAccess={() => setMode("admin")} />
      )}
    </SafeAreaProvider>
  );
}
function statusName(status) {
  return (
    {
      new: "Solicitando",
      accepted: "Aceptado",
      preparing: "Preparando",
      ready: "Listo",
      delivery_requested: "Buscando repartidor",
      courier_assigned: "Repartidor asignado",
      out_for_delivery: "En reparto",
      delivered: "Entregado",
      cancelled: "Cancelado",
    }[status] || status
  );
}

export default function App() {
  return (
    <LocaleProvider>
      <ThemeProvider>
        <AppContent />
      </ThemeProvider>
    </LocaleProvider>
  );
}
const baseStyles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#f7f4ee" },
  center: {
    backgroundColor: "#f7f4ee",
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  header: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 14 },
  restaurantLogo: { width: 48, height: 48, marginRight: 12, flexShrink: 0 },
  brand: { color: "#392d27", fontSize: 24, fontWeight: "800" },
  sub: { color: "#777067", marginTop: 3 },
  nav: {
    flexDirection: "row",
    justifyContent: "space-around",
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: "#e4ded3",
    backgroundColor: "#fff",
  },
  navItem: { paddingVertical: 13, color: "#716a61", fontWeight: "600" },
  navItemTablet: { fontSize: 17, paddingVertical: 16, paddingHorizontal: 20 },
  navActive: { color: "#9d3d24" },
  categoryBar: {
    backgroundColor: "#f7f4ee",
    borderBottomWidth: 1,
    borderColor: "#e4ded3",
  },
  categoryList: { paddingHorizontal: 14, paddingVertical: 10, gap: 8 },
  categoryChip: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 20,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#e4ded3",
  },
  categoryChipActive: {
    backgroundColor: "#9d3d24",
    borderColor: "#9d3d24",
  },
  categoryChipText: { color: "#51483f", fontSize: 14, fontWeight: "600" },
  categoryChipTextActive: { color: "#fff" },
  content: { padding: 18, paddingBottom: 40, width: "100%", alignSelf: "center" },
  split: { flexDirection: "row", alignItems: "flex-start", gap: 32 },
  splitPane: { flex: 1, minWidth: 0 },
  cartPane: {
    width: 340,
    backgroundColor: "#fff",
    borderLeftWidth: 1,
    borderColor: "#e4ded3",
  },
  cartPaneContent: { padding: 18 },
  cartPaneAction: { paddingHorizontal: 18, paddingBottom: 18 },
  cartText: { color: "#332820" },
  title: {
    fontSize: 24,
    fontWeight: "800",
    color: "#392d27",
    marginBottom: 16,
  },
  categoryHeading: {
    color: "#392d27",
    fontSize: 19,
    fontWeight: "800",
    marginBottom: 12,
    marginTop: 8,
  },
  card: {
    backgroundColor: "#fff",
    borderRadius: 14,
    padding: 14,
    flexGrow: 1,
    gap: 12,
  },
  products: { marginBottom: 12 },
  productImage: {
    width: "100%",
    height: 180,
    borderRadius: 10,
    backgroundColor: "#eee8df",
  },
  productRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  productTile: { flexGrow: 1, justifyContent: "space-between" },
  product: { fontSize: 16, fontWeight: "700", color: "#332820" },
  muted: { color: "#777067", marginTop: 5, lineHeight: 20 },
  price: { color: "#9d3d24", fontWeight: "700", marginTop: 8 },
  button: {
    backgroundColor: "#9d3d24",
    paddingVertical: 13,
    paddingHorizontal: 15,
    borderRadius: 10,
    alignItems: "center",
    marginTop: 12,
  },
  buttonText: { color: "#fff", fontWeight: "700" },
  secondary: { backgroundColor: "#eee8df" },
  secondaryText: { color: "#51483f" },
  input: {
    backgroundColor: "#fff",
    borderColor: "#e4ded3",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 13,
    paddingVertical: 12,
    marginBottom: 11,
    color: "#332820",
  },
  closed: { backgroundColor: "#fbe5de", padding: 14, borderRadius: 12, marginBottom: 14, gap: 4 },
  closedTitle: { color: "#862c1b", fontWeight: "700", fontSize: 16 },
  closedText: { color: "#862c1b" },
  cartBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 56,
    margin: 12,
    paddingHorizontal: 18,
    borderRadius: 14,
    backgroundColor: "#9d3d24",
  },
  cartRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderColor: "#e4ded3",
    paddingVertical: 14,
  },
  stepper: { flexDirection: "row", alignItems: "center", gap: 13 },
  step: { fontSize: 22, color: "#9d3d24", paddingHorizontal: 5 },
  total: {
    textAlign: "right",
    fontSize: 18,
    fontWeight: "800",
    marginVertical: 17,
    color: "#332820",
  },
  label: {
    fontWeight: "700",
    color: "#51483f",
    marginTop: 12,
    marginBottom: 4,
  },
  or: { textAlign: "center", color: "#777067", marginTop: 12 },
  row: { flexDirection: "row", gap: 10 },
  error: {
    backgroundColor: "#fbe5de",
    color: "#862c1b",
    padding: 12,
    borderRadius: 10,
    marginBottom: 12,
  },
});
