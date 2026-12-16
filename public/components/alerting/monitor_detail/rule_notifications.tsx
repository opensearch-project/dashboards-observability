/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The rule flyout's Notifications section for an OpenSearch monitor: one block per trigger,
 * then one row per action with its name, channel and subject, and the message template in a
 * copyable code block. The channel is named from the notification channels when they can be
 * read (only this rule's channels are read), else shown by its id.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  EuiAccordion,
  EuiCodeBlock,
  EuiDescriptionList,
  EuiPanel,
  EuiSpacer,
  EuiText,
} from '@elastic/eui';
import { i18n } from '@osd/i18n';
import { FormattedMessage } from '@osd/i18n/react';
import type { UnifiedRuleNotification } from '../../../../common/types/alerting';
import { AlertingOpenSearchService } from '../query_services/alerting_opensearch_service';

export interface RuleNotificationsProps {
  ruleId: string;
  datasourceId: string;
  /** Every trigger's actions (the rule detail's `notifications`). */
  notifications: UnifiedRuleNotification[];
  /** The first action's template, shown alone until the detail with every action loads. */
  fallbackTemplate?: string;
}

const MESSAGE_TEMPLATE_LABEL = i18n.translate(
  'observability.alerting.monitorDetailFlyout.notifications.messageTemplate',
  { defaultMessage: 'Message template' }
);

const MessageTemplate: React.FC<{ template: string; testSubj: string }> = ({
  template,
  testSubj,
}) => (
  <>
    {/* "Template", since the {{ctx.*}} placeholders are filled in when the message is sent. */}
    <EuiText size="xs" color="subdued">
      <p>{MESSAGE_TEMPLATE_LABEL}</p>
    </EuiText>
    <div className="altWrapAnywhere">
      <EuiCodeBlock
        fontSize="s"
        paddingSize="s"
        whiteSpace="pre-wrap"
        isCopyable
        data-test-subj={testSubj}
      >
        {template}
      </EuiCodeBlock>
    </div>
  </>
);

export const RuleNotifications: React.FC<RuleNotificationsProps> = ({
  ruleId,
  datasourceId,
  notifications,
  fallbackTemplate,
}) => {
  const service = useMemo(() => new AlertingOpenSearchService(), []);
  const [channelNames, setChannelNames] = useState<Record<string, string>>({});
  // The rule's distinct channel ids, as a stable key for the effect.
  const channelIdsKey = Array.from(
    new Set(notifications.map((n) => n.destinationId).filter((id): id is string => !!id))
  )
    .sort()
    .join('\n');
  useEffect(() => {
    if (!channelIdsKey) return;
    let cancelled = false;
    // Best effort: without the channel names the row shows the channel id.
    Promise.resolve()
      .then(() => service.getNotificationConfigs(datasourceId, channelIdsKey.split('\n')))
      .then(
        (result) => {
          if (cancelled) return;
          setChannelNames(
            Object.fromEntries(result.destinations.map((d) => [d.id, d.name || d.id]))
          );
        },
        () => undefined
      );
    return () => {
      cancelled = true;
    };
  }, [channelIdsKey, service, datasourceId]);

  // Group the actions by trigger, keeping the order.
  const byTrigger: Array<{ triggerName: string; actions: UnifiedRuleNotification[] }> = [];
  for (const n of notifications) {
    const last = byTrigger[byTrigger.length - 1];
    if (last && last.triggerName === n.triggerName) last.actions.push(n);
    else byTrigger.push({ triggerName: n.triggerName, actions: [n] });
  }

  return (
    <EuiAccordion
      id={`notifications-${ruleId}`}
      data-test-subj="monitorDetailNotificationMessage"
      buttonContent={
        <strong>
          <FormattedMessage
            id="observability.alerting.monitorDetailFlyout.notificationsHeader"
            defaultMessage="Notifications"
          />
        </strong>
      }
      initialIsOpen={true}
      paddingSize="m"
    >
      {notifications.length === 0 && fallbackTemplate ? (
        <MessageTemplate
          template={fallbackTemplate}
          testSubj="monitorDetailNotificationMessageText"
        />
      ) : (
        byTrigger.map((group, gi) => (
          <div key={`${group.triggerName}-${gi}`} data-test-subj="monitorDetailNotificationTrigger">
            {gi > 0 && <EuiSpacer size="m" />}
            <EuiText size="s">
              <h4>
                <FormattedMessage
                  id="observability.alerting.monitorDetailFlyout.notifications.trigger"
                  defaultMessage="Trigger: {name}"
                  values={{ name: group.triggerName }}
                />
              </h4>
            </EuiText>
            {group.actions.map((n, ai) => (
              <EuiPanel
                key={`${n.actionName}-${ai}`}
                hasBorder
                paddingSize="s"
                style={{ marginTop: 8 }}
                data-test-subj="monitorDetailNotificationAction"
              >
                <EuiDescriptionList
                  type="column"
                  compressed
                  listItems={[
                    {
                      title: i18n.translate(
                        'observability.alerting.monitorDetailFlyout.notifications.action',
                        { defaultMessage: 'Action' }
                      ),
                      description: n.actionName || '—',
                    },
                    ...(n.destinationId
                      ? [
                          {
                            title: i18n.translate(
                              'observability.alerting.monitorDetailFlyout.notifications.channel',
                              { defaultMessage: 'Channel' }
                            ),
                            description: channelNames[n.destinationId] ?? n.destinationId,
                          },
                        ]
                      : []),
                    ...(n.subject
                      ? [
                          {
                            title: i18n.translate(
                              'observability.alerting.monitorDetailFlyout.notifications.subject',
                              { defaultMessage: 'Subject' }
                            ),
                            description: n.subject,
                          },
                        ]
                      : []),
                  ]}
                />
                <EuiSpacer size="s" />
                <MessageTemplate
                  template={n.messageTemplate}
                  testSubj="monitorDetailNotificationMessageText"
                />
              </EuiPanel>
            ))}
          </div>
        ))
      )}
    </EuiAccordion>
  );
};
