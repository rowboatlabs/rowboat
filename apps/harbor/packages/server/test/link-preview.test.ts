import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readLinkPreview, readTweetOembed, tweetOembedUrl } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { fetchPublicPage, isPublicAddress, readPreview, type FetchedPage, type PageFetcher } from '../src/link-previews.js';
import { restClient, startTestHarbor } from './helpers.js';

// Link cards for the web app (api.ts linkPreview, 2026-12-09): Harbor fetches
// the page a member links, so the guard that keeps a typed URL off Harbor's
// own network is pinned here, beside how a page and a tweet become a card.

const TWEET_OEMBED = {
  author_name: 'jack',
  author_url: 'https://x.com/jack',
  html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">just setting up my twttr &amp; more</p>&mdash; jack (@jack) <a href="https://x.com/jack/status/20">March 21, 2006</a></blockquote>',
};

function fakeFetcher(pages: Record<string, FetchedPage>): PageFetcher & { asked: string[] } {
  const asked: string[] = [];
  const fetcher = async (url: string) => {
    asked.push(url);
    return pages[url] ?? null;
  };
  return Object.assign(fetcher, { asked });
}

describe('a page becomes a card', () => {
  it('reads OpenGraph tags, resolving relative addresses where the fetch landed', () => {
    const html = '<head><meta content="Hello" property="og:title"><meta property="og:description" content="A &amp; B"><meta property="og:image" content="/i.png"><link rel="icon" href="/f.ico"></head>';
    expect(readLinkPreview(html, 'https://a.example/x', 'https://b.example/y')).toEqual({
      url: 'https://a.example/x',
      title: 'Hello',
      description: 'A & B',
      imageUrl: 'https://b.example/i.png',
      siteName: undefined,
      favicon: 'https://b.example/f.ico',
    });
    expect(readLinkPreview('<html><body>nothing</body></html>', 'https://a.example/')).toBeNull();
  });

  it('decodes an escaped entity once, so a page about entities keeps its text', () => {
    const html = '<head><meta property="og:title" content="Why &amp;lt;div&amp;gt; and &amp;quot;&amp;amp;&amp;quot;"><meta property="og:description" content="&#38;nbsp; is &amp;#160;"></head>';
    expect(readLinkPreview(html, 'https://a.example/')).toMatchObject({
      title: 'Why &lt;div&gt; and &quot;&amp;&quot;',
      description: '&nbsp; is &#160;',
    });
  });

  it('knows a link to a post on X, and reads its oEmbed answer', () => {
    expect(tweetOembedUrl('https://x.com/jack/status/20?s=46')).toBe(
      'https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=' + encodeURIComponent('https://x.com/jack/status/20'),
    );
    expect(tweetOembedUrl('https://twitter.com/jack/statuses/20')).not.toBeNull();
    expect(tweetOembedUrl('https://x.com/jack')).toBeNull();
    expect(tweetOembedUrl('https://notx.com/jack/status/20')).toBeNull();
    expect(readTweetOembed(TWEET_OEMBED, 'https://x.com/jack/status/20')).toMatchObject({
      title: 'jack (@jack) on X',
      description: 'just setting up my twttr & more',
      siteName: 'X',
    });
    expect(readTweetOembed({ nope: true }, 'https://x.com/jack/status/20')).toBeNull();
  });

  it("asks X's oEmbed only for a tweet whose page reads as nothing", async () => {
    const tweet = 'https://x.com/jack/status/20';
    const shell = fakeFetcher({
      [tweet]: { url: tweet, contentType: 'text/html', body: '<html><head></head></html>' },
      [tweetOembedUrl(tweet)!]: { url: 'https://publish.twitter.com/oembed', contentType: 'application/json', body: JSON.stringify(TWEET_OEMBED) },
    });
    expect(await readPreview(tweet, shell)).toMatchObject({ url: tweet, title: 'jack (@jack) on X' });
    expect(shell.asked).toHaveLength(2);

    const tagged = fakeFetcher({ [tweet]: { url: tweet, contentType: 'text/html', body: '<meta property="og:title" content="jack (@jack) on X">' } });
    expect(await readPreview(tweet, tagged)).toMatchObject({ title: 'jack (@jack) on X' });
    expect(tagged.asked).toEqual([tweet]);

    const pdf = fakeFetcher({ ['https://a.example/f.pdf']: { url: 'https://a.example/f.pdf', contentType: 'application/pdf', body: '<meta property="og:title" content="x">' } });
    expect(await readPreview('https://a.example/f.pdf', pdf)).toBeNull();
  });
});

describe("the fetch stays off Harbor's network", () => {
  it('judges addresses: loopback, private, link-local, CGNAT and mapped forms are refused', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ['1.1.1.1', '104.244.42.1', '2606:4700::1111', '::ffff:8.8.8.8']) expect(isPublicAddress(ip), ip).toBe(true);
    expect(isPublicAddress('not-an-ip')).toBe(false);
  });

  it('refuses http, other ports, credentials, literal private hosts, and names that resolve inward', async () => {
    for (const url of ['http://example.com/', 'https://example.com:8443/', 'https://u:p@example.com/', 'https://127.0.0.1/', 'https://[::1]/', 'https://169.254.169.254/latest/meta-data/']) {
      expect(await fetchPublicPage(url, 'text/html', 1024), url).toBeNull();
    }
    await expect(fetchPublicPage('https://localhost/', 'text/html', 1024)).rejects.toThrow(/refused address/);
  });
});

describe('the route', () => {
  let harbor: RunningHarbor;
  beforeAll(async () => {
    harbor = await startTestHarbor({ seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }] });
  });
  afterAll(async () => {
    await harbor.close();
  });

  it('answers a member with a null card for what it will not fetch, and refuses the anonymous', async () => {
    const ramnique = restClient(harbor, 'dev-ramnique');
    for (const url of ['https://localhost/', 'https://127.0.0.1/', 'http://example.com/', 'not a url']) {
      const res = await ramnique.get(`/v1/link-preview?url=${encodeURIComponent(url)}`);
      expect(res.status, url).toBe(200);
      expect(res.body).toEqual({ preview: null });
    }
    expect((await fetch(`${harbor.url}/v1/link-preview?url=${encodeURIComponent('https://example.com/')}`)).status).toBe(401);
  });
});
