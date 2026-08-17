/**
 * DobPicker — native implementation (Expo Go / Android / iOS).
 *
 * Metro picks this file automatically on native; the browser gets
 * DobPicker.web.js instead. That split matters: LoginScreen used to import
 * `react-datepicker` (a react-dom library) and its `.css` file at module
 * scope, which cannot be bundled for a phone — the app crashed in Expo Go
 * before the login screen ever rendered.
 *
 * Props:
 *   visible      show the picker
 *   value        Date object currently selected
 *   maximumDate  optional upper bound (defaults to today)
 *   onChange     (Date, 'YYYY-MM-DD') => void
 *   onClose      () => void
 */
import React from 'react';
import { Platform } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';

const toISODate = (d) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export default function DobPicker({ visible, value, maximumDate, onChange, onClose }) {
  if (!visible) return null;

  return (
    <DateTimePicker
      value={value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date(2000, 0, 1)}
      mode="date"
      display={Platform.OS === 'ios' ? 'spinner' : 'default'}
      maximumDate={maximumDate || new Date()}
      onChange={(event, selected) => {
        // Android fires 'dismissed' when the user cancels.
        if (event?.type === 'dismissed') return onClose?.();
        if (selected) onChange?.(selected, toISODate(selected));
        // iOS keeps the spinner open until the user taps Done.
        if (Platform.OS !== 'ios') onClose?.();
      }}
    />
  );
}
