import * as Application from 'expo-application';
import * as Device from 'expo-device';
import { useMemo, useState } from 'react';
import { Alert, FlatList, Platform, Pressable, Share, Text, View } from 'react-native';

import { Button, colors, styles } from '../../components/ui';
import { formatClock, logToCsv } from '../../lib/format';
import type { LogEntry, LogType } from '../../native/beacon';
import { useBeacon } from '../../state/beacon';
import { useSession } from '../../state/session';

const FILTERS: { id: 'ALL' | LogType | 'REGION'; label: string }[] = [
  { id: 'ALL', label: 'All' },
  { id: 'REGION', label: 'Enter/exit' },
  { id: 'RANGE', label: 'Ranging' },
  { id: 'CHECKIN', label: 'Check-ins' },
  { id: 'ERROR', label: 'Errors' },
  { id: 'SYSTEM', label: 'System' },
];

const typeColor: Record<LogType, string> = {
  ENTER: colors.ok,
  EXIT: colors.warn,
  STATE: colors.brand,
  RANGE: colors.mute,
  CHECKIN: colors.ink,
  ERROR: colors.bad,
  SYSTEM: colors.mute,
};

function matches(entry: LogEntry, filter: (typeof FILTERS)[number]['id']): boolean {
  if (filter === 'ALL') return true;
  if (filter === 'REGION') return entry.type === 'ENTER' || entry.type === 'EXIT' || entry.type === 'STATE';
  return entry.type === filter;
}

function LogRow({ entry }: { entry: LogEntry }) {
  const accepted = entry.type === 'CHECKIN' ? (entry.data as { accepted?: boolean } | null)?.accepted : undefined;
  return (
    <View style={{ paddingVertical: 8, paddingHorizontal: 16, borderBottomWidth: 1, borderBottomColor: colors.line, backgroundColor: colors.card }}>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'baseline' }}>
        <Text style={[styles.mono, { fontSize: 13, color: colors.mute }]}>{formatClock(entry.ts)}</Text>
        <Text style={{ fontSize: 12, fontWeight: '800', color: accepted === false ? colors.bad : typeColor[entry.type] }}>{entry.type}</Text>
      </View>
      <Text style={{ fontSize: 14, color: colors.ink }} selectable>
        {entry.message}
      </Text>
    </View>
  );
}

export default function LogScreen() {
  const { log, clearLog, loadFullLog, refresh } = useBeacon();
  const { session } = useSession();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('ALL');
  const [sharing, setSharing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const visible = useMemo(() => log.filter((e) => matches(e, filter)), [log, filter]);

  const share = async () => {
    setSharing(true);
    try {
      const entries = await loadFullLog();
      const csv = logToCsv(entries, {
        device: `${Device.manufacturer ?? ''} ${Device.modelName ?? Device.modelId ?? ''}`.trim(),
        os: `${Platform.OS} ${Device.osVersion ?? ''}`.trim(),
        app: Application.nativeApplicationVersion ?? 'unknown',
        user: session?.userId ?? '',
      });
      await Share.share({ title: 'IMS Attendance debug log', message: csv });
    } catch (e) {
      Alert.alert('Could not share the log', (e as Error).message);
    } finally {
      setSharing(false);
    }
  };

  const confirmClear = () =>
    Alert.alert('Clear the debug log?', 'Export it first if you need it for test results.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear', style: 'destructive', onPress: () => void clearLog() },
    ]);

  return (
    <View style={styles.screen}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 12 }}>
        {FILTERS.map((f) => {
          const active = f.id === filter;
          return (
            <Pressable
              key={f.id}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => setFilter(f.id)}
              style={{
                paddingHorizontal: 12,
                minHeight: 36,
                justifyContent: 'center',
                borderRadius: 999,
                borderWidth: 1,
                borderColor: active ? colors.ink : colors.line,
                backgroundColor: active ? colors.ink : colors.card,
              }}
            >
              <Text style={{ color: active ? '#fff' : colors.ink, fontWeight: '600' }}>{f.label}</Text>
            </Pressable>
          );
        })}
      </View>
      <FlatList
        data={visible}
        keyExtractor={(e) => e.id}
        renderItem={({ item }) => <LogRow entry={item} />}
        refreshing={refreshing}
        onRefresh={async () => {
          setRefreshing(true);
          await refresh();
          setRefreshing(false);
        }}
        ListEmptyComponent={<Text style={[styles.p, { padding: 16 }]}>No events yet.</Text>}
      />
      <View style={{ flexDirection: 'row', gap: 8, padding: 12, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.bg }}>
        <View style={{ flex: 1 }}>
          <Button label="Share as CSV" onPress={share} busy={sharing} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Clear" kind="danger" onPress={confirmClear} />
        </View>
      </View>
    </View>
  );
}
