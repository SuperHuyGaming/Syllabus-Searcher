import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import BugReportDialog from './BugReportDialog';
import { api } from '../api';

globalThis.React = React;

vi.mock('../api', () => ({
  api: { reportBug: vi.fn() },
}));

function renderDialog(props = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = props.onClose || vi.fn();
  return {
    onClose,
    ...render(
      <QueryClientProvider client={client}>
        <BugReportDialog open onClose={onClose} page="/courses/CS310?term=2024-3" {...props} />
      </QueryClientProvider>
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

test('sends note, page, device, and email, then shows the thanks message', async () => {
  api.reportBug.mockResolvedValue({ ok: true });
  renderDialog();

  expect(screen.getByText("We'll include this page (/courses/CS310?term=2024-3) and your screen size.")).toBeInTheDocument();
  const send = screen.getByRole('button', { name: 'Send' });
  expect(send).toBeDisabled();

  fireEvent.change(screen.getByLabelText('What went wrong?'), {
    target: { value: 'Clicking Summary did not expand anything.' },
  });
  fireEvent.change(screen.getByLabelText('Your email, if you want a reply'), {
    target: { value: 'student@gmu.edu' },
  });
  expect(send).toBeEnabled();
  fireEvent.click(send);

  await waitFor(() =>
    expect(api.reportBug).toHaveBeenCalledWith({
      note: 'Clicking Summary did not expand anything.',
      page: '/courses/CS310?term=2024-3',
      device: {
        width: window.innerWidth,
        height: window.innerHeight,
        ua: navigator.userAgent,
      },
      email: 'student@gmu.edu',
    })
  );
  expect(await screen.findByText('Thanks! We read every report.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
});

test('shows the validation error from the API', async () => {
  api.reportBug.mockRejectedValue(new Error('Tell us what went wrong'));
  renderDialog();

  fireEvent.change(screen.getByLabelText('What went wrong?'), { target: { value: 'too short' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Tell us what went wrong');
});
