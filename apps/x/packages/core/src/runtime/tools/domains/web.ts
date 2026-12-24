// Builtin tools: web domain. Entries moved VERBATIM from the historical
// monolith — the merge order in ../builtin-tools.ts preserves the original
// catalog key order (provider-payload bytes; see the key-order test there).

import { z } from "zod";
import * as path from "path";
import * as fs from "fs/promises";
import { WorkDir } from "../../../config/config.js";
import { isSignedIn } from "../../../account/account.js";
import { getAccessToken } from "../../../auth/tokens.js";
import { API_URL } from "../../../config/env.js";
import { BuiltinToolsSchema } from "../types.js";

// Opt-in Keenable backend (issue #1414, 2026-11-25). It runs only when
// config/keenable-search.json says { "enabled": true }, so the Exa default and
// the signed-in proxy behave as before for everyone else. Without an apiKey it
// uses the keyless /public endpoint, which logs each query with the caller's IP,
// so it is never chosen by default.
type KeenableConfig = { apiKey?: string };

async function readKeenableConfig(): Promise<KeenableConfig | null> {
    try {
        const raw = await fs.readFile(path.join(WorkDir, 'config', 'keenable-search.json'), 'utf8');
        const config = JSON.parse(raw);
        if (config?.enabled !== true) return null;
        return { apiKey: typeof config.apiKey === 'string' && config.apiKey ? config.apiKey : undefined };
    } catch {
        return null;
    }
}

async function searchKeenable(query: string, maxResults: number, apiKey?: string) {
    // Keenable's `description` field is deprecated and always empty, so page text
    // comes from `snippet`. snippet_max_length 1000 matches the Exa path's
    // 1000-character text cap. `category` has no Keenable equivalent and is dropped.
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    let url: string;
    if (apiKey) {
        url = 'https://api.keenable.ai/v1/search';
        headers['X-API-Key'] = apiKey;
    } else {
        url = 'https://api.keenable.ai/v1/search/public';
        headers['X-Keenable-Title'] = 'rowboat';
    }

    const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ query, max_results: maxResults, snippet_max_length: 1000 }),
    });

    if (!response.ok) {
        const text = await response.text();
        return {
            success: false,
            error: `Keenable Search API error (${response.status}): ${text}`,
        };
    }

    const data = await response.json() as {
        results?: Array<{ title?: string; url?: string; snippet?: string; published_at?: string }>;
    };

    const results = (data.results || []).map((r) => ({
        title: r.title || '',
        url: r.url || '',
        publishedDate: r.published_at || '',
        author: '',
        highlights: r.snippet ? [r.snippet] : [],
        text: r.snippet || '',
    }));

    return { success: true, query, results, count: results.length };
}

