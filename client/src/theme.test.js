import { describe, expect, test } from 'vitest';
import { theme } from './theme';

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// WCAG 2.1 AA: 3:1 for the edge of a form field (1.4.11), 4.5:1 for its placeholder (1.4.3).
describe.each(['light', 'dark'])('%s theme form fields', (mode) => {
  const { surface, background, text } = theme.colorSchemes[mode].palette;

  test('the border stands out from the field and the page', () => {
    for (const behind of [background.paper, background.default, surface.subtle]) {
      expect(contrast(surface.lineStrong, behind)).toBeGreaterThanOrEqual(3);
    }
  });

  test('the placeholder is readable', () => {
    expect(contrast(text.secondary, background.paper)).toBeGreaterThanOrEqual(4.5);
  });
});
