import { Tabs, router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Text, type ColorValue } from 'react-native';

import { colors } from '../../components/ui';
import { allRequiredGranted } from '../../services/permissions';
import { useBeacon } from '../../state/beacon';

const icon = (glyph: string) =>
  function TabIcon({ color }: { color: ColorValue }) {
    return <Text style={{ color, fontSize: 18 }}>{glyph}</Text>;
  };

export default function TabsLayout() {
  const { permissions, problems } = useBeacon();
  const shownPermissionFlow = useRef(false);

  // Open the permission flow once per launch if anything required is missing.
  useEffect(() => {
    if (shownPermissionFlow.current || !permissions) return;
    shownPermissionFlow.current = true;
    if (!allRequiredGranted(permissions)) router.push('/permissions');
  }, [permissions]);

  const blocking = problems.filter((p) => p.severity === 'blocking').length;

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.brand,
        headerTintColor: colors.ink,
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: 'Status', tabBarIcon: icon('◉'), tabBarBadge: blocking > 0 ? blocking : undefined }}
      />
      <Tabs.Screen name="log" options={{ title: 'Debug log', tabBarIcon: icon('≡') }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarIcon: icon('⚙') }} />
    </Tabs>
  );
}
