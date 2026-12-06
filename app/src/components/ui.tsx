import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

export const colors = {
  bg: '#F4F6F8',
  card: '#FFFFFF',
  ink: '#111827',
  mute: '#5B6472',
  line: '#E3E7EC',
  brand: '#1D4ED8',
  ok: '#047857',
  okBg: '#D1FAE5',
  warn: '#92400E',
  warnBg: '#FEF3C7',
  bad: '#B91C1C',
  badBg: '#FEE2E2',
};

export type Tone = 'ok' | 'warn' | 'bad' | 'neutral';

const toneColors: Record<Tone, { fg: string; bg: string }> = {
  ok: { fg: colors.ok, bg: colors.okBg },
  warn: { fg: colors.warn, bg: colors.warnBg },
  bad: { fg: colors.bad, bg: colors.badBg },
  neutral: { fg: colors.mute, bg: '#EEF1F4' },
};

export function Card({ children, title, tone }: { children: ReactNode; title?: string; tone?: Tone }) {
  const border = tone && tone !== 'neutral' ? { borderColor: toneColors[tone].fg, borderWidth: 1.5 } : null;
  return (
    <View style={[styles.card, border]}>
      {title ? <Text style={styles.cardTitle}>{title}</Text> : null}
      {children}
    </View>
  );
}

export function Row({ label, value, tone, mono }: { label: string; value: ReactNode; tone?: Tone; mono?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      {typeof value === 'string' || typeof value === 'number' ? (
        <Text
          style={[styles.rowValue, mono && styles.mono, tone ? { color: toneColors[tone].fg } : null]}
          selectable
        >
          {value}
        </Text>
      ) : (
        value
      )}
    </View>
  );
}

export function Pill({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  return (
    <View style={[styles.pill, { backgroundColor: toneColors[tone].bg }]}>
      <Text style={[styles.pillText, { color: toneColors[tone].fg }]}>{label}</Text>
    </View>
  );
}

export function Button({
  label,
  onPress,
  kind = 'primary',
  disabled,
  busy,
}: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  busy?: boolean;
}) {
  const palette =
    kind === 'primary'
      ? { bg: colors.brand, fg: '#FFFFFF', border: colors.brand }
      : kind === 'danger'
        ? { bg: colors.card, fg: colors.bad, border: colors.bad }
        : { bg: colors.card, fg: colors.ink, border: colors.line };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy }}
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: palette.bg, borderColor: palette.border, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 },
      ]}
    >
      {busy ? <ActivityIndicator color={palette.fg} /> : <Text style={[styles.buttonText, { color: palette.fg }]}>{label}</Text>}
    </Pressable>
  );
}

export function Field({ label, hint, ...props }: TextInputProps & { label: string; hint?: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        placeholderTextColor="#9AA3AF"
        autoCapitalize="none"
        autoCorrect={false}
        {...props}
        style={[styles.input, props.style]}
      />
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Notice({ tone, title, children }: { tone: Tone; title: string; children?: ReactNode }) {
  return (
    <View style={[styles.notice, { backgroundColor: toneColors[tone].bg }]}>
      <Text style={[styles.noticeTitle, { color: toneColors[tone].fg }]}>{title}</Text>
      {children ? <Text style={styles.noticeBody}>{children}</Text> : null}
    </View>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: 16, gap: 12, paddingBottom: 40 },
  h1: { fontSize: 26, fontWeight: '800', color: colors.ink },
  p: { fontSize: 15, lineHeight: 21, color: colors.mute },
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 14, gap: 8, borderWidth: 1, borderColor: colors.line },
  cardTitle: { fontSize: 13, fontWeight: '700', color: colors.mute, textTransform: 'uppercase', letterSpacing: 0.5 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, minHeight: 28 },
  rowLabel: { fontSize: 15, color: colors.mute, flexShrink: 0 },
  rowValue: { fontSize: 15, color: colors.ink, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  mono: { fontFamily: 'Menlo', fontVariant: ['tabular-nums'] },
  pill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  pillText: { fontSize: 13, fontWeight: '700' },
  button: { minHeight: 48, borderRadius: 12, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  buttonText: { fontSize: 16, fontWeight: '700' },
  field: { gap: 6 },
  fieldLabel: { fontSize: 14, fontWeight: '600', color: colors.ink },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 16,
    color: colors.ink,
    backgroundColor: colors.card,
  },
  hint: { fontSize: 13, color: colors.mute },
  notice: { borderRadius: 12, padding: 12, gap: 4 },
  noticeTitle: { fontSize: 15, fontWeight: '700' },
  noticeBody: { fontSize: 14, lineHeight: 20, color: colors.ink },
});
