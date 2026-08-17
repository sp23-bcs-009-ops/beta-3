import React, { useState } from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native';
import { C } from '../../constants/colors';
import { can } from '../../constants/config';
import { describeServerUrl, getAiServerUrl, getConnectionHint, getTimetableServerUrl } from '../../constants/network';
import TimetableUpload from './TimetableUpload';

/**
 * Tools — collected in My Page instead of being scattered across Home.
 *
 * Home is now just the live floor map + timetable, and everything a user
 * *operates* (uploads, diagnostics) lives here behind a collapsible card,
 * permission-gated by role.
 */
export default function ToolsSection({ dark, user, ttMeta, onTTUploaded }) {
  const [open, setOpen] = useState(null); // 'upload' | 'status' | null

  const cardBg = dark ? '#1A1A3E' : '#FFFFFF';
  const tp = dark ? '#EDE9FF' : '#1A0F4A';
  const ts = dark ? '#9B7EF8' : '#6C47D4';
  const bdr = dark ? '#2A1C6B' : '#E2E0F5';

  const tools = [
    can.uploadTimetable(user) && {
      key: 'upload',
      icon: '📄',
      title: 'Timetable Upload',
      sub: 'Import a timetable PDF · staff & teachers',
      render: () => (
        <TimetableUpload dark={dark} user={user} ttMeta={ttMeta} onUploaded={onTTUploaded} />
      ),
    },
    {
      key: 'status',
      icon: '🩺',
      title: 'Service Status',
      sub: 'Check the AI backend and upload server',
      render: () => <ServiceStatus dark={dark} />,
    },
  ].filter(Boolean);

  return (
    <View style={[styles.card, { backgroundColor: cardBg, borderColor: bdr }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: tp }]}>Tools</Text>
        <Text style={{ fontSize: 10, color: ts, fontWeight: '600' }}>
          {can.uploadTimetable(user) ? 'Admin tools available' : 'Diagnostics'}
        </Text>
      </View>

      {tools.map((tool, i) => {
        const expanded = open === tool.key;
        return (
          <View key={tool.key} style={[styles.tool, { borderTopColor: bdr, borderTopWidth: i === 0 ? 0 : 1 }]}>
            <TouchableOpacity
              onPress={() => setOpen(expanded ? null : tool.key)}
              style={styles.toolRow}
              activeOpacity={0.75}>
              <Text style={{ fontSize: 18 }}>{tool.icon}</Text>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: tp }}>{tool.title}</Text>
                <Text style={{ fontSize: 10, color: ts }}>{tool.sub}</Text>
              </View>
              <Text style={{ color: ts, fontSize: 16 }}>{expanded ? '⌄' : '›'}</Text>
            </TouchableOpacity>
            {expanded && <View style={{ paddingBottom: 14 }}>{tool.render()}</View>}
          </View>
        );
      })}
    </View>
  );
}

// ─── Service status tool ───────────────────────────────────────────────────
function ServiceStatus({ dark }) {
  const [checking, setChecking] = useState(false);
  const [results, setResults] = useState(null);

  const tp = dark ? '#EDE9FF' : '#1A0F4A';
  const ts = dark ? '#9B7EF8' : '#6C47D4';
  const bdr = dark ? '#2A1C6B' : '#E2E0F5';
  const ib = dark ? '#0A0A1E' : '#F8F7FF';

  async function probe(name, url, label) {
    const started = Date.now();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));
      return {
        name, label, ok: res.ok, ms: Date.now() - started,
        detail: data.llm
          ? `LLM: ${data.llm.provider}${data.llm.model ? ` · ${data.llm.model}` : ''}`
          : data.python
            ? `PDF engine ready (${data.python})`
            : `HTTP ${res.status}`,
      };
    } catch (e) {
      return {
        name, label, ok: false, ms: Date.now() - started,
        detail: e.name === 'AbortError' ? 'Timed out' : 'Not reachable',
      };
    }
  }

  const [hint, setHint] = useState(null);

  async function runCheck() {
    setChecking(true);
    const out = await Promise.all([
      probe('ai', `${getAiServerUrl()}/health`, describeServerUrl('ai')),
      probe('tt', `${getTimetableServerUrl()}/health`, describeServerUrl('timetable')),
    ]);
    setResults(out);
    setHint(out.some(r => !r.ok) ? getConnectionHint() : null);
    setChecking(false);
  }

  return (
    <View>
      <TouchableOpacity
        onPress={runCheck}
        disabled={checking}
        style={[styles.checkBtn, { backgroundColor: C.purple }]}>
        {checking
          ? <ActivityIndicator color="#fff" size="small" />
          : <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>Run check</Text>}
      </TouchableOpacity>

      {hint && (
        <View style={[styles.resultRow, { backgroundColor: '#FEF9C3', borderColor: '#FDE047' }]}>
          <Text style={{ fontSize: 14 }}>💡</Text>
          <Text style={{ flex: 1, fontSize: 10, color: '#854D0E', fontWeight: '600', lineHeight: 15 }}>{hint}</Text>
        </View>
      )}

      {(results || []).map(r => (
        <View key={r.name} style={[styles.resultRow, { backgroundColor: ib, borderColor: bdr }]}>
          <Text style={{ fontSize: 14 }}>{r.ok ? '✅' : '❌'}</Text>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: tp }}>
              {r.name === 'ai' ? 'AI backend' : 'Timetable server'} · {r.ms} ms
            </Text>
            <Text style={{ fontSize: 10, color: ts }} numberOfLines={2}>{r.detail}</Text>
            <Text style={{ fontSize: 9, color: ts, opacity: 0.7 }} numberOfLines={1}>{r.label}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { margin: 14, marginBottom: 0, borderRadius: 20, borderWidth: 1, paddingHorizontal: 14, paddingTop: 14 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  title: { fontSize: 13, fontWeight: '700' },
  tool: { paddingTop: 4 },
  toolRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  checkBtn: { borderRadius: 10, paddingVertical: 9, alignItems: 'center', marginBottom: 8 },
  resultRow: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 6 },
});
