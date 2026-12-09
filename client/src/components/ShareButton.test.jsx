import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import ShareButton from './ShareButton';

globalThis.React = React;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ShareButton', () => {
  test('uses Web Share API when available', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });

    render(<ShareButton title="CS 310" text="CS 310 syllabi at George Mason – findmysyllabus" />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));

    await vi.waitFor(() => {
      expect(share).toHaveBeenCalledWith({
        title: 'CS 310',
        text: 'CS 310 syllabi at George Mason – findmysyllabus',
        url: window.location.href,
      });
    });
  });

  test('copies link and shows "Link copied" toast when Web Share API is unavailable', async () => {
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    render(<ShareButton title="CS 310" text="CS 310 syllabi at George Mason – findmysyllabus" />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));

    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(window.location.href);
    });
    expect(await screen.findByText('Link copied')).toBeInTheDocument();
  });
});
