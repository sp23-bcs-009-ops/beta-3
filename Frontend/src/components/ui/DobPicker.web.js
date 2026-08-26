/**
 * DobPicker — web implementation.
 *
 * Only this file imports `react-datepicker` (and its stylesheet), so the
 * react-dom-only dependency never reaches the native bundle used by Expo Go.
 * Metro resolves DobPicker.native.js on phones and this file in the browser.
 *
 * Same props as DobPicker.native.js.
 */
import React from 'react';
import { View } from 'react-native';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';

const toISODate = (d) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export default function DobPicker({ visible, value, maximumDate, onChange, onClose }) {
  if (!visible) return null;

  return (
    <View style={{ marginBottom: 12, alignItems: 'flex-start' }}>
      <DatePicker
        selected={value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date(2000, 0, 1)}
        onChange={(date) => {
          if (date) onChange?.(date, toISODate(date));
          onClose?.();
        }}
        maxDate={maximumDate || new Date()}
        showYearDropdown
        dropdownMode="select"
        inline
      />
    </View>
  );
}
