/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  emptyFilters,
  matchesFilters,
  matchesSearch,
  ruleStatusKey,
} from '../monitors_table_filters';
import { splitStatusFilterKey } from '../../shared_constants';
import type { UnifiedRuleSummary } from '../../../../../common/types/alerting';

function rule(over: Partial<UnifiedRuleSummary> = {}): UnifiedRuleSummary {
  return {
    id: 'rule-id-1',
    datasourceId: 'ds-1',
    datasourceType: 'opensearch',
    name: 'My Monitor',
    enabled: true,
    severity: 'medium',
    query: '',
    condition: '',
    labels: {},
    annotations: {},
    monitorType: 'ppl',
    status: 'active',
    healthStatus: 'healthy',
    createdBy: 'system',
    createdAt: '',
    lastModified: '',
    ...over,
  } as unknown as UnifiedRuleSummary;
}

describe('matchesSearch', () => {
  it('matches by free-text against the rule name', () => {
    expect(matchesSearch(rule({ name: 'My Monitor' }), 'monitor')).toBe(true);
    expect(matchesSearch(rule({ name: 'My Monitor' }), 'other')).toBe(false);
  });

  it('matches `label:value` against rule.labels', () => {
    expect(matchesSearch(rule({ labels: { team: 'infra' } }), 'team:infra')).toBe(true);
    expect(matchesSearch(rule({ labels: { team: 'infra' } }), 'team:platform')).toBe(false);
  });

  it('matches `monitor_id:<id>` against `rule.id` (BUG-14 deep-link)', () => {
    // Alerts only carry `monitor_id` in labels; the rule itself doesn't
    // have a `monitor_id` label — its stable handle is `rule.id`.
    expect(
      matchesSearch(rule({ id: '197fa54B-r6EicsgSghN' }), 'monitor_id:197fa54B-r6EicsgSghN')
    ).toBe(true);
    expect(matchesSearch(rule({ id: '197fa54B-r6EicsgSghN' }), 'monitor_id:other-id')).toBe(false);
  });

  it('label:value still wins when the value also appears in another field', () => {
    // Without a label match, `monitor_id:foo` must NOT fall back to
    // matching `foo` against name/labels via the legacy free-text path.
    expect(matchesSearch(rule({ id: 'rule-id-1', name: 'foo monitor' }), 'monitor_id:foo')).toBe(
      false
    );
  });
});

describe('Status filter keys', () => {
  it('keys a rule by data source type and status', () => {
    expect(ruleStatusKey(rule({ datasourceType: 'cloudwatch', status: 'active' }))).toBe(
      'cloudwatch:active'
    );
    expect(splitStatusFilterKey('prometheus:muted')).toEqual({
      datasourceType: 'prometheus',
      status: 'muted',
    });
    expect(splitStatusFilterKey('active')).toEqual({ datasourceType: '', status: 'active' });
  });

  it('matches only the selected source, not the same status of another source', () => {
    const filters = { ...emptyFilters(), status: ['cloudwatch:active'] };
    expect(matchesFilters(rule({ datasourceType: 'cloudwatch', status: 'active' }), filters)).toBe(
      true
    );
    expect(matchesFilters(rule({ datasourceType: 'opensearch', status: 'active' }), filters)).toBe(
      false
    );
    expect(matchesFilters(rule({ datasourceType: 'prometheus', status: 'active' }), filters)).toBe(
      false
    );
  });
  it('keys and matches a CloudWatch row by the state it shows at the window end', () => {
    // OK now, but in ALARM at the window end: the row reads "In alarm".
    const alarm = rule({ datasourceType: 'cloudwatch', status: 'ok' });
    const stateAt = () => ({ state: 'ALARM' as const });
    expect(ruleStatusKey(alarm, stateAt)).toBe('cloudwatch:active');
    const inAlarm = { ...emptyFilters(), status: ['cloudwatch:active'] };
    expect(matchesFilters(alarm, inAlarm, stateAt)).toBe(true);
    expect(matchesFilters(alarm, { ...emptyFilters(), status: ['cloudwatch:ok'] }, stateAt)).toBe(
      false
    );
    // With no state at the window end, the current status.
    expect(ruleStatusKey(alarm, () => ({}))).toBe('cloudwatch:ok');
    expect(ruleStatusKey(alarm)).toBe('cloudwatch:ok');
  });
});
