import React, { useState } from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet, Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { C } from '../../constants/colors';
import { describeServerUrl, getConnectionHint, getTimetableServerUrl } from '../../constants/network';
import { getAuthTokens } from '../../firebase/firestore';

const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000; // pdfplumber is fast; OCR fallback is not

/**
 * Timetable PDF upload — lives in My Page → Tools (staff / teachers only).
 *
 * Upload fixes applied here:
 *  • React Native cannot `fetch(file.uri).blob()` — that only works on web.
 *    Native now appends the {uri, name, type} descriptor FormData understands,
 *    so uploads no longer fail with "Network request failed" on a phone.
 *  • The Firebase ID token is forwarded so the server's Firestore write passes
 *    the security rules (writes require a signed-in user).
 *  • Requests time out instead of hanging forever, and the server is
 *    health-checked first so the user gets a real reason, not a generic error.
 *  • Progress text matches the real pipeline (pdfplumber, seconds — not OCR).
 */
export default function TimetableUpload({ dark, user, ttMeta, onUploaded }) {
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState(null);   // 'success' | 'error' | null
  const [msg, setMsg] = useState('');
  const [progress, setProgress] = useState('');

  const tp = dark ? '#EDE9FF' : '#1A0F4A';
  const ts = dark ? '#9B7EF8' : '#6C47D4';
  const bdr = dark ? '#2A1C6B' : '#E2E0F5';
  const ib = dark ? '#0A0A1E' : '#F8F7FF';

  async function buildFormData(file) {
    const form = new FormData();
    const name = file.name || 'timetable.pdf';

    if (Platform.OS === 'web') {
      const blob = file.file || await (await fetch(file.uri)).blob();
      form.append('pdf', blob, name);
    } else {
      // Native: FormData takes a file descriptor, NOT a Blob.
      form.append('pdf', { uri: file.uri, name, type: file.mimeType || 'application/pdf' });
    }

    form.append('version', `v${new Date().toISOString().split('T')[0]}`);
    form.append('effectiveDate', new Date().toISOString().split('T')[0]);
    form.append('uploadedBy', user?.email || 'admin');
    form.append('dept', (user?.department && String(user.department).toLowerCase().includes('software'))
      ? 'se' : 'cs');
    return form;
  }

  async function handleUpload() {
    let picked;
    try {
      picked = await DocumentPicker.getDocumentAsync({
        type: 'application/pdf',
        copyToCacheDirectory: true,
        multiple: false,
      });
    } catch (e) {
      setStatus('error');
      setMsg(`Could not open the file picker: ${e.message}`);
      return;
    }
    if (picked?.canceled) return;

    const file = picked.assets?.[0];
    if (!file) return;
    if (file.size && file.size > 32 * 1024 * 1024) {
      setStatus('error');
      setMsg('That PDF is larger than 32 MB. Please upload the timetable only.');
      return;
    }

    setUploading(true);
    setStatus(null);
    setProgress('Checking the timetable server…');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
    const base = getTimetableServerUrl();

    try {
      // 1 ── is the server up, and can it parse PDFs at all?
      let health = null;
      try {
        const hres = await fetch(`${base}/health`, { signal: controller.signal });
        health = await hres.json();
      } catch {
        throw new Error('SERVER_DOWN');
      }
      if (health && health.ready === false) {
        throw new Error(
          'The upload server is running but Python/pdfplumber is missing.\n'
          + 'Run START_CAMPUS_AI.bat once, or: pip install -r backend/requirements.txt',
        );
      }

      // 2 ── send the PDF
      setProgress('Uploading PDF…');
      const form = await buildFormData(file);
      const { idToken } = getAuthTokens();

      setProgress('Reading tables with pdfplumber…');
      const res = await fetch(`${base}/upload-timetable`, {
        method: 'POST',
        body: form,
        // NOTE: never set Content-Type by hand — the boundary must be generated.
        headers: idToken ? { Authorization: `Bearer ${idToken}` } : undefined,
        signal: controller.signal,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success === false) throw new Error(data.error || `Server error (${res.status})`);

      setStatus('success');
      setMsg(
        `✓ ${data.message || 'Timetable saved.'}\n`
        + `Semesters: ${data.semesterCount ?? 1} · Rooms: ${data.roomCount ?? 0} · Classes: ${data.rowCount ?? 0}`
        + (data.engine === 'ocr' ? '\n(Scanned PDF — read with OCR, please double-check.)' : ''),
      );
      onUploaded?.(data);
    } catch (e) {
      setStatus('error');
      if (e.name === 'AbortError') {
        setMsg('The upload timed out. Very large scanned PDFs can take a few minutes — try again or use a text-based PDF.');
      } else if (e.message === 'SERVER_DOWN' || /Failed to fetch|Network request failed/i.test(e.message)) {
        const hint = getConnectionHint();
        setMsg(
          `Cannot reach the timetable server at ${describeServerUrl('timetable')}.\n`
          + (hint ? `${hint}\n` : 'Start it with START_CAMPUS_AI.bat, or run:\ncd Frontend/server && npm install && node index.js'),
        );
      } else {
        setMsg(e.message);
      }
    } finally {
      clearTimeout(timer);
      setUploading(false);
      setProgress('');
    }
  }

  return (
    <View>
      {ttMeta && (
        <View style={[styles.infoBox, { backgroundColor: ib, borderColor: bdr }]}>
          <Text style={[styles.infoLabel, { color: ts }]}>CURRENT TIMETABLE</Text>
          {ttMeta.version && ttMeta.version !== 'pending'
            ? (
              <>
                <Text style={{ fontSize: 12, fontWeight: '600', color: tp }}>
                  {ttMeta.version}{ttMeta.effectiveDate ? ` · w.e.f ${ttMeta.effectiveDate}` : ''}
                </Text>
                <Text style={{ fontSize: 10, color: ts }}>Uploaded by {ttMeta.uploadedBy}</Text>
              </>
            )
            : <Text style={{ fontSize: 11, color: ts, fontStyle: 'italic' }}>No timetable loaded yet</Text>}
        </View>
      )}

      <TouchableOpacity
        onPress={handleUpload}
        disabled={uploading}
        style={[styles.uploadBtn, { borderColor: bdr, backgroundColor: ib }]}>
        {uploading
          ? (
            <>
              <ActivityIndicator color={C.purple} size="small" />
              <Text style={{ fontSize: 11, color: ts, marginTop: 8, textAlign: 'center' }}>{progress}</Text>
            </>
          )
          : (
            <>
              <Text style={{ fontSize: 22, marginBottom: 4 }}>⬆️</Text>
              <Text style={{ fontSize: 13, fontWeight: '700', color: tp }}>Upload Timetable PDF</Text>
              <Text style={{ fontSize: 10, color: ts }}>Tap to browse · PDF only · max 32 MB</Text>
            </>
          )}
      </TouchableOpacity>

      {status && (
        <View style={[styles.statusBox, {
          backgroundColor: status === 'success' ? '#DCFCE7' : '#FEE2E2',
          borderColor: status === 'success' ? '#16A34A' : '#FCA5A5',
        }]}>
          <Text style={{
            fontSize: 11, fontWeight: '600', lineHeight: 18,
            color: status === 'success' ? '#166534' : '#B91C1C',
          }}>
            {msg}
          </Text>
        </View>
      )}

      <Text style={{ fontSize: 10, color: ts, marginTop: 8, lineHeight: 15 }}>
        PDFs are parsed with pdfplumber (text tables — a few seconds). Scanned PDFs fall back to OCR.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  infoBox: { borderRadius: 10, padding: 10, marginBottom: 10, borderWidth: 1 },
  infoLabel: { fontSize: 10, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase', marginBottom: 4 },
  uploadBtn: { borderWidth: 1.5, borderStyle: 'dashed', borderRadius: 12, padding: 18, alignItems: 'center' },
  statusBox: { borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 8 },
});
