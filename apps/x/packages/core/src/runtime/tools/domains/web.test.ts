import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

// Files the mocked fs.readFile can see, keyed by absolute path.
const files = vi.hoisted(() => ({} as Record<string, string>));

vi.mock('fs/promises', () => ({
    readFile: async (p: string) => {
        if (p in files) return files[p];
        throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
    },
}));
vi.mock('../../../config/config.js', () => ({ WorkDir: '/work' }));
vi.mock('../../../config/env.js', () => ({ API_URL: 'https://api.test' }));
vi.mock('../../../account/account.js', () => ({ isSignedIn: vi.fn() }));
vi.mock('../../../auth/tokens.js', () => ({ getAccessToken: vi.fn(async () => 'rowboat-token') }));

import { isSignedIn } from '../../../account/account.js';
import { webSearchTools } from './web.js';

type WebSearchTool = {
    isAvailable: () => Promise<boolean>;
    execute: (input: { query: string; numResults?: number; category?: string }) => Promise<Record<string, unknown>>;
};
const tool = webSearchTools['web-search'] as unknown as WebSearchTool;

const EXA_CONFIG = '/work/config/exa-search.json';
const KEENABLE_CONFIG = '/work/config/keenable-search.json';

let fetchMock: Mock;

function okJson(body: unknown): Response {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

function calledUrl(): string {
    return fetchMock.mock.calls[0][0] as string;
}

function calledInit(): RequestInit {
    return fetchMock.mock.calls[0][1] as RequestInit;
}

beforeEach(() => {
    for (const key of Object.keys(files)) delete files[key];
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(isSignedIn).mockResolvedValue(false);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('web-search Keenable opt-in (issue #1414)', () => {
    it('is available without any key once Keenable is enabled', async () => {
        files[KEENABLE_CONFIG] = JSON.stringify({ enabled: true });

        expect(await tool.isAvailable()).toBe(true);
    });

    it('is not available when nothing is configured and the user is signed out', async () => {
        expect(await tool.isAvailable()).toBe(false);
    });

    it('calls the keyless /public endpoint with the app title header and no API key', async () => {
        files[KEENABLE_CONFIG] = JSON.stringify({ enabled: true });
        fetchMock.mockResolvedValue(okJson({ query: 'rust', results: [] }));

        await tool.execute({ query: 'rust async', numResults: 5 });

        expect(calledUrl()).toBe('https://api.keenable.ai/v1/search/public');
        const headers = calledInit().headers as Record<string, string>;
        expect(headers['X-Keenable-Title']).toBe('rowboat');
        expect(headers['X-API-Key']).toBeUndefined();
        expect(JSON.parse(calledInit().body as string)).toEqual({
            query: 'rust async',
            max_results: 5,
            snippet_max_length: 1000,
        });
    });

    it('calls the keyed /v1/search endpoint with X-API-Key when apiKey is set', async () => {
        files[KEENABLE_CONFIG] = JSON.stringify({ enabled: true, apiKey: 'keen_test' });
        fetchMock.mockResolvedValue(okJson({ results: [] }));

        await tool.execute({ query: 'rust' });

        expect(calledUrl()).toBe('https://api.keenable.ai/v1/search');
        const headers = calledInit().headers as Record<string, string>;
        expect(headers['X-API-Key']).toBe('keen_test');
        expect(headers['X-Keenable-Title']).toBeUndefined();
    });

    it('maps Keenable results onto the existing result shape, using snippet for the text', async () => {
        files[KEENABLE_CONFIG] = JSON.stringify({ enabled: true });
        fetchMock.mockResolvedValue(okJson({
            query: 'rust',
            mode: 'pro',
            results: [{
                title: 'Async Rust',
                url: 'https://example.com/async',
                description: '',
                snippet: 'Futures are lazy in Rust.',
                published_at: '2026-10-30T00:00:00Z',
                acquired_at: '2026-11-03T08:57:22Z',
            }],
        }));

        const result = await tool.execute({ query: 'rust' });

        expect(result).toEqual({
            success: true,
            query: 'rust',
            results: [{
                title: 'Async Rust',
                url: 'https://example.com/async',
                publishedDate: '2026-10-30T00:00:00Z',
                author: '',
                highlights: ['Futures are lazy in Rust.'],
                text: 'Futures are lazy in Rust.',
            }],
            count: 1,
        });
    });

    it('returns success:false with the status when Keenable responds with an error', async () => {
        files[KEENABLE_CONFIG] = JSON.stringify({ enabled: true, apiKey: 'keen_test' });
        fetchMock.mockResolvedValue(new Response('insufficient credits', { status: 402 }));

        const result = await tool.execute({ query: 'rust' });

        expect(result.success).toBe(false);
        expect(String(result.error)).toContain('Keenable Search API error (402)');
    });

    it('takes precedence over the signed-in proxy when explicitly opted in', async () => {
        vi.mocked(isSignedIn).mockResolvedValue(true);
        files[KEENABLE_CONFIG] = JSON.stringify({ enabled: true });
        fetchMock.mockResolvedValue(okJson({ results: [] }));

        await tool.execute({ query: 'rust' });

        expect(calledUrl()).toBe('https://api.keenable.ai/v1/search/public');
    });

    it('ignores a Keenable file that is disabled and falls back to Exa', async () => {
        files[KEENABLE_CONFIG] = JSON.stringify({ enabled: false, apiKey: 'keen_test' });
        files[EXA_CONFIG] = JSON.stringify({ apiKey: 'exa_test' });
        fetchMock.mockResolvedValue(okJson({ results: [] }));

        await tool.execute({ query: 'rust' });

        expect(calledUrl()).toBe('https://api.exa.ai/search');
    });

    it('ignores a malformed Keenable file and falls back to Exa', async () => {
        files[KEENABLE_CONFIG] = '{ not json';
        files[EXA_CONFIG] = JSON.stringify({ apiKey: 'exa_test' });
        fetchMock.mockResolvedValue(okJson({ results: [] }));

        await tool.execute({ query: 'rust' });

        expect(calledUrl()).toBe('https://api.exa.ai/search');
    });
});

describe('web-search default routing is unchanged for users who do not opt in', () => {
    it('uses the Rowboat proxy when signed in and no Keenable file exists', async () => {
        vi.mocked(isSignedIn).mockResolvedValue(true);
        fetchMock.mockResolvedValue(okJson({ results: [] }));

        await tool.execute({ query: 'rust' });

        expect(calledUrl()).toBe('https://api.test/v1/search/exa');
    });

    it('uses Exa with the key on disk when signed out and no Keenable file exists', async () => {
        files[EXA_CONFIG] = JSON.stringify({ apiKey: 'exa_test' });
        fetchMock.mockResolvedValue(okJson({ results: [] }));

        await tool.execute({ query: 'rust' });

        expect(calledUrl()).toBe('https://api.exa.ai/search');
        const headers = calledInit().headers as Record<string, string>;
        expect(headers['x-api-key']).toBe('exa_test');
    });

    it('stays unavailable when signed out with no Exa key and no Keenable file', async () => {
        files[EXA_CONFIG] = JSON.stringify({ apiKey: '' });

        expect(await tool.isAvailable()).toBe(false);
    });
});
