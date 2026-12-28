import React, { useState } from "react";
import { Linking, Text, useWindowDimensions } from "react-native";
import Constants from "expo-constants";
import { Button, Card, useStyles } from "./shared/ui";
import { t } from "./i18n/index";

const developerEmail = "dev@guardiandelfaro.es";

export default function AboutApp() {
  const s = useStyles();
  const { width, height, fontScale } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState(false);
  const name = Constants.expoConfig?.name || "Massa e fuoco";
  const version = Constants.nativeAppVersion || Constants.expoConfig?.version;

  async function contactDeveloper() {
    setError(false);
    const subject = `${name} · ${t("Sobre la app")}`;
    const body = `${name}\n${t("Versión: {{v0}}", { v0: version || t("No disponible") })}\n\n`;
    try {
      await Linking.openURL(`mailto:${developerEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`);
    } catch {
      setError(true);
    }
  }

  return <Card>
    <Button secondary icon="information-circle-outline" title={t("Sobre la app")}
      onPress={() => setExpanded(value => !value)} />
    {expanded && <>
      <Text accessibilityRole="header" style={s.heading}>{name}</Text>
      <Text style={s.text}>{t("Versión: {{v0}}", { v0: version || t("No disponible") })}</Text>
      <Text style={s.muted}>{t("Pantalla: {{v0}} × {{v1}} · Texto: {{v2}} %", { v0: Math.round(width), v1: Math.round(height), v2: Math.round(fontScale * 100) })}</Text>
      <Button secondary icon="mail-outline" title={t("Contactar al desarrollador")} onPress={contactDeveloper} />
      {error && <Text accessibilityRole="alert" style={s.error}>
        {t("No se pudo abrir el correo. Escribe a {{v0}} desde tu aplicación de email.", { v0: developerEmail })}
      </Text>}
    </>}
  </Card>;
}
