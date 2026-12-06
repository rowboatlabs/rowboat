import { Stack, router, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { MAX_SLACK_ZIP_BYTES, type SlackPeoplePreview, type SlackImportJob, type SlackImportPreview } from '@rowboat/spaces-protocol';
import { spaces } from '@x/shared';
import { PrimaryButton } from '@/components/grouped';
import { markSpacesChanged, useOrg, useOrgClient } from '@/lib/spaces/invites';
import { friendlyError } from '@/lib/spaces/errors';
import { useColors } from '@/theme/colors';

export default function SlackImportScreen() {
  const { org, me, all } = useLocalSearchParams<{ org: string; me: string; all?: string }>();
  const admin = useOrg(org)?.role === 'admin';
  return admin ? <SlackImport key={org} org={org} me={me} selectAll={all === '1'} /> : <Text>Only organization admins can manage Slack imports.</Text>;
}

// 2026-12-06: `selectAll` (the org-level entry in Settings) starts with every channel
// selected, as the desktop's server menu does; New space starts with none.
function SlackImport({ org, me, selectAll }: { org: string; me: string; selectAll: boolean }) {
  const client = useOrgClient(org);
  const colors = useColors();
  const [step, setStep] = useState(0);
  const [people, setPeople] = useState<SlackPeoplePreview['people']>([]);
  const [members, setMembers] = useState<spaces.Member[]>([]);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [personPage, setPersonPage] = useState(0);
  const [preview, setPreview] = useState<SlackImportPreview | null>(null);
  const [bytes, setBytes] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [append, setAppend] = useState(false);
  const [jobs, setJobs] = useState<SlackImportJob[]>([]);
  // 2026-12-06: after Start import, Progress shows that job; earlier ones fold away, as on the desktop.
  const [focusJob, setFocusJob] = useState<string | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  const [expandedJob, setExpandedJob] = useState<string | null>(null);
  const [operation, setOperation] = useState<'preview' | 'start' | 'retry' | null>(null);
  const busy = operation !== null;
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { const result = await client.listSlackImports(); if (!disposed) setJobs(result.jobs); }
      catch (e) { if (!disposed) setError(friendlyError(e)); }
      finally { if (!disposed) timer = setTimeout(poll, 2000); }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [client]);
  const pick = async () => {
    setOperation('preview'); setError('');
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false, type: ['application/zip', 'application/x-zip-compressed'] });
      if (result.canceled) return;
      setPreview(null); setBytes(''); setSelected([]); setPage(0); setQuery(''); setLinks({});
      const file = new File(result.assets[0]!.uri);
      if (!file.size || file.size > MAX_SLACK_ZIP_BYTES) throw new Error('Choose a ZIP up to 100 MiB.');
      const data = await file.bytes();
      const summary = await client.previewSlackImport(data);
      setBytes(await file.base64()); setPreview(summary);
      if (selectAll) setSelected(summary.channels.map(c => c.id));
    } catch (e) { setError(friendlyError(e)); }
    finally { setOperation(null); }
  };
  const review = async () => {
    setOperation('preview'); setError('');
    try {
      const [result, roster] = await Promise.all([client.previewSlackPeople({ bytes, workspace, channelIds: selected }), client.listOrgMembers()]);
      setMembers(roster.filter(m => m.kind === 'human' && !m.deactivatedAt && !m.removedAt));
      setPeople(result.people);
      setLinks({});
      setChoosing(null);
      setPersonPage(0); setStep(2);
    } catch (e) { setError(friendlyError(e)); }
    finally { setOperation(null); }
  };
  const start = async () => {
    setOperation('start'); setError('');
    try {
      const job = await client.startSlackImport({ bytes, workspace: workspace.trim().toLowerCase(), channelIds: selected, links: Object.entries(links).filter(([,id]) => id).map(([userId, memberId]) => ({ userId, memberId })), existingChannels: append ? 'append' : 'skip' });
      setJobs(current => [job, ...current.filter(j => j.id !== job.id)]);
      setFocusJob(job.id); setShowEarlier(false); setStep(3); setPeople([]); setLinks({}); setBytes(''); setPreview(null); setSelected([]); markSpacesChanged(org);
    } catch (e) { setError(friendlyError(e)); }
    finally { setOperation(null); }
  };
  const retry = async (id: string) => {
    setOperation('retry'); setError('');
    try { const job = await client.retrySlackImport(id); setJobs(current => [job, ...current.filter(j => j.id !== id)]); }
    catch (e) { setError(friendlyError(e)); }
    finally { setOperation(null); }
  };
  const linkedCount = Object.values(links).filter(Boolean).length;
  const label = { color: colors.label, fontSize: 15 };
  const input = { ...label, padding: 12, borderRadius: 10, backgroundColor: colors.card };
  // 2026-12-06: as on the desktop, the card says what is happening now and lists the channels
  // while the job runs; once it ends they fold behind "Show channels".
  const renderJob = (job: SlackImportJob) => {
    const { status, count, detail, percent } = spaces.slackImportProgress(job);
    const active = job.status === 'queued' || job.status === 'running';
    const imported = job.channels.filter(c => c.status === 'imported').length;
    const title = spaces.slackImportJobTitle(job);
    const showChannels = active || expandedJob === job.id;
    return <View key={job.id} style={{ gap: 10, padding: 14, borderRadius: 12, backgroundColor: colors.card }}>
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
        {active ? <ActivityIndicator color={colors.label} size="small" /> : <Text style={{ ...label, color: job.status === 'failed' ? colors.destructive : colors.label }}>{job.status === 'failed' ? '!' : '✓'}</Text>}
        <View style={{ flex: 1 }}>
          <Text style={{ ...label, fontWeight: '600' }}>{status} <Text style={{ fontWeight: '400', color: colors.secondaryLabel }}>· {title.channels}</Text></Text>
          <Text style={{ color: colors.secondaryLabel, fontSize: 13 }}>{[job.workspace, title.started, !active && imported > 0 ? `${imported} of ${job.channels.length} imported` : ''].filter(Boolean).join(' · ')}</Text>
        </View>
        {active && <Text style={{ ...label, fontVariant: ['tabular-nums'] }}>{percent}%</Text>}
      </View>
      {active && <View accessible accessibilityRole="progressbar" accessibilityLabel={`Import progress for ${job.workspace}`} accessibilityValue={{ min: 0, max: 100, now: percent, text: [count, detail].filter(Boolean).join('. ') }} style={{ height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.separator }}>
        <View style={{ width: `${percent}%`, height: '100%', backgroundColor: colors.accent }} />
      </View>}
      <Text accessibilityLiveRegion="polite" style={{ color: colors.secondaryLabel, fontSize: 13 }}>{detail ? `Now importing ${detail}` : count}</Text>
      {job.error && <Text style={{ color: colors.destructive }}>{job.error}</Text>}
      {job.status === 'failed' && <PrimaryButton label="Retry remaining channels" busy={busy} onPress={() => void retry(job.id)} />}
      {!active && <Pressable accessibilityRole="button" accessibilityState={{ expanded: showChannels }} onPress={() => setExpandedJob(showChannels ? null : job.id)} style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ ...label, fontWeight: '600', color: colors.accent }}>{showChannels ? 'Hide channels' : 'Show channels'}</Text>
      </Pressable>}
      {showChannels && job.channels.map(c => {
        const state = spaces.slackImportChannelState(job, c);
        return <Pressable key={c.id} disabled={c.status === 'pending'} accessibilityRole={c.status === 'pending' ? undefined : 'link'} onPress={() => { markSpacesChanged(org); router.push({ pathname: '/spaces/chat', params: { org, me, space: c.spaceId, title: c.name } }); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }}>
          <Text numberOfLines={1} style={{ ...label, flex: 1 }}>#{c.name}</Text>
          <Text style={{ fontSize: 13, color: state.tone === 'error' ? colors.destructive : state.tone === 'muted' ? colors.tertiaryLabel : colors.secondaryLabel }}>{state.tone === 'done' ? '✓ ' : ''}{state.label}{c.status !== 'pending' ? '  →' : ''}</Text>
        </Pressable>;
      })}
      {job.warnings?.length > 0 && <Text style={{ color: colors.tertiaryLabel, fontSize: 12 }}>A few things didn’t come across, which is normal for Slack exports.</Text>}
    </View>;
  };
  return <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 40 }}>
    <Stack.Screen options={{ title: 'Import from Slack' }} />
    <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}><Image source={require('../../../assets/images/slack.svg')} style={{ width: 28, height: 28 }} /><Text style={{ ...label, fontWeight: '600' }}>Import from Slack</Text></View>
    <View style={{flexDirection: 'row', justifyContent: 'space-between'}}>{['Upload','Channels','People','Progress'].map((title,i) => <Text key={title} accessibilityState={{selected: i === step}} style={{color: i === step ? colors.label : colors.secondaryLabel, fontWeight: i === step ? '700' : '400'}}>{title}</Text>)}</View>
    {error ? <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</Text> : null}
    {step === 0 && <>
      <SlackSuggestionQueue client={client} />
      <Text style={label}>Choose the Slack workspace and its JSON export.</Text>
      <TextInput accessibilityLabel="Slack workspace domain" placeholder="team.slack.com" placeholderTextColor={colors.tertiaryLabel} autoCapitalize="none" autoCorrect={false} style={input} value={workspace} onChangeText={setWorkspace} />
      <PrimaryButton label="Choose Slack export ZIP" busy={busy} onPress={() => void pick()} />
      {preview && <Text style={label}>{preview.channels.length} channels · {preview.records.accepted.toLocaleString()} records ready</Text>}
      {preview && spaces.slackImportNotes(preview.warnings).length > 0 && <Text style={{color:colors.secondaryLabel, fontSize: 13}}>A few things won’t come across, which is normal for Slack exports. Nothing to fix.{'\n'}{spaces.slackImportNotes(preview.warnings).map(n => `${n.count.toLocaleString()} ${n.label}`).join('\n')}</Text>}
      <PrimaryButton label="Choose channels" disabled={busy || !preview || !/^[a-z0-9][a-z0-9.-]{0,127}$/i.test(workspace.trim())} onPress={() => setStep(1)} />
      {jobs.length > 0 && <PrimaryButton label="Recent imports" onPress={() => { setFocusJob(null); setStep(3); }} />}
    </>}
    {step === 1 && preview && <>
      {preview.channels.length > 0 && <View style={{ padding: 14, borderRadius: 12, backgroundColor: colors.card, gap: 4 }}>
        <Text style={{ ...label, fontWeight: '600' }}>{spaces.slackImportChannelsIntro(preview.channels.length).title}</Text>
        <Text style={{ color: colors.secondaryLabel }}>{spaces.slackImportChannelsIntro(preview.channels.length).detail}</Text>
      </View>}
      <TextInput accessibilityLabel="Search channels" placeholder="Search channels" placeholderTextColor={colors.tertiaryLabel} style={input} value={query} onChangeText={text => { setQuery(text); setPage(0); }} />
      {(() => {
        const shown = preview.channels.filter(c => c.name.toLowerCase().includes(query.toLowerCase())).map(c => c.id);
        const allShown = shown.length > 0 && shown.every(id => selected.includes(id));
        return <Pressable disabled={busy || !shown.length} accessibilityRole="button" onPress={() => setSelected(ids => allShown ? ids.filter(id => !shown.includes(id)) : [...new Set([...ids, ...shown])])}>
          <Text style={{ ...label, fontWeight: '600', color: colors.accent }}>{allShown ? (query ? 'Deselect matches' : 'Deselect all') : (query ? 'Select matches' : 'Select all')} · {selected.length} selected</Text>
        </Pressable>;
      })()}
      {preview.channels.filter(c => c.name.toLowerCase().includes(query.toLowerCase())).slice(page * 50, (page + 1) * 50).map(c => <Pressable key={c.id} disabled={busy} accessibilityRole="checkbox" accessibilityState={{ checked: selected.includes(c.id) }} onPress={() => setSelected(ids => ids.includes(c.id) ? ids.filter(id => id !== c.id) : [...ids, c.id])} style={{ padding: 12, borderRadius: 10, backgroundColor: colors.card }}>
        <Text style={label}>{selected.includes(c.id) ? '☑' : '☐'} #{c.name} · {c.messages} messages / {c.replies} replies</Text>
        <Text style={{ color: colors.secondaryLabel }}>{c.private ? 'Private' : 'Public'}{c.archived ? ' · Archived' : ''}</Text>
      </Pressable>)}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Pressable disabled={!page} onPress={() => setPage(page - 1)}><Text style={label}>Previous</Text></Pressable>
        <Text style={label}>Page {page + 1}</Text>
        <Pressable disabled={(page + 1) * 50 >= preview.channels.filter(c => c.name.toLowerCase().includes(query.toLowerCase())).length} onPress={() => setPage(page + 1)}><Text style={label}>Next</Text></Pressable>
      </View>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}><Switch accessibilityLabel="Append new messages" value={append} onValueChange={setAppend} /><Text style={{ ...label, flex: 1 }}>Append new messages to previously imported channels</Text></View>
      <Text style={{ color: colors.secondaryLabel }}>Use the same workspace domain on repeat imports. Existing messages stay unchanged. File links are preserved; attachments are not downloaded.</Text>
      <PrimaryButton label="Review people" busy={busy} disabled={!selected.length || selected.length > 100} onPress={() => void review()} />
      <PrimaryButton label="Back" disabled={busy} onPress={() => setStep(0)} />
    </>}
    {step === 2 && <>
      <Text style={{...label, fontWeight:'600'}}>Who should appear on imported messages?</Text>
      <Text style={{color:colors.secondaryLabel}}>Approve links individually. A linked member joins each channel whose exported roster includes that sender. Later email matches appear in Imports.</Text>
      {!people.length && <Text style={label}>No people found in these channels.</Text>}
      {people.slice(personPage * 50, (personPage + 1) * 50).map(person => {
        const linked = members.find(m => m.id === links[person.id]);
        const match = person.candidates[0];
        const choose = (id: string) => setLinks(current => ({ ...current, [person.id]: id }));
        return <View key={person.id} style={{flexDirection:'row', gap:12, padding:12, borderRadius:10, backgroundColor:colors.card}}>
          <View style={{flex:0.85, gap:4}}>
            <Text style={{color:colors.secondaryLabel}}>Slack · Original author</Text>
            <Text style={{...label, fontWeight:'600'}}>{person.name}</Text>
            {person.email && <Text style={label}>{person.email}</Text>}
            <Text style={{color:colors.secondaryLabel}}>{person.id} · {spaces.slackAccountStatus(person.deactivated)}</Text>
          </View>
          <View style={{flex:1.15, gap:6}}>
            <Text style={{color:colors.secondaryLabel}}>Rowboat · After import</Text>
            {match && <Text style={label}>Email match · {match.name}</Text>}
            <Text style={label}>{linked ? `Approved · ${linked.displayName}` : 'Keep Slack author'}</Text>
            {match && !linked && <PrimaryButton label="Approve match" onPress={() => choose(match.id)} />}
            {linked && <PrimaryButton label="Undo link" onPress={() => choose('')} />}
            <PrimaryButton label={choosing === person.id ? 'Close member list' : 'Choose a member'} onPress={() => setChoosing(choosing === person.id ? null : person.id)} />
            {choosing === person.id && members.map(m => <Pressable key={m.id} accessibilityRole="button" onPress={() => { choose(m.id); setChoosing(null); }}>
              <Text style={{ ...label, paddingVertical: 8 }}>{m.displayName} · {m.id}</Text>
            </Pressable>)}
          </View>
        </View>;
      })}
      {people.length > 50 && <View><PrimaryButton label="Previous people" disabled={!personPage} onPress={() => setPersonPage(personPage-1)} /><PrimaryButton label="Next people" disabled={(personPage+1)*50 >= people.length} onPress={() => setPersonPage(personPage+1)} /></View>}
      <Text style={label}>{linkedCount} {linkedCount === 1 ? 'link' : 'links'} confirmed · {people.length - linkedCount} will keep their Slack author</Text>
      <Text style={{color:colors.secondaryLabel}}>Only organization admins see email addresses here.</Text>
      <PrimaryButton label="Start import" busy={busy} disabled={busy} onPress={() => void start()} />
      <PrimaryButton label="Back" disabled={busy} onPress={() => setStep(1)} />
    </>}
    {step === 3 && (() => {
      const current = focusJob ? jobs.find(job => job.id === focusJob) : undefined;
      if (!current) return jobs.map(renderJob);
      const earlier = jobs.filter(job => job.id !== current.id);
      return <>
        {renderJob(current)}
        {earlier.length > 0 && <Pressable accessibilityRole="button" accessibilityState={{ expanded: showEarlier }} onPress={() => setShowEarlier(!showEarlier)} style={{ minHeight: 44, justifyContent: 'center' }}>
          <Text style={{ ...label, fontWeight: '600', color: colors.accent }}>{showEarlier ? 'Hide earlier imports' : `Earlier imports (${earlier.length})`}</Text>
        </Pressable>}
        {showEarlier && earlier.map(renderJob)}
      </>;
    })()}
    {step === 3 && <PrimaryButton label="Finish import" onPress={() => router.back()} />}
    {step === 3 && <Pressable accessibilityRole="button" onPress={() => setStep(0)} style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }}><Text style={{ ...label, color: colors.accent }}>Import another export</Text></Pressable>}
  </ScrollView>;
}

