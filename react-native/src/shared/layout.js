import React, { createContext, useContext, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export const CONTENT_MAX_WIDTH = 1120;
export const CONTENT_PADDING = 18;
export const GRID_GAP = 12;
export const SIDEBAR_WIDTH = 200;
export const RAIL_WIDTH = 88;
export const CARD_MIN_WIDTH = 230;
export const TABLET_WIDTH = 600;

// Larger text needs wider columns, but text wraps: half the increase is enough.
export const layoutScale = fontScale => 1 + (Math.max(1, fontScale) - 1) / 2;

// The laid out width decides between phone and tablet. The window size is only used until it is known.
export function useAvailableWidth() {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [measured, setMeasured] = useState(null);
  return [measured ?? width - insets.left - insets.right, event => setMeasured(event.nativeEvent.layout.width)];
}

const ContentWidth = createContext(null);

// Measure the actual pane, not device class: rotation and split-screen change usable width.
export function ContentPane({ children, style }) {
  const [width, setWidth] = useState(null);
  return <View style={[{ flex: 1, minWidth: 0 }, style]} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <ContentWidth.Provider value={width}>{children}</ContentWidth.Provider>
  </View>;
}

export function columnsForWidth(width, minWidth = CARD_MIN_WIDTH, maxColumns = 3, fontScale = 1) {
  return Math.max(1, Math.min(maxColumns, Math.floor((width + GRID_GAP) / (minWidth * layoutScale(fontScale) + GRID_GAP))));
}

// Whole points: rounding up a fraction would push the last column to the next row.
function gridLayout(width, minWidth, maxColumns, fontScale) {
  const columns = columnsForWidth(width, minWidth, maxColumns, fontScale);
  return { width, columns, itemWidth: Math.max(0, Math.floor((Math.floor(width) - GRID_GAP * (columns - 1)) / columns)) };
}

export function useContentLayout(minWidth = CARD_MIN_WIDTH, maxColumns = 3) {
  const window = useWindowDimensions();
  const paneWidth = useContext(ContentWidth) ?? window.width;
  const width = Math.max(0, Math.min(paneWidth, CONTENT_MAX_WIDTH) - CONTENT_PADDING * 2);
  return gridLayout(width, minWidth, maxColumns, window.fontScale);
}

export function Grid({ children, minWidth = CARD_MIN_WIDTH, maxColumns = 3 }) {
  const pane = useContentLayout(minWidth, maxColumns);
  const { fontScale } = useWindowDimensions();
  // Inside a card there is less room than in the pane.
  const [measured, setMeasured] = useState(null);
  const { columns, itemWidth } = measured === null ? pane : gridLayout(measured, minWidth, maxColumns, fontScale);
  return <View onLayout={event => setMeasured(event.nativeEvent.layout.width)} style={{ flexDirection: "row", flexWrap: "wrap", gap: GRID_GAP }}>
    {React.Children.toArray(children).map(child => <View key={child.key} style={{ width: columns === 1 ? "100%" : itemWidth, minWidth: 0 }}>{child}</View>)}
  </View>;
}
