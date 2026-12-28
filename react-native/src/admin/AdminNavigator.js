import { LocalizedAlert as Alert } from "../i18n/LocaleProvider";
import { t } from "../i18n/index";
import { useTheme, ThemeToggle } from "../shared/theme";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Text,
  Vibration,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
  api,
  getSessionRole,
  logoutSession,
  restoreSession,
  saveSession,
  setAuthLostHandler,
} from "../api";
import { Button, Card, Field, useStyles } from "../shared/ui";
import { adminApi } from "./api";
import { productImageUrl } from "../config";
import { Orders, OrderDetail } from "./Orders";
import {
  CustomerDetail,
  Customers,
  CreateOrder,
  Dashboard,
  Products,
  Settings,
  Statistics,
} from "./Screens";
import Kitchen from "./Kitchen";
import useAdminData from "./useAdminData";
import { ContentPane, RAIL_WIDTH, SIDEBAR_WIDTH, TABLET_WIDTH, layoutScale, useAvailableWidth } from "../shared/layout";
import useOrderSound from "./useOrderSound";
import useScreenOn from "./useScreenOn";

const RAIL_MAX_SCALE = 1.3;
const destinations = [
  ["dashboard", "Resumen", "home-outline"],
  ["orders", "Pedidos", "receipt-outline"],
  ["kitchen", "Cocina", "flame-outline"],
  ["create", "Nuevo pedido", "add-circle-outline"],
  ["customers", "Clientes", "people-outline"],
  ["products", "Artículos", "pizza-outline"],
  ["stats", "Estadísticas", "stats-chart-outline"],
  ["settings", "Ajustes", "settings-outline"],
];

function RestaurantLogo({ uri, compact }) {
  if (!uri) return null;
  return (
    <Image
      source={{ uri }}
      accessibilityLabel={t("Logo de la empresa")}
      resizeMode="contain"
      style={{
        width: compact ? 56 : 100,
        height: compact ? 56 : 100,
        borderRadius: 12,
      }}
    />
  );
}

function AdminHeader({ restaurantName, logoUri, title, soundEnabled, toggleSound, back }) {
  const s = useStyles();
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const compact = width < 480 * layoutScale(fontScale);
  return (
    <View
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      style={[s.header, {
        flexDirection: compact ? "column" : "row",
        alignItems: compact ? "stretch" : "center",
      }]}
    >
      <View style={{
        flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8,
        flexShrink: 1, minWidth: 0,
      }}>
        <ThemeToggle />
        <Button
          secondary
          icon={soundEnabled ? "volume-high-outline" : "volume-mute-outline"}
          selected={soundEnabled}
          accessibilityLabel={t(soundEnabled ? "Silenciar avisos" : "Activar sonido")}
          onPress={toggleSound}
        />
        {back && <Button secondary title={t("Volver")} onPress={back} />}
      </View>
      <View style={{
        flexDirection: "row", alignItems: "center", gap: 12,
        ...(compact ? {} : { flex: 1 }), minWidth: 0,
      }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[s.muted, {
            textAlign: compact ? "left" : "center", textTransform: "uppercase",
          }]}>{t("{{v0}} · ADMIN", { v0: restaurantName })}</Text>
          <Text accessibilityRole="header" style={[s.title, {
            textAlign: compact ? "left" : "center",
          }]}>{t(title)}</Text>
        </View>
        <RestaurantLogo uri={logoUri} compact={width < 720} />
      </View>
    </View>
  );
}

function Navigation({ current, navigate, sidebar, rail }) {
  const { color } = useTheme();
  const s = useStyles();
  const selected = (name) =>
    current.name === name ||
    (name === "orders" && current.name === "order") ||
    (name === "customers" && current.name === "customer");
  if (rail)
    return (
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 6, gap: 4 }}>
        {destinations.map(([name, label, icon]) => {
          const active = selected(name);
          const tint = active ? "#ffffff" : color("#392d27", "color");
          return (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => navigate(name)}
              style={[
                { minHeight: 64, borderRadius: 14, padding: 4, gap: 4, alignItems: "center", justifyContent: "center" },
                active && s.chipActive,
              ]}
            >
              <Ionicons name={icon} size={24} color={tint} />
              <Text maxFontSizeMultiplier={RAIL_MAX_SCALE} style={{ fontSize: 12, textAlign: "center", color: tint, fontWeight: active ? "700" : "400" }}>{t(label)}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    );
  return (
    <ScrollView
      horizontal={!sidebar}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ padding: 12, gap: sidebar ? 0 : 8 }}
    >
      {destinations.map(([name, label]) => (
        <Button
          key={name}
          title={t(label)}
          chip
          selected={selected(name)}
          onPress={() => navigate(name)}
        />
      ))}
    </ScrollView>
  );
}

