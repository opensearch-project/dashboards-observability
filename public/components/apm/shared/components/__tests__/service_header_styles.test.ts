/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import path from 'path';

// The compact header hides the Refresh label, which is the button's only accessible name.
// It must be hidden visually, not with display: none (which removes it from screen readers).
describe('compact service header styles', () => {
  const scss = fs.readFileSync(path.join(__dirname, '../service_header.scss'), 'utf8');
  const ruleFor = (selector: string): string => {
    const start = scss.indexOf(`${selector} {`);
    return start < 0 ? '' : scss.slice(start, scss.indexOf('}', start));
  };

  it('keeps the Refresh label available to screen readers', () => {
    const rule = ruleFor('.euiSuperUpdateButton__text');
    expect(rule).not.toBe('');
    expect(rule).not.toMatch(/display:\s*none/);
    expect(rule).toMatch(/clip:\s*rect\(0, 0, 0, 0\)/);
    expect(rule).toMatch(/position:\s*absolute/);
  });

  it('still hides the Show dates link (decorative here)', () => {
    expect(ruleFor('.euiSuperDatePicker__prettyFormatLink')).toMatch(/display:\s*none/);
  });
});
