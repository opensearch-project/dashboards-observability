/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Cross-app navigation from the Alert Manager flyouts, shared by the alert and rule flyouts'
 * SLO links so both behave the same, failures included.
 */
import { i18n } from '@osd/i18n';
import { observabilityApmSloID } from '../../../common/constants/apm';
import { coreRefs } from '../../framework/core_refs';

/** The SLO app's hash route for one SLO's detail page. */
export function sloDetailPath(sloId: string): string {
  return `#/slos/${encodeURIComponent(sloId)}`;
}

function showNavigationFailed(error?: unknown): void {
  coreRefs?.toasts?.addDanger({
    title: i18n.translate('observability.alerting.navigation.failedTitle', {
      defaultMessage: "Couldn't open the page",
    }),
    text: error instanceof Error ? error.message : undefined,
  });
}

/**
 * Open a hash route in another app: switch apps with `navigateToApp` (workspace-aware), then
 * fire a `hashchange` once it resolves, so the target app's hash router picks the route up
 * after it has mounted (`navigateToApp` pushes history, which fires no `hashchange`). When the
 * application service is missing or the navigation fails, no `hashchange` fires and a toast
 * says the page couldn't be opened.
 */
export function navigateToAppHash(appId: string, path: string): Promise<void> {
  const application = coreRefs?.application;
  if (!application) {
    showNavigationFailed();
    return Promise.resolve();
  }
  let navigation: Promise<void> | void;
  try {
    navigation = application.navigateToApp(appId, { path });
  } catch (error) {
    showNavigationFailed(error);
    return Promise.resolve();
  }
  return Promise.resolve(navigation).then(
    () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    },
    (error: unknown) => showNavigationFailed(error)
  );
}

/** Open one SLO's detail page in the SLO app. */
export function navigateToSloDetail(sloId: string): Promise<void> {
  return navigateToAppHash(observabilityApmSloID, sloDetailPath(sloId));
}
