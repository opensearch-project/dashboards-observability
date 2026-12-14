/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { EuiSpacer } from '@elastic/eui';
import sum from 'lodash/sum';
import React from 'react';
import { selectCountDistribution } from '../../redux/slices/count_distribution_slice';
import { QueryWarning } from '../../../common/query_warnings';
import { CountDistribution } from '../visualizations/count_distribution';
import { HitsCounter } from './hits_counter';
import { TimechartHeader } from './timechart_header';

interface TimechartProps {
  countDistribution: ReturnType<typeof selectCountDistribution>[string];
  timeIntervalOptions: Array<{ text: string; value: string }>;
  onChangeInterval: (interval: string) => void;
  selectedInterval: string;
  startTime?: string;
  endTime?: string;
  /** Warnings of the count query; a partial result shows an icon beside the hit count. */
  warnings?: QueryWarning[];
}

export const Timechart: React.FC<TimechartProps> = (props) => {
  return (
    <>
      <HitsCounter
        hits={sum(props.countDistribution.data?.['count()'])}
        showResetButton={false}
        onResetQuery={() => {}}
        warnings={props.warnings}
      />
      <TimechartHeader
        options={props.timeIntervalOptions}
        onChangeInterval={props.onChangeInterval}
        stateInterval={props.selectedInterval}
        startTime={props.startTime}
        endTime={props.endTime}
      />
      <EuiSpacer size="s" />
      <CountDistribution
        countDistribution={props.countDistribution}
        selectedInterval={props.selectedInterval}
        startTime={props.startTime}
        endTime={props.endTime}
      />
    </>
  );
};
