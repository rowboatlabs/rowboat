import { Stack, router, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { openBrowserAsync } from 'expo-web-browser';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { MAX_SLACK_ZIP_BYTES, type SlackPeoplePreview, type SlackImportJob, type SlackImportPreview } from '@rowboat/spaces-protocol';
import { spaces } from '@x/shared';
import { Group, PrimaryButton, Row } from '@/components/grouped';
import { markSpacesChanged, useOrg, useOrgClient } from '@/lib/spaces/invites';
import { friendlyError } from '@/lib/spaces/errors';
import { useColors, type Colors } from '@/theme/colors';
import { type } from '@/theme/type';

// 2026-12-10: the phone follows the web app's wizard (components/spaces/slack-import-preview.tsx):
// the guide and the ZIP on Upload, the workspace domain with the channels, the profile choice
// on People, and job cards that lead with what is happening now. The words are the web's.

export default function SlackImportScreen() {
  const { org, me, all } = useLocalSearchParams<{ org: string; me: string; all?: string }>();
  const admin = useOrg(org)?.role === 'admin';
  return admin ? <SlackImport key={org} org={org} me={me} selectAll={all === '1'} /> : <Text>Only organization admins can manage Slack imports.</Text>;
}

const STEPS = ['Upload', 'Channels', 'People', 'Progress'];
const PAGE = 50;
const SLACK_EXPORT_HELP = 'https://slack.com/help/articles/201658943-Export-your-workspace-data';

function countLabel(count: number, singular: string, plural = singular + 's') {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

const historyDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
function historyRange(first?: string, last?: string) {
  if (!first || !last) return '';
  const start = new Date(Number(first) * 1000);
  const end = new Date(Number(last) * 1000);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end < start) return '';
  // Hermes may lack formatRange; the two ends read the same.
  const range = typeof historyDate.formatRange === 'function' ? historyDate.formatRange(start, end) : `${historyDate.format(start)} – ${historyDate.format(end)}`;
  return `${range} UTC`;
}

// 2026-12-06 (web): from the server menu (on the phone, Settings → Imports) every channel
// starts selected; New space starts with none. The suggestion queue lives in Imports.
function SlackImport({ org, me, selectAll }: { org: string; me: string; selectAll: boolean }) {
  const client = useOrgClient(org);
  const colors = useColors();
  const [step, setStep] = useState(0);
  const [people, setPeople] = useState<SlackPeoplePreview['people']>([]);
  const [members, setMembers] = useState<spaces.Member[]>([]);
  const [linkProfiles, setLinkProfiles] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [personPage, setPersonPage] = useState(0);
  const [preview, setPreview] = useState<SlackImportPreview | null>(null);
  const [filename, setFilename] = useState('');
  const [bytes, setBytes] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [append, setAppend] = useState(false);
  const [jobs, setJobs] = useState<SlackImportJob[]>([]);
  const [spaceNames, setSpaceNames] = useState<ReadonlySet<string>>(new Set());
  // After Start import, Progress shows that job; earlier ones fold away. Recent imports shows them all.
  const [focusJob, setFocusJob] = useState<string | null>(null);
  const [operation, setOperation] = useState<'preview' | 'people' | 'start' | 'retry' | null>(null);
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
  // A channel whose name a space already has says so: imports never merge by name.
  useEffect(() => {
    let active = true;
    client.listSpaces().then(list => { if (active) setSpaceNames(new Set(list.map(s => s.name.toLowerCase()))); }).catch(() => {});
    return () => { active = false; };
  }, [client]);
  const pick = async () => {
    setOperation('preview'); setError('');
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false, type: ['application/zip', 'application/x-zip-compressed'] });
      if (result.canceled) return;
      const asset = result.assets[0]!;
      setPreview(null); setBytes(''); setSelected([]); setPage(0); setQuery(''); setLinks({}); setLinkProfiles(false); setPeople([]); setFilename(asset.name);
      const file = new File(asset.uri);
      if (!file.size || file.size > MAX_SLACK_ZIP_BYTES) throw new Error('Choose a non-empty Slack export ZIP up to 100 MiB.');
      const data = await file.bytes();
      const summary = await client.previewSlackImport(data);
      setBytes(await file.base64()); setPreview(summary);
      if (selectAll) setSelected(summary.channels.map(c => c.id));
    } catch (e) { setError(friendlyError(e)); }
    finally { setOperation(null); }
  };
  const review = async () => {
    setOperation('people'); setError('');
    try {
      const [result, roster] = await Promise.all([client.previewSlackPeople({ bytes, workspace, channelIds: selected }), client.listOrgMembers()]);
      setMembers(roster.filter(m => m.kind === 'human' && !m.deactivatedAt && !m.removedAt));
      setPeople(result.people);
      setLinks({}); setChoosing(null);
      setPersonPage(0); setStep(2);
    } catch (e) { setError(friendlyError(e)); }
    finally { setOperation(null); }
  };
  const start = async () => {
    setOperation('start'); setError('');
    try {
      const chosenLinks = linkProfiles ? Object.entries(links).filter(([, id]) => id).map(([userId, memberId]) => ({ userId, memberId })) : [];
      const job = await client.startSlackImport({ bytes, workspace: workspace.trim().toLowerCase(), channelIds: selected, links: chosenLinks, existingChannels: append ? 'append' : 'skip' });
      setJobs(current => [job, ...current.filter(j => j.id !== job.id)]);
      setFocusJob(job.id); setStep(3); setPeople([]); setLinks({}); setBytes(''); setPreview(null); setSelected([]); markSpacesChanged(org);
    } catch (e) { setError(friendlyError(e)); }
    finally { setOperation(null); }
  };
  const retry = async (id: string) => {
    setOperation('retry'); setError('');
    try { const job = await client.retrySlackImport(id); setJobs(current => [job, ...current.filter(j => j.id !== id)]); }
    catch (e) { setError(friendlyError(e)); }
    finally { setOperation(null); }
  };
  const openSpace = (channel: SlackImportJob['channels'][number]) => {
    markSpacesChanged(org);
    router.push({ pathname: '/spaces/chat', params: { org, me, space: channel.spaceId, title: channel.name } });
  };

  const channels = preview?.channels.filter(c => c.name.toLowerCase().includes(query.toLowerCase())) ?? [];
  const chosen = preview?.channels.filter(c => selected.includes(c.id)) ?? [];
  const allShown = channels.length > 0 && channels.every(c => selected.includes(c.id));
  const previousChannels = new Set(jobs.filter(job => job.workspace === workspace.trim().toLowerCase())
    .flatMap(job => job.channels.filter(c => c.status !== 'pending').map(c => c.id)));
  const canReview = chosen.length > 0 && chosen.length <= 100 && /^[a-z0-9][a-z0-9.-]{0,127}$/i.test(workspace.trim());
  const toggle = (id: string) => setSelected(ids => ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);
  const toggleShown = () => {
    const shown = channels.map(c => c.id);
    setSelected(ids => allShown ? ids.filter(id => !shown.includes(id)) : [...new Set([...ids, ...shown])]);
  };
  const input = { ...type.body, color: colors.label, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12, borderCurve: 'continuous' as const, backgroundColor: colors.card };

  return <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 40 }}>
    <Stack.Screen options={{ title: 'Import from Slack' }} />
    <Steps step={step} />
    {error ? <Card colors={colors} tint={colors.destructive}><Text accessibilityRole="alert" style={{ ...type.body, color: colors.destructive }}>{error}</Text></Card> : null}

    {step === 0 && <>
      {selectAll && <SlackSuggestionQueue client={client} />}
      <SlackImportGuide />
      <View style={{ alignItems: 'center', gap: 10, padding: 20, borderRadius: 20, borderCurve: 'continuous', borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.separator, backgroundColor: colors.card }}>
        <Image source={require('../../../assets/images/slack.svg')} style={{ width: 32, height: 32 }} />
        <Text style={{ ...type.bodyStrong, color: colors.label, textAlign: 'center' }}>{preview ? filename : 'Choose your Slack export ZIP'}</Text>
        <Text style={{ ...type.caption, color: colors.secondaryLabel, textAlign: 'center' }}>{preview ? `${countLabel(preview.channels.length, 'channel')} · ${countLabel(preview.records.accepted, 'record')} ready` : 'Original Slack export · ZIP up to 100 MiB'}</Text>
        {operation === 'preview'
          ? <View accessibilityRole="progressbar" style={{ flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 36 }}><ActivityIndicator color={colors.label} /><Text style={{ ...type.caption, color: colors.secondaryLabel }}>Checking {filename || 'the export'}…</Text></View>
          : <SmallButton center label={preview ? 'Replace ZIP' : 'Browse files'} onPress={() => void pick()} />}
      </View>
      {preview && <ImportNotes warnings={preview.warnings} />}
      <PrimaryButton label="Choose channels" disabled={busy || !preview} onPress={() => setStep(1)} />
      {jobs.length > 0 && <TextButton label="Recent imports" onPress={() => { setFocusJob(null); setStep(3); }} />}
    </>}

    {step === 1 && preview && <>
      {preview.channels.length > 0 && <Card colors={colors}>
        <Text style={{ ...type.bodyStrong, color: colors.label }}>{spaces.slackImportChannelsIntro(preview.channels.length).title}</Text>
        <Text style={{ ...type.caption, color: colors.secondaryLabel, lineHeight: 18 }}>{spaces.slackImportChannelsIntro(preview.channels.length).detail}</Text>
      </Card>}
      <View style={{ gap: 6 }}>
        <Text style={{ ...type.section, color: colors.secondaryLabel, paddingHorizontal: 16 }}>Slack workspace domain</Text>
        <TextInput accessibilityLabel="Slack workspace domain" placeholder="team.slack.com" placeholderTextColor={colors.tertiaryLabel} autoCapitalize="none" autoCorrect={false} keyboardType="url" style={input} value={workspace} onChangeText={setWorkspace} />
      </View>
      {preview.channels.length === 0 ? <Text style={{ ...type.body, color: colors.label }}>No supported channels were found in this export.</Text> : <>
        <TextInput accessibilityLabel="Search Slack channels" placeholder="Find channels…" placeholderTextColor={colors.tertiaryLabel} autoCapitalize="none" autoCorrect={false} style={input} value={query} onChangeText={text => { setQuery(text); setPage(0); }} />
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 }}>
            <Text style={{ ...type.section, color: colors.secondaryLabel }}>Channels ({channels.length})</Text>
            <Pressable accessibilityRole="button" disabled={busy || !channels.length} onPress={toggleShown} hitSlop={8}>
              <Text style={{ ...type.caption, fontWeight: '600', color: colors.accent }}>{allShown ? (query ? 'Deselect matches' : 'Deselect all') : (query ? 'Select matches' : 'Select all')}</Text>
            </Pressable>
          </View>
          <View style={{ borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>
            {channels.slice(page * PAGE, (page + 1) * PAGE).map((c, i) => {
              const on = selected.includes(c.id);
              const notice = previousChannels.has(c.id) ? (append ? 'Append new messages' : 'Previously imported · will skip')
                : spaceNames.has(c.name.toLowerCase()) ? 'Name already in use · imports never merge by name' : '';
              const dates = historyRange(c.firstTimestamp, c.lastTimestamp);
              return <Pressable key={c.id} disabled={busy} accessibilityRole="checkbox" accessibilityLabel={`Select ${c.name}`} accessibilityState={{ checked: on }} onPress={() => toggle(c.id)}
                style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}>
                {i > 0 && <View style={{ height: 0.5, marginLeft: 48, backgroundColor: colors.separator }} />}
                <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10 }}>
                  <Check on={on} colors={colors} />
                  <View style={{ flex: 1, gap: 1 }}>
                    <Text style={{ ...type.bodyStrong, color: colors.label }}>#{c.name}</Text>
                    <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{c.private ? 'Private' : 'Public'}{c.archived ? ' · Archived' : ''}</Text>
                    {dates ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>{dates}</Text> : null}
                    {notice ? <Text style={{ ...type.caption, color: colors.label }}>{notice}</Text> : null}
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={{ ...type.caption, fontWeight: '600', color: colors.label, fontVariant: ['tabular-nums'] }}>{countLabel(c.messages, 'message')}</Text>
                    <Text style={{ ...type.caption, color: colors.secondaryLabel, fontVariant: ['tabular-nums'] }}>{countLabel(c.replies, 'reply', 'replies')}</Text>
                  </View>
                </View>
              </Pressable>;
            })}
            {channels.length === 0 && <Text style={{ ...type.caption, color: colors.secondaryLabel, textAlign: 'center', padding: 24 }}>No matching channels.</Text>}
          </View>
          <Text accessibilityLiveRegion="polite" style={{ ...type.caption, color: colors.secondaryLabel, paddingHorizontal: 16, fontVariant: ['tabular-nums'] }}>
            <Text style={{ fontWeight: '600', color: colors.label }}>{countLabel(chosen.length, 'channel')} selected</Text>
            {' · '}{countLabel(chosen.reduce((n, c) => n + c.messages, 0), 'message')} · {countLabel(chosen.reduce((n, c) => n + c.replies, 0), 'reply', 'replies')}
          </Text>
        </View>
        {channels.length > PAGE && <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <SmallButton label="Previous" disabled={page === 0} onPress={() => setPage(page - 1)} />
          <Text style={{ ...type.caption, color: colors.secondaryLabel }}>Page {page + 1} of {Math.ceil(channels.length / PAGE)}</Text>
          <SmallButton label="Next" disabled={(page + 1) * PAGE >= channels.length} onPress={() => setPage(page + 1)} />
        </View>}
      </>}
      {chosen.length > 0 && <Group footer={append ? 'An organization admin can append new messages to a space they previously imported.' : undefined}>
        <Row first>
          <Text style={{ ...type.body, color: colors.label, flex: 1, paddingVertical: 10 }}>Append new messages to channels I previously imported</Text>
          <Switch accessibilityLabel="Append new messages" value={append} onValueChange={setAppend} />
        </Row>
      </Group>}
      {chosen.length > 100 && <Text accessibilityRole="alert" style={{ ...type.caption, color: colors.destructive }}>Select 100 channels or fewer to start this import.</Text>}
      <PrimaryButton label={operation === 'people' ? 'Finding people' : 'Next: People'} busy={operation === 'people'} disabled={!canReview} onPress={() => void review()} />
      <TextButton label="Back" disabled={busy} onPress={() => setStep(0)} />
    </>}

    {step === 2 && <>
      <View style={{ gap: 4 }}>
        <Text style={{ ...type.title, color: colors.label }}>People</Text>
        <Text style={{ ...type.body, color: colors.secondaryLabel }}>Choose how the Slack authors in these channels appear in Rowboat.</Text>
      </View>
      <Group label="Profiles for this import" footer={linkProfiles
        ? 'Choose the links to approve when you start the import. Linked members join only channels whose exported roster includes them. Later email matches appear in Settings → Imports.'
        : 'Messages keep their original Slack authors. You can link people later from a message or from Settings → Imports.'}>
        {[{ title: 'Keep Slack profiles', link: false }, { title: 'Link Rowboat profiles', link: true }].map(({ title, link }, i) =>
          <Row key={title} first={i === 0} onPress={() => setLinkProfiles(link)}>
            <Radio on={linkProfiles === link} colors={colors} />
            <Text accessibilityRole="radio" accessibilityState={{ checked: linkProfiles === link }} style={{ ...type.body, color: colors.label, flex: 1 }}>{title}</Text>
          </Row>)}
      </Group>
      {linkProfiles && people.length === 0 && <Text style={{ ...type.body, color: colors.secondaryLabel }}>No Slack people to link in these channels.</Text>}
      {linkProfiles && people.length > 0 && <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 16 }}>
          <Text style={{ ...type.section, color: colors.secondaryLabel }}>Slack author</Text>
          <Text style={{ ...type.section, color: colors.secondaryLabel }}>After import</Text>
        </View>
        <View style={{ borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>
          {people.slice(personPage * PAGE, (personPage + 1) * PAGE).map((person, i) => {
            const match = person.candidates[0];
            const linked = members.find(m => m.id === links[person.id]);
            const open = choosing === person.id;
            const choose = (id: string) => { setLinks(current => ({ ...current, [person.id]: id })); setChoosing(null); };
            return <View key={person.id}>
              {i > 0 && <View style={{ height: 0.5, marginLeft: 60, backgroundColor: colors.separator }} />}
              <View style={{ flexDirection: 'row', gap: 12, padding: 14 }}>
                <View style={{ width: 34, height: 34, borderRadius: 8, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground }}>
                  <Text style={{ ...type.bodyStrong, color: colors.secondaryLabel }}>{person.name.trim().slice(0, 1).toUpperCase()}</Text>
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ ...type.bodyStrong, color: colors.label }}>{person.name}</Text>
                  <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{person.id} · {spaces.slackAccountStatus(person.deactivated)}</Text>
                  {person.email ? <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{person.email}</Text> : null}
                  {match ? <Text style={{ ...type.caption, color: colors.label, marginTop: 4 }}>Email match · {match.name}</Text> : null}
                  <Pressable accessibilityRole="button" accessibilityLabel={`Rowboat profile for ${person.name}`} accessibilityState={{ expanded: open }} onPress={() => setChoosing(open ? null : person.id)}
                    style={({ pressed }) => ({ marginTop: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderCurve: 'continuous', backgroundColor: pressed ? colors.separator : colors.secondaryBackground })}>
                    <Text style={{ ...type.body, color: colors.label }}>{linked ? linked.displayName : 'Keep Slack profile'}</Text>
                    <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{open ? '▲' : '▼'}</Text>
                  </Pressable>
                  {open && <View style={{ marginTop: 4 }}>
                    {[{ id: '', label: 'Keep Slack profile' }, ...members.map(m => ({ id: m.id, label: m.id === match?.id ? `${m.displayName} · email match` : m.displayName }))].map(option =>
                      <Pressable key={option.id || 'keep'} accessibilityRole="button" onPress={() => choose(option.id)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 }}>
                        <Text style={{ width: 16, ...type.body, color: colors.accent }}>{(links[person.id] ?? '') === option.id ? '✓' : ''}</Text>
                        <Text style={{ ...type.body, color: colors.label, flex: 1 }}>{option.label}</Text>
                      </Pressable>)}
                  </View>}
                </View>
              </View>
            </View>;
          })}
        </View>
        {people.length > PAGE && <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <SmallButton label="Previous people" disabled={!personPage} onPress={() => setPersonPage(personPage - 1)} />
          <SmallButton label="Next people" disabled={(personPage + 1) * PAGE >= people.length} onPress={() => setPersonPage(personPage + 1)} />
        </View>}
      </View>}
      <PrimaryButton label={operation === 'start' ? 'Starting' : 'Start import'} busy={operation === 'start'} onPress={() => void start()} />
      <TextButton label="Back" disabled={busy} onPress={() => setStep(1)} />
    </>}

    {step === 3 && <>
      {(() => {
        const current = focusJob ? jobs.find(job => job.id === focusJob) : undefined;
        const card = (job: SlackImportJob) => <ImportJob key={job.id} job={job} busy={busy} onRetry={id => void retry(id)} onOpen={openSpace} />;
        if (!current) return jobs.map(card);
        const earlier = jobs.filter(job => job.id !== current.id);
        return <>
          {card(current)}
          {earlier.length > 0 && <Disclosure title={`Earlier imports (${earlier.length})`}>{earlier.map(card)}</Disclosure>}
        </>;
      })()}
      <PrimaryButton label="Finish import" onPress={() => router.back()} />
      <TextButton label="Import another export" onPress={() => { setStep(0); setFocusJob(null); }} />
    </>}
  </ScrollView>;
}

