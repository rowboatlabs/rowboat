import { describe, expect, it } from 'vitest';
import { messageLinkExcerpt, messageLinkLabel, messageLinkPlace, messageLinks, mentionToken } from './spaces.js';

const SPACE = '01M0HWBJR0KSG04PWM4411N29X';
const MSG = '01M9HT1NBNZ8CNN8NFZ7NXV8HB';
const MSG2 = '01M9HT5WPSAQVB92WX7EAZT436';
const link = (id: string) => `https://acme.rowboat.space/s/${SPACE}/m/${id}`;

describe('messageLinks', () => {
  it('finds bare and labelled message links once each, in order', () => {
    expect(messageLinks(`see ${link(MSG)}. and [this](${link(MSG2)}) and ${link(MSG)}`)).toEqual([
      { url: link(MSG), orgAddress: 'acme.rowboat.space', spaceId: SPACE, messageId: MSG },
      { url: link(MSG2), orgAddress: 'acme.rowboat.space', spaceId: SPACE, messageId: MSG2 },
    ]);
  });

  it('skips code, other org links and web links, and caps the count', () => {
    expect(messageLinks(`\`${link(MSG)}\`\n\`\`\`\n${link(MSG2)}\n\`\`\`\nhttps://example.com https://acme.rowboat.space/s/${SPACE}`)).toEqual([]);
    const ids = ['01M9HT1NBNZ8CNN8NFZ7NXV8H1', '01M9HT1NBNZ8CNN8NFZ7NXV8H2', '01M9HT1NBNZ8CNN8NFZ7NXV8H3', '01M9HT1NBNZ8CNN8NFZ7NXV8H4'];
    expect(messageLinks(ids.map(link).join(' ')).map((l) => l.messageId)).toEqual(ids.slice(0, 3));
  });
});

describe('messageLinkLabel / messageLinkPlace', () => {
  it('reads as Slack does', () => {
    expect(messageLinkLabel('Arjun', messageLinkPlace({ name: 'general', direct: false }))).toBe('Arjun in #general');
    expect(messageLinkLabel('Arjun', messageLinkPlace({ name: 'Arjun', direct: true }))).toBe('Arjun in a direct message');
    expect(messageLinkLabel('Arjun', messageLinkPlace(null))).toBe('Message from Arjun');
  });
});

describe('messageLinkExcerpt', () => {
  it('is the words: names for mentions, labels for links, no images or emphasis', () => {
    const body = `## Plan\n**Folks**, ${mentionToken({ kind: 'member', id: 'm1', label: 'old' })} read [the doc](https://x.com/d)\n![shot](https://x.com/a.png)`;
    expect(messageLinkExcerpt(body, new Map([['m1', 'Arjun']]))).toBe('Plan\nFolks, @Arjun read the doc');
  });
});
