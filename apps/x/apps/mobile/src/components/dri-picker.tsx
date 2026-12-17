import { Text } from 'react-native';
import type { Member } from '@rowboat/spaces-protocol';

import { Avatar } from '@/components/avatar';
import { isAgentFace } from '@/lib/spaces/member-faces';
import { Group, Row, Tick } from '@/components/grouped';
import { driChoices } from '@/lib/spaces/autonomy';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

/**
 * The team agents that may run a space (2026-12-02, autonomous spaces), one
 * row each with a tick on the one chosen. New space and a space's Members
 * screen both ask with it. `members` is the org's roster; the picker keeps
 * only those Harbor accepts as DRI.
 */
export function DriPicker({ members, space, value, onChange, label = 'DRI', footer, disabled }: {
  members: Iterable<Member>;
  /** The space the DRI is for, when it exists: its own agent may run it. */
  space?: { agentId?: string };
  value: string | undefined;
  onChange: (memberId: string) => void;
  label?: string;
  footer?: string;
  disabled?: boolean;
}) {
  const colors = useColors();
  const agents = driChoices(members, space);
  if (agents.length === 0) {
    return (
      <Group label={label} footer="An autonomous space is run by a team agent, and this server has none yet. Make one in Agents.">
        <Row first>
          <Text style={{ flex: 1, ...type.body, color: colors.tertiaryLabel }}>No team agents</Text>
        </Row>
      </Group>
    );
  }
  return (
    <Group label={label} footer={footer}>
      {agents.map((m, i) => (
        <Row key={m.id} first={i === 0} disabled={disabled} onPress={() => onChange(m.id)}>
          <Avatar id={m.id} name={m.displayName} size={28} url={m.avatarUrl} agent={isAgentFace(m)} />
          <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{m.displayName}</Text>
          <Tick on={value === m.id} />
        </Row>
      ))}
    </Group>
  );
}
