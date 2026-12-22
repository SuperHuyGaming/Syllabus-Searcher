import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import Privacy from './Privacy';

globalThis.React = React;

afterEach(() => {
  cleanup();
  document.head.innerHTML = '';
});

test('sets its own title and address instead of keeping the last page’s', () => {
  document.title = 'CS 105 syllabus';
  document.head.innerHTML = '<meta name="robots" content="noindex,follow"><link rel="canonical" href="https://example.test/courses/CS105">';
  render(<Privacy />);
  expect(document.title).toBe('Privacy · findmysyllabus');
  expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  expect(new URL(document.head.querySelector('link[rel="canonical"]').href).pathname).toBe('/privacy');
});
