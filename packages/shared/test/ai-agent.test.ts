import { describe, expect, test } from 'bun:test';
import { aiAgentForecastQuery, aiAgentPlan, aiAgentPrompt, aiAgentSettings } from '../src';

describe('AI agent contracts', () => {
  test('accepts a provider API root without credentials, query or fragment', () => {
    expect(aiAgentSettings.parse({ baseUrl: ' https://example.com/compat/v1/ ', model: 'model', dailyTokenLimit: 0 }).baseUrl)
      .toBe('https://example.com/compat/v1');
    for (const baseUrl of ['http://example.com', 'https://u:p@example.com', 'https://example.com/v1?a=b', 'https://example.com/v1#hash']) {
      expect(aiAgentSettings.safeParse({ baseUrl, model: 'model', dailyTokenLimit: null }).success).toBe(false);
    }
  });

  test('validates prompt length and bounds the forecast horizon, lookback and page size', () => {
    expect(aiAgentPrompt.parse({ content: ' check stock ' }).content).toBe('check stock');
    expect(aiAgentPrompt.safeParse({ content: ' ' }).success).toBe(false);
    expect(aiAgentForecastQuery.parse({ days: '14' })).toEqual({ days: 14, historyDays: 30, limit: 30, offset: 0 });
    expect(aiAgentForecastQuery.safeParse({ days: 0 }).success).toBe(false);
    expect(aiAgentForecastQuery.safeParse({ days: 7, historyDays: 361 }).success).toBe(false);
  });

  test('accepts structured plans without arbitrary methods or paths', () => {
    const change = { action: 'create_task' as const, recordId: null, fields: { title: 'Test' } };
    expect(aiAgentPlan.parse([change])).toEqual([change]);
    expect(aiAgentPlan.safeParse([]).success).toBe(false);
    expect(aiAgentPlan.safeParse([{ ...change, action: 'delete_task' }]).success).toBe(false);
    expect(aiAgentPlan.safeParse([{ ...change, path: '/secrets' }]).success).toBe(false);
  });
});