export const webSearchTools: z.infer<typeof BuiltinToolsSchema> = {
    'web-search': {
        permission: "none",
        description: 'Search the web for articles, blog posts, papers, companies, people, news, or explore a topic in depth. Returns rich results with full text, highlights, and metadata.',
        inputSchema: z.object({
            query: z.string().describe('The search query'),
            numResults: z.number().optional().describe('Number of results to return (default: 5, max: 20)'),
            category: z.enum(['general', 'company', 'research paper', 'news', 'tweet', 'personal site', 'financial report', 'people']).optional().describe('Search category. Defaults to "general" which searches the entire web. Only use a specific category when the query is clearly about that type (e.g. "research paper" for academic papers, "company" for company info). For everyday queries like weather, restaurants, prices, how-to, etc., use "general" or omit entirely.'),
        }),
        isAvailable: async () => {
            if (await readKeenableConfig()) return true;
            if (await isSignedIn()) return true;
            try {
                const exaConfigPath = path.join(WorkDir, 'config', 'exa-search.json');
                const raw = await fs.readFile(exaConfigPath, 'utf8');
                const config = JSON.parse(raw);
                return !!config.apiKey;
            } catch {
                return false;
            }
        },
        execute: async ({ query, numResults, category }: { query: string; numResults?: number; category?: string }) => {
            try {
                const resultCount = Math.min(Math.max(numResults || 5, 1), 20);

                // Checked before the signed-in proxy on purpose (issue #1414,
                // 2026-11-25): an explicit local opt-in beats the default route.
                const keenable = await readKeenableConfig();
                if (keenable) {
                    return await searchKeenable(query, resultCount, keenable.apiKey);
                }

                const reqBody: Record<string, unknown> = {
                    query,
                    numResults: resultCount,
                    type: 'auto',
                    contents: {
                        text: { maxCharacters: 1000 },
                        highlights: true,
                    },
                };
                if (category && category !== 'general') {
                    reqBody.category = category;
                }

                let response: Response;

                if (await isSignedIn()) {
                    // Use proxy
                    const accessToken = await getAccessToken();
                    response = await fetch(`${API_URL}/v1/search/exa`, {
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${accessToken}`,
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify(reqBody),
                    });
                } else {
                    // Read API key from config
                    const exaConfigPath = path.join(WorkDir, 'config', 'exa-search.json');

                    let apiKey: string;
                    try {
                        const raw = await fs.readFile(exaConfigPath, 'utf8');
                        const config = JSON.parse(raw);
                        apiKey = config.apiKey;
                    } catch {
                        return {
                            success: false,
                            error: `Exa Search API key not configured. Create ${exaConfigPath} with { "apiKey": "<your-key>" }`,
                        };
                    }

                    if (!apiKey) {
                        return {
                            success: false,
                            error: `Exa Search API key is empty. Set "apiKey" in ${exaConfigPath}`,
                        };
                    }

                    response = await fetch('https://api.exa.ai/search', {
                        method: 'POST',
                        headers: {
                            'x-api-key': apiKey,
                            'Content-Type': 'application/json',
                        },
                        body: JSON.stringify(reqBody),
                    });
                }

                if (!response.ok) {
                    const text = await response.text();
                    return {
                        success: false,
                        error: `Exa Search API error (${response.status}): ${text}`,
                    };
                }

                const data = await response.json() as {
                    results?: Array<{
                        title?: string;
                        url?: string;
                        publishedDate?: string;
                        author?: string;
                        highlights?: string[];
                        text?: string;
                    }>;
                };

                const results = (data.results || []).map((r) => ({
                    title: r.title || '',
                    url: r.url || '',
                    publishedDate: r.publishedDate || '',
                    author: r.author || '',
                    highlights: r.highlights || [],
                    text: r.text || '',
                }));

                return {
                    success: true,
                    query,
                    results,
                    count: results.length,
                };
            } catch (error) {
                return {
                    success: false,
                    error: error instanceof Error ? error.message : 'Unknown error',
                };
            }
        },
    },
};

export const fetchUrlTools: z.infer<typeof BuiltinToolsSchema> = {
    'fetch-url': {
        permission: "none",
        description: "Fetch an HTTP(S) URL and return the response body as text. Use this to pull data from web APIs or pages (e.g. a JSON endpoint) — especially in background tasks, which have no shell. GET by default; supports POST with a body. Returns { ok, status, statusText, body } (body truncated if very large). For JSON, parse the returned body.",
        inputSchema: z.object({
            url: z.string().describe('The http(s) URL to fetch.'),
            method: z.enum(['GET', 'POST']).optional().describe('HTTP method (default GET).'),
            headers: z.record(z.string(), z.string()).optional().describe('Optional request headers.'),
            body: z.string().optional().describe('Request body (for POST).'),
        }),
        execute: async ({ url, method, headers, body }: { url: string; method?: string; headers?: Record<string, string>; body?: string }) => {
            try {
                const parsed = new URL(url);
                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                    return { ok: false, status: 0, error: 'Only http(s) URLs are allowed.' };
                }
                const m = (method || 'GET').toUpperCase();
                const res = await fetch(url, { method: m, headers, body: m === 'GET' || m === 'HEAD' ? undefined : body });
                let text = await res.text();
                const MAX = 200_000;
                const truncated = text.length > MAX;
                if (truncated) text = text.slice(0, MAX);
                return { ok: res.ok, status: res.status, statusText: res.statusText, body: text, truncated };
            } catch (e) {
                return { ok: false, status: 0, error: e instanceof Error ? e.message : String(e) };
            }
        },
    },
};