function SlackSuggestionQueue({ client }: { client: ReturnType<typeof useOrgClient> }) {
  const colors = useColors();
  const [rows, setRows] = useState<spaces.SlackSuggestion[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    client.listSlackSuggestions().then(result => { if (active) setRows(result.suggestions); })
      .catch(e => { if (active) setError(friendlyError(e)); });
    return () => { active = false; };
  }, [client, revision]);
  const review = async (row: spaces.SlackSuggestion, action: spaces.ReviewSlackSuggestion['action']) => {
    setBusy(true); setError('');
    try { await client.reviewSlackSuggestion({ ...row, action }); }
    catch (e) { setError(friendlyError(e)); }
    finally { setRevision(n => n + 1); setBusy(false); }
  };
  const renderRow = (row: spaces.SlackSuggestion) => <View key={JSON.stringify([row.workspace, row.userId, row.destinations.map(d => d.spaceId)])}
    style={{ gap: 6, backgroundColor: colors.card, padding: 12, borderRadius: 10 }}>
    <Text style={{ color: colors.label }}>{row.name} · {spaces.slackAccountStatus(row.deactivated)}</Text>
    <Text style={{ color: colors.secondaryLabel }}>{row.workspace} · {row.userId}</Text>
    <Text style={{ color: colors.label }}>{row.email} → {row.memberName} ({row.memberId})</Text>
    {row.destinations.map(d => <Text key={d.spaceId} style={{ color: colors.secondaryLabel }}>
      #{d.spaceName} · {d.onRoster ? 'Links history and adds membership' : 'Links history only'}{d.archived && ' · Unarchive to approve'}
    </Text>)}
    {row.dismissed ? <PrimaryButton label="Reopen" disabled={busy} onPress={() => void review(row, 'reopen')} /> : <>
      <PrimaryButton label="Approve" disabled={busy || row.destinations.some(d => d.archived)} onPress={() => void review(row, 'approve')} />
      <PrimaryButton label="Dismiss" disabled={busy} onPress={() => void review(row, 'dismiss')} />
    </>}
  </View>;
  const pending = rows.filter(row => !row.dismissed);
  const dismissed = rows.filter(row => row.dismissed);
  return <View style={{ gap: 8 }}>
    <Text style={{ fontWeight: '600', color: colors.label }}>Suggested profile links</Text>
    {!!error && <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</Text>}
    {pending.length ? pending.map(renderRow) : <Text style={{ color: colors.secondaryLabel }}>No pending email matches.</Text>}
    {dismissed.length > 0 && <PrimaryButton label={`${expanded ? 'Hide' : 'Show'} dismissed (${dismissed.length})`} onPress={() => setExpanded(!expanded)} />}
    {expanded && dismissed.map(renderRow)}
    <PrimaryButton label="Refresh suggestions" disabled={busy} onPress={() => { setError(''); setRevision(n => n + 1); }} />
  </View>;
}