function OrderNotice({ navigate, soundEnabled, inKitchen }) {
  const { color } = useTheme();
  const s = useStyles();
  const [cursor, setCursor] = useState(null),
    [count, setCount] = useState(0);
  const seen = useRef(new Set());
  const { notify, error: soundError } = useOrderSound(soundEnabled);
  const path = cursor
    ? `/order-notifications?afterId=${cursor.afterId}&since=${encodeURIComponent(cursor.since)}`
    : "/order-notifications";
  const { data, error } = useAdminData(path, 5000);
  useEffect(() => {
    if (!data) return;
    if (!cursor) {
      data.events.forEach((event) =>
        seen.current.add(`${event.id}:${event.kind}`),
      );
      setCursor(data.cursor);
      return;
    }
    const added = data.events.filter(
      (event) => !seen.current.has(`${event.id}:${event.kind}`),
    );
    added.forEach((event) => seen.current.add(`${event.id}:${event.kind}`));
    if (added.length) {
      setCount((current) => current + added.length);
      Vibration.vibrate(250);
      notify(added.length);
    }
  }, [data, cursor, notify]);
  // The kitchen already shows the new orders.
  useEffect(() => {
    if (inKitchen) setCount(0);
  }, [inKitchen, count]);
  return (
    <>
      {error && <Text style={s.error}>{t("Avisos: {{v0}}", { v0: t(error) })}</Text>}
      {soundError && (
        <Text accessibilityRole="alert" style={s.error}>{t("Sonido: {{v0}}", { v0: t(soundError) })}</Text>
      )}
      {count > 0 && !inKitchen && (
        <Card
          onPress={() => {
            setCount(0);
            navigate("orders");
          }}
          style={{
            margin: 12,
            backgroundColor: color("#fce8da", "backgroundColor"),
          }}
          accessibilityLiveRegion="polite"
        >
          <Text style={s.heading}>{t("{{v0}} avisos de pedidos · Ver pedidos", { v0: t(count) })}</Text>
        </Card>
      )}
    </>
  );
}