// The web's step bar: a number per step, a tick once passed, the current one filled.
function Steps({ step }: { step: number }) {
  const colors = useColors();
  return <View accessibilityLabel="Import steps" style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
    {STEPS.map((title, i) => {
      const current = i === step;
      return <View key={title} accessibilityState={{ selected: current }} style={{ alignItems: 'center', gap: 4, flex: 1 }}>
        <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: current ? colors.accent : colors.secondaryBackground, borderWidth: current ? 0 : 0.5, borderColor: colors.separator }}>
          <Text style={{ fontSize: 12, fontWeight: '600', color: current ? colors.onAccent : colors.secondaryLabel, fontVariant: ['tabular-nums'] }}>{i < step ? '✓' : i + 1}</Text>
        </View>
        <Text style={{ ...type.caption, fontWeight: current ? '600' : '400', color: current ? colors.label : colors.secondaryLabel }}>{title}</Text>
      </View>;
    })}
  </View>;
}

// 2026-12-06 (web): the card leads with what is happening now, keeps the channel list in view
// while it runs, and folds it away once the job is done.
function ImportJob({ job, busy, onRetry, onOpen }: { job: SlackImportJob; busy: boolean; onRetry: (id: string) => void; onOpen: (channel: SlackImportJob['channels'][number]) => void }) {
  const colors = useColors();
  const { status, count, detail, percent } = spaces.slackImportProgress(job);
  const active = job.status === 'queued' || job.status === 'running';
  const failed = job.status === 'failed';
  const imported = job.channels.filter(c => c.status === 'imported').length;
  const title = spaces.slackImportJobTitle(job);
  const tone = (t: ReturnType<typeof spaces.slackImportChannelState>['tone']) =>
    ({ done: colors.success, active: colors.label, error: colors.destructive, muted: colors.tertiaryLabel })[t];
  return <View style={{ borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>
    <View style={{ gap: 12, padding: 16 }}>
      <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
        <View style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: failed ? wash(colors.destructive) : active ? colors.secondaryBackground : wash(colors.success) }}>
          {active ? <ActivityIndicator color={colors.label} size="small" /> : <Text style={{ ...type.bodyStrong, color: failed ? colors.destructive : colors.success }}>{failed ? '!' : '✓'}</Text>}
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ ...type.bodyStrong, color: colors.label }}>{status} <Text style={{ fontWeight: '400', color: colors.secondaryLabel }}>· {title.channels}</Text></Text>
          <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{[job.workspace, title.started, !active && imported > 0 ? `${imported.toLocaleString()} of ${countLabel(job.channels.length, 'channel')} imported` : ''].filter(Boolean).join(' · ')}</Text>
        </View>
        {active && <Text style={{ ...type.bodyStrong, color: colors.label, fontVariant: ['tabular-nums'] }}>{percent}%</Text>}
      </View>
      {active && <View accessible accessibilityRole="progressbar" accessibilityLabel={`Import progress for ${job.workspace}`} accessibilityValue={{ min: 0, max: 100, now: percent, text: [count, detail].filter(Boolean).join('. ') }} style={{ height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.secondaryBackground }}>
        <View style={{ width: `${percent}%`, height: '100%', backgroundColor: colors.accent }} />
      </View>}
      <Text accessibilityLiveRegion="polite" style={{ ...type.caption, color: colors.secondaryLabel, fontVariant: ['tabular-nums'] }}>
        {detail ? <>Now importing <Text style={{ fontWeight: '600', color: colors.label }}>{detail}</Text></> : count}
      </Text>
      {job.error ? <View style={{ padding: 12, borderRadius: 12, borderCurve: 'continuous', backgroundColor: wash(colors.destructive) }}><Text accessibilityRole="alert" style={{ ...type.caption, color: colors.destructive }}>{job.error}</Text></View> : null}
      {failed && <SmallButton label="Retry remaining channels" disabled={busy} onPress={() => onRetry(job.id)} />}
    </View>
    <Disclosure title="Channels" initiallyOpen={active} key={String(active)} inset>
      {job.channels.map((c, i) => {
        const state = spaces.slackImportChannelState(job, c);
        return <View key={c.id}>
          {i > 0 && <View style={{ height: 0.5, marginLeft: 16, backgroundColor: colors.separator }} />}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, minHeight: 44 }}>
            <Text numberOfLines={1} style={{ ...type.body, color: colors.label, flex: 1 }}>#{c.name}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: state.tone === 'muted' ? 'transparent' : wash(tone(state.tone)) }}>
              {state.tone === 'active' && <ActivityIndicator size="small" color={colors.label} style={{ transform: [{ scale: 0.6 }], width: 12, height: 12 }} />}
              <Text style={{ ...type.caption, color: tone(state.tone) }}>{state.tone === 'done' ? '✓ ' : ''}{state.label}</Text>
            </View>
            {c.status !== 'pending' && <Pressable accessibilityRole="link" accessibilityLabel={`Open space for #${c.name}`} onPress={() => onOpen(c)} hitSlop={8}>
              <Text style={{ ...type.caption, fontWeight: '600', color: colors.accent }}>Open</Text>
            </Pressable>}
          </View>
        </View>;
      })}
    </Disclosure>
    {job.warnings?.length > 0 && <View style={{ borderTopWidth: 0.5, borderTopColor: colors.separator, paddingHorizontal: 16, paddingVertical: 10 }}><ImportNotes warnings={job.warnings} /></View>}
  </View>;
}

