import { getLocale, t } from "./i18n/index";
import { useThemedStyles } from "./shared/theme";
import React, { useEffect, useState } from "react";
import { AppState, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { api } from "./api";

const clock = (value) =>
  new Date(value).toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" });

// Order notices while the app is open. The server decides what is new.
export default function CustomerNotices({ token, onOpen }) {
  const s = useThemedStyles(baseStyles);
  const [notices, setNotices] = useState([]);
  useEffect(() => {
    setNotices([]);
    if (!token) return;
    let alive = true;
    const check = async () => {
      if (AppState.currentState !== "active") return;
      try {
        const data = await api("/customer/notices", {}, token);
        if (alive) setNotices(data);
      } catch {
        // An older server or a lost connection: try again on the next check.
      }
    };
    check();
    const timer = setInterval(check, 20000);
    const listener = AppState.addEventListener("change", check);
    return () => {
      alive = false;
      clearInterval(timer);
      listener.remove();
    };
  }, [token]);
  function dismiss(notice) {
    setNotices((current) => current.filter((item) => item !== notice));
    api(
      "/customer/notices/seen",
      { method: "POST", body: JSON.stringify({ order_id: notice.order_id, stage: notice.stage }) },
      token,
    ).catch(() => {});
  }
  return notices.map((notice) => (
    <View key={notice.order_id} accessibilityLiveRegion="polite" style={s.notice}>
      <TouchableOpacity
        accessibilityRole="button"
        style={{ flex: 1 }}
        onPress={() => {
          dismiss(notice);
          onOpen(notice);
        }}
      >
        <Text style={s.title}>{t("Pedido #{{v0}}", { v0: notice.order_id })}</Text>
        <Text style={s.text}>{t(notice.message)}</Text>
        {!!notice.estimated_for && (
          <Text style={s.text}>{t(notice.delivery_method === "pickup" ? "Listo sobre las {{v0}}" : "Llegará sobre las {{v0}}", { v0: clock(notice.estimated_for) })}</Text>
        )}
        {!!notice.cancel_reason && <Text style={s.text}>{t(notice.cancel_reason)}</Text>}
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("Cerrar")} onPress={() => dismiss(notice)} style={s.close}>
        <Text style={s.title}>{t("×")}</Text>
      </TouchableOpacity>
    </View>
  ));
}

const baseStyles = StyleSheet.create({
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginHorizontal: 18,
    marginTop: 10,
    paddingLeft: 16,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: "#274f2d",
  },
  title: { color: "#fff", fontSize: 16, fontWeight: "700" },
  text: { color: "#fff", lineHeight: 21 },
  close: { minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
});
