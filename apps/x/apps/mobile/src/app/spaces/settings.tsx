import { router } from 'expo-router';
import Constants from 'expo-constants';
import { Image } from '@/components/sf-image';
import * as Haptics from 'expo-haptics';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { useSpacesAccount } from '@/lib/spaces/account';
import { useMyAvatar } from '@/lib/spaces/my-avatar';
import { THEME_PREFS, getThemePref, setThemePref, type ThemePref } from '@/lib/theme-preference';
import { useColors } from '@/theme/colors';

// Settings (iOS Settings shape): account, appearance, notifications, about.
export default function SettingsScreen() {
  const colors = useColors();
  const account = useSpacesAccount();
  const [theme, setTheme] = useState<ThemePref | null>(null);
  const me = account.orgs?.[0];
  const adminOrgs = account.orgs?.filter(org => org.role === 'admin') ?? [];
  const name = me?.displayName;
  const myAvatar = useMyAvatar(me);
  const version = Constants.expoConfig?.version ?? '';
  const build = Constants.expoConfig?.ios?.buildNumber;

  useEffect(() => {
    void getThemePref().then(setTheme);
  }, []);

  const pickTheme = (pref: ThemePref) => {
    setTheme(pref);
    void setThemePref(pref);
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, gap: 24, paddingBottom: 48 }}
    >
      {account.status === 'signedIn' ? (
        <Group radius={28 /* concentric: 8pt around a 40pt avatar */}>
          <Row first onPress={() => router.push('/spaces/account')}>
            <View style={{ marginLeft: -8, marginVertical: 8 }}>
              <Avatar id={me?.memberId ?? ''} name={name ?? '?'} size={40} url={myAvatar} />
            </View>
            <Text style={{ flex: 1, fontSize: 17, fontWeight: '600', color: colors.label }}>{name ?? 'Your account'}</Text>
            <Chevron />
          </Row>
        </Group>
      ) : null}

      {adminOrgs.length ? <Group label="Imports">
        {adminOrgs.map((org, i) => <Row key={org.address} first={i === 0} onPress={() => router.push({ pathname: '/spaces/slack-import', params: { org: org.address, me: org.memberId, all: '1' } })}>
          <Text style={{ flex: 1, fontSize: 16, color: colors.label }}>Import from Slack{account.orgs!.length > 1 ? ` · ${org.address}` : ''}</Text>
          <Chevron />
        </Row>)}
      </Group> : null}

      <Group label="Appearance">
        {THEME_PREFS.map((t, i) => (
          <Row key={t.key} first={i === 0} onPress={() => pickTheme(t.key)}>
            <Image
              source={t.key === 'system' ? 'sf:circle.lefthalf.filled' : t.key === 'light' ? 'sf:sun.max' : 'sf:moon'}
              style={{ width: 18, height: 18 }}
              tintColor={colors.secondaryLabel}
            />
            <Text style={{ flex: 1, fontSize: 16, color: colors.label }}>{t.label}</Text>
            {theme === t.key ? <Image source="sf:checkmark" style={{ width: 15, height: 15 }} tintColor="#0a84ff" /> : null}
          </Row>
        ))}
      </Group>

      <Group>
        <Row first onPress={() => router.push('/spaces/notifications')}>
          <Image source="sf:bell" style={{ width: 18, height: 18 }} tintColor={colors.secondaryLabel} />
          <Text style={{ flex: 1, fontSize: 16, color: colors.label }}>Notifications</Text>
          <Chevron />
        </Row>
      </Group>

      <Group label="About" footer={version ? `Rowboat Spaces ${version}${build ? ` (${build})` : ''}` : undefined}>
        <Row first onPress={() => void WebBrowser.openBrowserAsync('https://www.rowboatlabs.com/privacy-policy')}>
          <Text style={{ flex: 1, fontSize: 16, color: colors.label }}>Privacy Policy</Text>
          <Image source="sf:arrow.up.right" style={{ width: 12, height: 12 }} tintColor={colors.tertiaryLabel} />
        </Row>
        <Row onPress={() => void WebBrowser.openBrowserAsync('https://www.rowboatlabs.com/terms-of-service')}>
          <Text style={{ flex: 1, fontSize: 16, color: colors.label }}>Terms of Service</Text>
          <Image source="sf:arrow.up.right" style={{ width: 12, height: 12 }} tintColor={colors.tertiaryLabel} />
        </Row>
      </Group>
    </ScrollView>
  );
}

function Chevron() {
  const colors = useColors();
  return <Image source="sf:chevron.right" style={{ width: 8, height: 13 }} tintColor={colors.tertiaryLabel} />;
}

function Group({ label, footer, radius = 12, children }: { label?: string; footer?: string; radius?: number; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={{ fontSize: 13, color: colors.secondaryLabel, paddingHorizontal: 16, textTransform: 'uppercase' }}>{label}</Text> : null}
      <View style={{ borderRadius: radius, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>{children}</View>
      {footer ? <Text style={{ fontSize: 13, lineHeight: 18, color: colors.secondaryLabel, paddingHorizontal: 16 }}>{footer}</Text> : null}
    </View>
  );
}

function Row({ first, onPress, children }: { first?: boolean; onPress?: () => void; children: ReactNode }) {
  const colors = useColors();
  return (
    <Pressable
      disabled={!onPress}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress?.();
      }}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 0.5, borderTopColor: colors.separator,
        backgroundColor: pressed && onPress ? colors.secondaryBackground : 'transparent',
      })}
    >
      {children}
    </Pressable>
  );
}
