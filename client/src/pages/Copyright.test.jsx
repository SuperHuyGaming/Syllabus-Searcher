import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, test } from 'vitest';
import Copyright from './Copyright';
import { DEFAULT_CONTACT_EMAIL } from '../lib/links';

globalThis.React = React;

function renderCopyright() {
  return render(
    <MemoryRouter initialEntries={['/copyright']}>
      <Routes>
        <Route path="/copyright" element={<Copyright />} />
      </Routes>
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
});

describe('Copyright page', () => {
  test('renders heading, policy details, and SEO metadata', () => {
    renderCopyright();

    expect(screen.getByRole('heading', { level: 1, name: 'Copyright & removal' })).toBeInTheDocument();
    expect(screen.getByText(/Syllabi belong to the instructors and schools that wrote them/i)).toBeInTheDocument();
    expect(screen.getByText(/uploads must be a course syllabus/i)).toBeInTheDocument();
    expect(screen.getByText(/files from Studocu and Course Hero are never copied or linked/i)).toBeInTheDocument();
    expect(document.title).toBe('Copyright & removal · findmysyllabus');
    expect(document.head.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(
      `${window.location.origin}/copyright`
    );
  });

  test('renders removal instructions, required details, and mailto link', () => {
    renderCopyright();

    expect(screen.getByRole('heading', { level: 2, name: 'Requesting removal' })).toBeInTheDocument();
    expect(screen.getByText(/Report a problem/)).toBeInTheDocument();
    expect(screen.getByText(/I'm the instructor: request removal/)).toBeInTheDocument();
    expect(screen.getByText(/course, term, section, and a link/i)).toBeInTheDocument();
    expect(screen.getByText(/within 2 business days/i)).toBeInTheDocument();

    const mailLink = screen.getByRole('link', { name: DEFAULT_CONTACT_EMAIL });
    expect(mailLink).toHaveAttribute('href', `mailto:${DEFAULT_CONTACT_EMAIL}`);

    const privacyLink = screen.getByRole('link', { name: 'Privacy' });
    expect(privacyLink).toHaveAttribute('href', '/privacy');
  });
});
