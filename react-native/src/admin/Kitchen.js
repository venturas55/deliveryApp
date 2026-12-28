import { t } from "../i18n/index";
import { useTheme } from "../shared/theme";
import React, { useEffect, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { Card, useStyles } from "../shared/ui";
import { Grid, GRID_GAP } from "../shared/layout";
import { NextStep } from "./Orders";
import { orderPath, write } from "./api";
import useAdminData from "./useAdminData";

// The tablet stays on while this screen is open. Missing native support must not close the kitchen.
function useScreenOn() {
  useEffect(() => {
    let keepAwake;
    try {
      keepAwake = require("expo-keep-awake");
      keepAwake.activateKeepAwakeAsync("kitchen").catch(() => {});
    } catch {}
    return () => {
      try { keepAwake?.deactivateKeepAwake("kitchen")?.catch?.(() => {}); } catch {}
    };
  }, []);
}

function waitText({ minutes, waited }) {
  if (minutes === null) return t("Hace {{v0}} min", { v0: waited });
  if (minutes < 0) return t("{{v0}} min tarde", { v0: -minutes });
  return minutes < 90 ? t("Faltan {{v0}} min", { v0: minutes }) : "";
}

function KitchenCard({ order, busy, advance, openOrder }) {
  const { color } = useTheme();
  const s = useStyles();
  const accent = order.late ? "#9f2525" : "#276944";
  return (
    <Card style={{ borderLeftWidth: 6, borderLeftColor: color(accent), gap: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Abrir pedido #{{v0}}", { v0: order.id })}
        onPress={() => openOrder(order.id)}
        style={[s.row, { minHeight: 44 }]}
      >
        <Text style={[s.title, { fontSize: 22 }]}>{t("#{{v0}}", { v0: order.id })}</Text>
        <Text style={s.text}>{t(order.delivery_method === "pickup" ? "Recogida" : "Reparto")}</Text>
      </Pressable>
      <Text style={[s.text, { fontSize: 18, lineHeight: 30 }]}>
        {!!order.dueLabel && <Text style={{ fontSize: 24, fontWeight: "800" }}>{order.dueLabel}{" "}</Text>}
        <Text style={order.late && { color: color("#9f2525"), fontWeight: "700" }}>{waitText(order)}</Text>
      </Text>
      {order.items.map((item) => (
        <Text key={String(item.id)} style={[s.text, { fontSize: 20, lineHeight: 28 }]}>
          <Text style={{ fontWeight: "800" }}>{item.quantity} × </Text>{item.product_name}
        </Text>
      ))}
      {!!order.delivery_notes && (
        <Text style={[s.text, { fontSize: 18, padding: 12, borderRadius: 10, backgroundColor: color("#fce8da", "backgroundColor") }]}>{order.delivery_notes}</Text>
      )}
      <NextStep order={order} busy={busy} action={(path, body, method) => advance(order.id, path, body, method)} />
    </Card>
  );
}

export default function Kitchen({ openOrder }) {
  const { color } = useTheme();
  const s = useStyles();
  const { data, error, loading, refresh } = useAdminData("/kitchen", 10000);
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState("");
  useScreenOn();
  async function advance(id, path, body, method) {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await write(orderPath(id) + path, body, method);
    } catch (failure) {
      setProblem(failure.message);
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  const card = (order) => <KitchenCard key={String(order.id)} order={order} busy={busy} advance={advance} openOrder={openOrder} />;
  return (
    <View style={{ flex: 1 }}>
      {!!problem && <Text accessibilityRole="alert" style={s.error}>{t(problem)}</Text>}
      {!!error && <Text accessibilityRole="alert" style={s.error}>{data ? t("Esta pantalla puede no estar al día: {{v0}}", { v0: t(error) }) : t(error)}</Text>}
      <ScrollView
        contentContainerStyle={[s.content, s.responsiveContent]}
        refreshControl={<RefreshControl refreshing={loading && !data} onRefresh={refresh} tintColor={color("#923a25", "tintColor")} />}
      >
        {!data && !error && <Text style={s.muted}>{t("Cargando pedidos…")}</Text>}
        {data?.incoming.length > 0 && (
          <View style={{ gap: GRID_GAP, padding: 12, borderRadius: 16, backgroundColor: color("#fce8da", "backgroundColor") }}>
            <Text accessibilityRole="header" style={s.title}>{t("Por aceptar")}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GRID_GAP }}>
              {data.incoming.map((order) => <View key={String(order.id)} style={{ flexGrow: 1, flexBasis: 260, maxWidth: 420 }}>{card(order)}</View>)}
            </View>
          </View>
        )}
        {!!data && (
          <Grid minWidth={230} maxColumns={3}>
            {data.columns.map(({ key, title, orders }) => (
              <View key={key} style={{ gap: GRID_GAP }}>
                <Text accessibilityRole="header" style={s.heading}>{t("{{v0}} · {{v1}}", { v0: t(title), v1: orders.length })}</Text>
                {orders.map(card)}
                {!orders.length && <Text style={s.muted}>{t("Nada por ahora.")}</Text>}
              </View>
            ))}
          </Grid>
        )}
      </ScrollView>
    </View>
  );
}
