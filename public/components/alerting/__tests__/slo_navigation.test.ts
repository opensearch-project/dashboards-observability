/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */
jest.mock('../../../framework/core_refs', () => ({
  coreRefs: {
    application: { navigateToApp: jest.fn() },
    toasts: { addDanger: jest.fn() },
  },
}));

import { coreRefs } from '../../../framework/core_refs';
import { observabilityApmSloID } from '../../../../common/constants/apm';
import { navigateToSloDetail, sloDetailPath } from '../slo_navigation';

const refs = coreRefs as unknown as {
  application?: { navigateToApp: jest.Mock };
  toasts: { addDanger: jest.Mock };
};
const application = refs.application!;

describe('navigateToSloDetail', () => {
  let hashChanges: number;
  const onHashChange = () => {
    hashChanges += 1;
  };
  beforeEach(() => {
    hashChanges = 0;
    application.navigateToApp.mockReset();
    refs.toasts.addDanger.mockReset();
    refs.application = application;
    window.addEventListener('hashchange', onHashChange);
  });
  afterEach(() => {
    window.removeEventListener('hashchange', onHashChange);
  });

  it('opens the SLO app at the SLO, then fires a hashchange', async () => {
    application.navigateToApp.mockResolvedValue(undefined);
    await navigateToSloDetail('slo 1');
    expect(application.navigateToApp).toHaveBeenCalledWith(observabilityApmSloID, {
      path: sloDetailPath('slo 1'),
    });
    expect(sloDetailPath('slo 1')).toBe('#/slos/slo%201');
    expect(hashChanges).toBe(1);
    expect(refs.toasts.addDanger).not.toHaveBeenCalled();
  });

  it('shows a toast and fires no hashchange when the navigation is rejected', async () => {
    application.navigateToApp.mockRejectedValue(new Error('App not found'));
    await navigateToSloDetail('slo-1');
    expect(hashChanges).toBe(0);
    expect(refs.toasts.addDanger).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't open the page", text: 'App not found' })
    );
  });

  it('shows a toast and fires no hashchange without the application service', async () => {
    refs.application = undefined;
    await navigateToSloDetail('slo-1');
    expect(hashChanges).toBe(0);
    expect(refs.toasts.addDanger).toHaveBeenCalledTimes(1);
  });
});
