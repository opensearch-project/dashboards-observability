/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { EuiBadge, EuiScreenReaderOnly, EuiText, EuiToolTip } from '@elastic/eui';
import { i18n } from '@osd/i18n';
import type {
  Datasource,
  DatasourceType,
  UnifiedCloudWatchMeta,
} from '../../../common/types/alerting';
import {
  DATASOURCE_TYPE_ICONS,
  datasourceEntryLabel,
  datasourceTypeLabel,
} from './datasource_facet';
import { useCloudWatchIconType } from './cloudwatch_icon';

/** The account and region a row carries. */
export type DatasourceTagCloudWatch = Pick<UnifiedCloudWatchMeta, 'accountId' | 'region'>;

export interface DatasourceTagProps {
  /** The row's datasource, when it is still listed. */
  ds?: Datasource;
  /** The CloudWatch account and region of the row (a CloudWatch alarm or alert). */
  cloudWatch?: DatasourceTagCloudWatch;
  datasourceType: DatasourceType;
  /** The tag text when `ds` is unknown (defaults to the account id, else the type). */
  fallbackLabel?: string;
  'data-test-subj'?: string;
}

export interface DatasourceTagParts {
  /** The tag: the same text as the row's Data source filter entry. */
  label: string;
  /** The line under the tag: `Cross-account · <region>`, `<region>`, or none. */
  detail?: string;
  /** Hover text: `<Type> · account <id>`, or the type alone. */
  title: string;
}

/**
 * What the Data source tag shows: the data source once, as the filter
 * names it, with the region (and "Cross-account" for a connection scope) on a second line.
 */
export function datasourceTagParts({
  ds,
  cloudWatch,
  datasourceType,
  fallbackLabel,
}: Omit<DatasourceTagProps, 'data-test-subj'>): DatasourceTagParts {
  const type = ds?.type ?? datasourceType;
  const typeLabel = datasourceTypeLabel(type);
  const accountId = type === 'cloudwatch' ? (cloudWatch?.accountId ?? ds?.accountId) : undefined;
  const label = ds ? datasourceEntryLabel(ds) : (fallbackLabel ?? accountId ?? typeLabel);
  let detail: string | undefined;
  if (type === 'cloudwatch') {
    const region = cloudWatch?.region ?? ds?.region;
    // Same rule as the facet's "This account" / "Cross-account" headings.
    const cross = ds !== undefined && ds.cloudWatchScope !== undefined;
    if (!cross) {
      detail = region;
    } else if (region) {
      // One message with a {region} value, so translators can reorder it.
      detail = i18n.translate('observability.alerting.datasourceTag.crossAccountRegion', {
        defaultMessage: 'Cross-account · {region}',
        values: { region },
      });
    } else {
      detail = i18n.translate('observability.alerting.datasourceTag.crossAccount', {
        defaultMessage: 'Cross-account',
      });
    }
  } else if (type === 'prometheus') {
    detail = ds?.region || undefined;
  }
  const title = accountId
    ? i18n.translate('observability.alerting.datasourceTag.titleWithAccount', {
        defaultMessage: '{type} · account {accountId}',
        values: { type: typeLabel, accountId },
      })
    : typeLabel;
  return { label, detail: detail || undefined, title };
}

/**
 * The data source of a row, shown once: an outlined tag with the source type's icon and the
 * source's name, then a 12px subdued line with the region. Used by the Alerts and Rules tables
 * and the flyout headers. The type is in the icon and in screen-reader text, not only in the
 * hover tooltip, since the badge isn't focusable.
 */
export const DatasourceTag: React.FC<DatasourceTagProps> = ({
  'data-test-subj': dataTestSubj = 'datasourceTag',
  ...props
}) => {
  const { label, detail, title } = datasourceTagParts(props);
  const type = props.ds?.type ?? props.datasourceType;
  const cloudWatchIconType = useCloudWatchIconType();
  const iconType = type === 'cloudwatch' ? cloudWatchIconType : DATASOURCE_TYPE_ICONS[type];
  return (
    <div data-test-subj={dataTestSubj} data-title={title} style={{ minWidth: 0, maxWidth: '100%' }}>
      <EuiToolTip content={title}>
        <EuiBadge color="hollow" iconType={iconType} style={{ maxWidth: '100%' }}>
          {label}
        </EuiBadge>
      </EuiToolTip>
      <EuiScreenReaderOnly>
        <span data-test-subj={`${dataTestSubj}-srType`}>{title}</span>
      </EuiScreenReaderOnly>
      {detail && (
        <EuiText
          size="xs"
          color="subdued"
          className="altDatasourceTagDetail"
          style={{ fontSize: 12, lineHeight: '16px' }}
          data-test-subj={`${dataTestSubj}-detail`}
        >
          {detail}
        </EuiText>
      )}
    </div>
  );
};
