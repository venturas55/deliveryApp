import { t } from "../i18n/index";
import { useTheme } from "./theme";
import React, { useState } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Button, money, useStyles } from "./ui";
import { defaultSize, describeLine, optionsOf } from "./product-lines";

// Same codes as the server (src/services/product-options.js).
export const ALLERGENS = [
  ["gluten", "Gluten"], ["crustaceans", "Crustáceos"], ["eggs", "Huevos"], ["fish", "Pescado"],
  ["peanuts", "Cacahuetes"], ["soy", "Soja"], ["milk", "Leche"], ["nuts", "Frutos de cáscara"],
  ["celery", "Apio"], ["mustard", "Mostaza"], ["sesame", "Sésamo"], ["sulphites", "Sulfitos"],
  ["lupin", "Altramuces"], ["molluscs", "Moluscos"],
];

export function allergenText(product) {
  const { allergens } = optionsOf(product);
  if (!allergens) return t("Alérgenos sin indicar. Pregunta al restaurante.");
  if (!allergens.length) return t("No contiene ninguno de los 14 alérgenos de declaración obligatoria.");
  return t("Alérgenos: {{v0}}", { v0: allergens.map((item) => t(item.name)).join(", ") });
}
export const priceText = (product) =>
  product.fromPriceCents ? t("Desde {{v0}}", { v0: money(product.fromPriceCents) }) : money(product.price_cents);
export const lineDetails = ({ size, added, removed }) =>
  [
    size?.name,
    ...added.map((item) => `+ ${item.name}`),
    ...removed.map((item) => t("sin {{v0}}", { v0: item.name })),
  ].filter(Boolean).join(", ");

export function Choice({ label, detail, checked, radio, onPress }) {
  const { color } = useTheme();
  const s = useStyles();
  const icon = radio
    ? checked ? "radio-button-on" : "radio-button-off"
    : checked ? "checkbox" : "square-outline";
  return (
    <Pressable
      accessibilityRole={radio ? "radio" : "checkbox"}
      accessibilityState={{ checked }}
      onPress={onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 }}
    >
      <Ionicons name={icon} size={24} color={color("#923a25", "color")} />
      <Text style={[s.text, { flex: 1 }]}>{label}</Text>
      {!!detail && <Text style={s.text}>{detail}</Text>}
    </Pressable>
  );
}

export default function ProductOptions({ product, onAdd, onClose }) {
  const s = useStyles();
  const { sizes, extras, without } = optionsOf(product);
  const [size, setSize] = useState(defaultSize(product)?.id);
  const [added, setAdded] = useState([]);
  const [removed, setRemoved] = useState([]);
  // Keep the restaurant's order, so equal choices share one cart line.
  const toggle = (options, selected, set) => (id) =>
    set(options.map((option) => option.id).filter((value) => (value === id) !== selected.includes(value)));
  const line = {
    product_id: Number(product.id),
    ...(size ? { size } : {}),
    ...(added.length ? { extras: added } : {}),
    ...(removed.length ? { without: removed } : {}),
  };
  const toggleExtra = toggle(extras, added, setAdded);
  const toggleWithout = toggle(without, removed, setRemoved);
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={s.safe}>
        <ScrollView contentContainerStyle={[s.content, s.form]}>
          <Text accessibilityRole="header" style={s.title}>{product.name}</Text>
          {!!product.description && <Text style={s.muted}>{product.description}</Text>}
          {sizes.length > 0 && (
            <View accessibilityRole="radiogroup">
              <Text style={s.heading}>{t("Tamaño")}</Text>
              {sizes.map((option) => (
                <Choice key={option.id} radio label={option.name} detail={money(option.price_cents)}
                  checked={size === option.id} onPress={() => setSize(option.id)} />
              ))}
            </View>
          )}
          {extras.length > 0 && (
            <View>
              <Text style={s.heading}>{t("Extras")}</Text>
              {extras.map((option) => (
                <Choice key={option.id} label={option.name} detail={`+${money(option.price_cents)}`}
                  checked={added.includes(option.id)} onPress={() => toggleExtra(option.id)} />
              ))}
            </View>
          )}
          {without.length > 0 && (
            <View>
              <Text style={s.heading}>{t("Quitar ingredientes")}</Text>
              {without.map((option) => (
                <Choice key={option.id} label={t("Sin {{v0}}", { v0: option.name })}
                  checked={removed.includes(option.id)} onPress={() => toggleWithout(option.id)} />
              ))}
            </View>
          )}
          <Text style={s.muted}>{allergenText(product)}</Text>
          {extras.length > 0 && (
            <Text style={s.muted}>{t("Los extras pueden añadir otros alérgenos: pregunta al restaurante.")}</Text>
          )}
        </ScrollView>
        <View style={{ padding: 18, gap: 8 }}>
          <Button title={t("Añadir · {{v0}}", { v0: money(describeLine(product, line).unitCents) })} onPress={() => onAdd(line)} />
          <Button secondary title={t("Volver")} onPress={onClose} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}