// What won't come across, as one calm note with counts (web, 2026-12-06): every real export has some.
function ImportNotes({ warnings }: { warnings: SlackImportPreview['warnings'] }) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const notes = spaces.slackImportNotes(warnings);
  if (!notes.length) return null;
  return <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ gap: 4, paddingHorizontal: 4 }}>
    <Text style={{ ...type.caption, color: colors.secondaryLabel, lineHeight: 18 }}>{open ? '▾' : '▸'} A few things won’t come across, which is normal for Slack exports. Nothing to fix.</Text>
    {open && notes.map(n => <Text key={n.label} style={{ ...type.caption, color: colors.secondaryLabel, paddingLeft: 14 }}>{n.count.toLocaleString()} {n.label}</Text>)}
  </Pressable>;
}

// The web's guide (slack-import-guide.tsx), in the phone's words: the ZIP is chosen, not dropped.
function SlackImportGuide() {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const p = { ...type.caption, color: colors.label, lineHeight: 19 };
  const muted = { ...p, color: colors.secondaryLabel };
  const heading = { ...type.bodyStrong, color: colors.label, marginTop: 6 };
  const list = (items: string[], numbered = true) => items.map((item, i) => <Text key={i} style={p}>{numbered ? `${i + 1}. ` : '• '}{item}</Text>);
  return <View style={{ borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', padding: 16, backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}>
      <Text style={{ ...type.bodyStrong, color: colors.label, flex: 1 }}>Slack import guide</Text>
      <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{open ? '▲' : '▼'}</Text>
    </Pressable>
    {open && <View style={{ gap: 6, paddingHorizontal: 16, paddingBottom: 16, borderTopWidth: 0.5, borderTopColor: colors.separator, paddingTop: 10 }}>
      <Text style={heading}>1. Download your Slack export</Text>
      <Text style={p}>You need permission to export the Slack workspace. If the export option is missing, ask your workspace owner.</Text>
      {list([
        'On Slack desktop, open Admin → Workspace settings → Security → Import & export data.',
        'Open the Export tab, choose a date range, and start the export. Choose JSON if Slack offers a format choice.',
        'Wait for Slack’s email, return to the export page, and download the ZIP. Keep it zipped.',
      ])}
      <Text style={muted}>Public-channel exports are available on all Slack plans. Private-channel exports depend on your plan and approved export permissions. Only history included in your export can be imported.</Text>
      <Pressable accessibilityRole="link" onPress={() => void openBrowserAsync(SLACK_EXPORT_HELP)}><Text style={{ ...p, textDecorationLine: 'underline' }}>Slack’s export instructions ↗</Text></Pressable>
      <Text style={heading}>2. Review and import in Rowboat</Text>
      {list([
        'Choose the ZIP to preview it.',
        'Select Choose channels. Enter your Slack workspace domain and select the channels you want. Each selected channel becomes its own space.',
        'Select Next: People, then choose Keep Slack profiles or Link Rowboat profiles. Choose the Rowboat member for each link you approve, then select Start import. You can leave this screen while it runs.',
        'Return to Recent imports to check progress, open imported spaces, or retry unfinished channels after a failure.',
      ])}
      <Text style={heading}>What comes across?</Text>
      {list(['Public and private channel message history', 'Threads, timestamps, and original sender names', 'Basic formatting and readable mentions', 'Historical reactions and file links', 'Archived-channel state and exported edit/deletion markers'], false)}
      <Text style={heading}>Not included</Text>
      {list(['Downloaded attachments: links may still require Slack access', 'Direct messages, group DMs, and canvases', 'New Rowboat accounts and Slack roles', 'Slack apps, workflows, or custom emoji images'], false)}
      <Text style={heading}>Importing more history later</Text>
      <Text style={p}>Upload another export using the same workspace domain. Previously imported channels are skipped by default. Choose “Append new messages” to add unseen messages to your previous destinations.</Text>
      <Text style={muted}>Up to 100 channels per import. ZIP files can be up to 100 MiB; the export must also stay within 100 MiB unpacked, 10 MiB per file, and 100,000 records.</Text>
    </View>}
  </View>;
}

function SlackSuggestionQueue({ client }: { client: ReturnType<typeof useOrgClient> }) {
  const colors = useColors();
  const [rows, setRows] = useState<spaces.SlackSuggestion[]>([]);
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
  const renderRow = (row: spaces.SlackSuggestion, i: number) => <View key={JSON.stringify([row.workspace, row.userId, row.destinations.map(d => d.spaceId)])}>
    {i > 0 && <View style={{ height: 0.5, marginLeft: 16, backgroundColor: colors.separator }} />}
    <View style={{ gap: 3, padding: 14 }}>
      <Text style={{ ...type.bodyStrong, color: colors.label }}>{row.name} <Text style={{ fontWeight: '400', color: colors.secondaryLabel }}>· {spaces.slackAccountStatus(row.deactivated)}</Text></Text>
      <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{row.workspace} · {row.userId}</Text>
      <Text style={{ ...type.caption, color: colors.label }}>{row.email} → {row.memberName}</Text>
      {row.destinations.map(d => <Text key={d.spaceId} style={{ ...type.caption, color: colors.secondaryLabel }}>
        #{d.spaceName} · {d.onRoster ? 'Links history and adds membership' : 'Links history only'}{d.archived ? ' · Unarchive to approve' : ''}
      </Text>)}
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
        {row.dismissed ? <SmallButton label="Reopen" disabled={busy} onPress={() => void review(row, 'reopen')} /> : <>
          <SmallButton label="Approve" filled disabled={busy || row.destinations.some(d => d.archived)} onPress={() => void review(row, 'approve')} />
          <SmallButton label="Dismiss" disabled={busy} onPress={() => void review(row, 'dismiss')} />
        </>}
      </View>
    </View>
  </View>;
  const pending = rows.filter(row => !row.dismissed);
  const dismissed = rows.filter(row => row.dismissed);
  return <View style={{ gap: 6 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 }}>
      <Text style={{ ...type.section, color: colors.secondaryLabel }}>Suggested profile links</Text>
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => { setError(''); setRevision(n => n + 1); }} hitSlop={8}>
        <Text style={{ ...type.caption, fontWeight: '600', color: colors.accent }}>Refresh</Text>
      </Pressable>
    </View>
    {!!error && <Text accessibilityRole="alert" style={{ ...type.caption, color: colors.destructive, paddingHorizontal: 16 }}>{error}</Text>}
    {pending.length
      ? <View style={{ borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>{pending.map(renderRow)}</View>
      : <Text style={{ ...type.caption, color: colors.secondaryLabel, paddingHorizontal: 16 }}>No pending email matches.</Text>}
    {dismissed.length > 0 && <Disclosure title={`Dismissed (${dismissed.length})`} plain>
      <View style={{ borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>{dismissed.map(renderRow)}</View>
    </Disclosure>}
  </View>;
}

// --- small parts --------------------------------------------------------------------------

/** A colour at a tenth, for tinted fills (a badge, an error box). */
function wash(hex: string) {
  return hex.startsWith('#') && hex.length === 7 ? `${hex}1f` : hex;
}

function Card({ colors, tint, children }: { colors: Colors; tint?: string; children: ReactNode }) {
  return <View style={{ gap: 4, padding: 14, borderRadius: 16, borderCurve: 'continuous', backgroundColor: tint ? wash(tint) : colors.card }}>{children}</View>;
}

function Check({ on, colors }: { on: boolean; colors: Colors }) {
  return <View style={{ width: 22, height: 22, borderRadius: 6, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', borderWidth: on ? 0 : 1.5, borderColor: colors.tertiaryLabel, backgroundColor: on ? colors.accent : 'transparent' }}>
    {on && <Text style={{ fontSize: 13, fontWeight: '700', color: colors.onAccent }}>✓</Text>}
  </View>;
}

function Radio({ on, colors }: { on: boolean; colors: Colors }) {
  return <View style={{ width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', borderWidth: on ? 6.5 : 1.5, borderColor: on ? colors.accent : colors.tertiaryLabel }} />;
}

/** A compact button inside a card: outlined, or filled for the one to press. */
function SmallButton({ label, onPress, disabled, filled, center }: { label: string; onPress: () => void; disabled?: boolean; filled?: boolean; center?: boolean }) {
  const colors = useColors();
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: filled ? 0 : 1, borderColor: colors.separator,
      backgroundColor: filled ? colors.accent : colors.card, opacity: disabled || pressed ? 0.5 : 1, alignSelf: center ? 'center' : 'flex-start' })}>
    <Text style={{ ...type.caption, fontWeight: '600', color: filled ? colors.onAccent : colors.label }}>{label}</Text>
  </Pressable>;
}

/** The quiet second action under a PrimaryButton (Back, Recent imports). */
function TextButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const colors = useColors();
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.5 : 1 }}>
    <Text style={{ ...type.body, color: colors.accent }}>{label}</Text>
  </Pressable>;
}

/** A row that folds what follows it: the channel list on a job, earlier imports, dismissed suggestions. */
function Disclosure({ title, initiallyOpen = false, inset, plain, children }: { title: string; initiallyOpen?: boolean; inset?: boolean; plain?: boolean; children: ReactNode }) {
  const colors = useColors();
  const [open, setOpen] = useState(initiallyOpen);
  return <View style={inset ? { borderTopWidth: 0.5, borderTopColor: colors.separator } : { gap: 10 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: inset || plain ? 16 : 4 }}>
      <Text style={{ ...type.caption, fontWeight: '600', color: colors.secondaryLabel }}>{open ? '▾' : '▸'} {title}</Text>
    </Pressable>
    {open && <View style={{ gap: 10, paddingBottom: inset ? 6 : 0 }}>{children}</View>}
  </View>;
}