export default function AdminNavigator({ onClient, adminOnly = false }) {
  const { color } = useTheme();
  const s = useStyles();
  const { fontScale } = useWindowDimensions();
  const [availableWidth, measureWidth] = useAvailableWidth();
  const sidebar = availableWidth >= 900 * layoutScale(fontScale);
  // Portrait tablets: an icon rail leaves room for two columns of cards.
  const rail = !sidebar && availableWidth >= TABLET_WIDTH;
  const [authenticated, setAuthenticated] = useState(false),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState("");
  useScreenOn(authenticated);
  const { data: restaurant } = useAdminData(authenticated ? "/restaurant" : null, 30000);
  const restaurantName = restaurant?.name || restaurant?.legal_name || t("Restaurante");
  const logoUri = productImageUrl(restaurant?.logo_url);
  const [stack, setStack] = useState([{ name: "dashboard", params: {} }]);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const current = stack[stack.length - 1];
  const navigate = (name, params = {}) => setStack([{ name, params }]);
  const push = (name, params) =>
    setStack((value) => [...value, { name, params }]);
  const back = () =>
    setStack((value) => (value.length > 1 ? value.slice(0, -1) : value));
  useEffect(() => {
    let alive = true;
    setAuthLostHandler(() => {
      setAuthenticated(false);
      setPassword("");
      navigate("dashboard");
      setError("La sesión ha caducado. Inicia sesión de nuevo.");
    });
    (async () => {
      try {
        if ((await getSessionRole()) === "admin") {
          const token = await restoreSession();
          if (token) {
            await adminApi("/me");
            if (alive) setAuthenticated(true);
          }
        } else if (adminOnly) await logoutSession();
      } catch (failure) {
        if (alive) setError(failure.message);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
      setAuthLostHandler(null);
    };
  }, []);
  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (stack.length > 1) {
        back();
        return true;
      }
      return false;
    });
    return () => listener.remove();
  }, [stack.length]);
  async function login() {
    setBusy(true);
    setError("");
    try {
      const session = await api("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
      });
      await saveSession(session);
      await adminApi("/me");
      setPassword("");
      setAuthenticated(true);
      navigate("dashboard");
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    try {
      await logoutSession();
    } catch (failure) {
      Alert.alert("Cierre de sesión", failure.message);
    }
    setAuthenticated(false);
    navigate("dashboard");
  }
  if (loading)
    return (
      <SafeAreaView style={[s.safe, { justifyContent: "center" }]}>
        <ActivityIndicator color={color("#923a25", "color")} />
      </SafeAreaView>
    );
  if (!authenticated)
    return (
      <SafeAreaView style={s.safe}>
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <ScrollView
            contentContainerStyle={[
              s.content,
              s.form,
              { flexGrow: 1, justifyContent: "center" },
            ]}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={s.title}>{t("{{v0}} Admin", { v0: restaurantName })}</Text>
            <Text style={s.muted}>{t("Acceso del restaurante")}</Text>
            <ThemeToggle />
            <Field
              label={t("Email")}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
            />
            <Field
              label={t("Contraseña")}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoComplete="current-password"
            />
            {error && (
              <Text accessibilityRole="alert" style={s.error}>{t(error)}</Text>
            )}
            <Button
              title={t(busy ? "Entrando…" : "Entrar")}
              onPress={login}
              disabled={busy || !email || !password}
            />
            {!adminOnly && (
              <Button
                secondary
                title={t("Volver a cliente")}
                disabled={busy}
                onPress={onClient}
              />
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  const openOrder = (id) => push("order", { id });
  const titles = {
    dashboard: "Resumen",
    orders: "Pedidos",
    kitchen: "Cocina",
    order: `Pedido #${current.params.id}`,
    customers: "Clientes",
    customer: "Cliente",
    products: "Artículos",
    stats: "Estadísticas",
    settings: "Restaurante",
    create: "Nuevo pedido",
  };
  return (
    <SafeAreaView style={s.safe}>
      <View style={{ flex: 1, flexDirection: "row" }} onLayout={measureWidth}>
        {(sidebar || rail) && (
          <View
            key="sidebar"
            style={{
              width: sidebar ? SIDEBAR_WIDTH : Math.round(RAIL_WIDTH * Math.min(layoutScale(fontScale), RAIL_MAX_SCALE)),
              backgroundColor: color("#efe7db", "backgroundColor"),
              borderRightWidth: 1,
              borderRightColor: color("#e6ded3", "borderRightColor"),
            }}
          >
            {sidebar && (
              <View style={{ padding: 18 }}>
                <Text style={[s.heading, { textTransform: "uppercase" }]}>{restaurantName}</Text>
                <Text style={s.muted}>{t("Restaurante")}</Text>
              </View>
            )}
            <Navigation current={current} navigate={navigate} sidebar={sidebar} rail={rail} />
          </View>
        )}
        <ContentPane key="workspace">
          <AdminHeader
            restaurantName={restaurantName}
            logoUri={logoUri}
            title={titles[current.name]}
            soundEnabled={soundEnabled}
            toggleSound={() => setSoundEnabled((value) => !value)}
            back={stack.length > 1 ? back : undefined}
          />

          <OrderNotice navigate={navigate} soundEnabled={soundEnabled} inKitchen={current.name === "kitchen"} />
          <View
            style={{ flex: 1 }}
            key={`${current.name}:${current.params.id || current.params.status || ""}`}
          >
            {current.name === "dashboard" && <Dashboard navigate={navigate} />}
            {current.name === "orders" && (
              <Orders
                openOrder={openOrder}
                initialStatus={current.params.status}
              />
            )}
            {current.name === "kitchen" && <Kitchen openOrder={openOrder} />}
            {current.name === "order" && <OrderDetail id={current.params.id} />}
            {current.name === "customers" && (
              <Customers openCustomer={(id) => push("customer", { id })} />
            )}
            {current.name === "customer" && (
              <CustomerDetail id={current.params.id} openOrder={openOrder} />
            )}
            {current.name === "products" && <Products />}
            {current.name === "stats" && <Statistics />}
            {current.name === "settings" && <Settings logout={logout} />}
            {current.name === "create" && <CreateOrder openOrder={openOrder} />}
          </View>
          {!sidebar && !rail && (
            <View>
              <Navigation current={current} navigate={navigate} />
            </View>
          )}
        </ContentPane>
      </View>
    </SafeAreaView>
  );
}
